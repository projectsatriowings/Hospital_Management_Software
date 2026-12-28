import { Router } from 'express';
import { z } from 'zod';
import PDFDocument from 'pdfkit';
import { authenticateToken, requireAnyPermission, requireModule } from '../middleware/auth';
import { AppError } from '../utils/errors';
import { notificationService } from '../services/notifications';
import {
  finalizeAdmissionDischarge,
  maySignAsDoctor,
  mayOverrideDischarge,
} from '../services/dischargeFinalizeService';
import { DEFAULT_HOSPITAL_TIMEZONE, zonedWallTimeToUtc } from '../utils/hospitalTime';

const router = Router();

router.use(authenticateToken);
router.use(requireModule('ipd'));

async function assertMaySign(req: any, action: string) {
  if (!(await maySignAsDoctor(req))) {
    throw AppError.forbidden(`Only a doctor can ${action} a discharge summary.`, 'DOCTOR_APPROVAL_REQUIRED');
  }
}

const MedicationItemSchema = z.object({
  medicineName: z.string().min(1),
  dosage: z.string().min(1),
  frequency: z.string().min(1),
  route: z.string().min(1),
  duration: z.string().min(1),
  instructions: z.string().optional().default(''),
});

const DiagnosisItemSchema = z.object({
  diagnosisType: z.enum(['PROVISIONAL', 'FINAL', 'PRIMARY', 'SECONDARY', 'COMORBIDITY']),
  icdCode: z.string().optional(),
  description: z.string().min(1),
  notes: z.string().optional(),
});

const SaveDischargeSummarySchema = z.object({
  admissionId: z.string().min(1),
  dischargeType: z.enum(['NORMAL', 'DISCHARGE_ON_REQUEST', 'LAMA', 'REFERRED', 'ABSCONDED', 'DEATH']).default('NORMAL'),
  dischargeDate: z.string().optional(),
  chiefComplaints: z.string().optional(),
  historyOfPresentIllness: z.string().optional(),
  pastMedicalHistory: z.string().optional(),
  pastSurgicalHistory: z.string().optional(),
  knownAllergies: z.string().optional(),
  clinicalExamFindings: z.string().optional(),
  provisionalDiagnosis: z.string().optional(),
  finalDiagnosis: z.string().optional().default(''),
  primaryDiagnosis: z.string().optional(),
  secondaryDiagnosis: z.string().optional(),
  comorbidities: z.string().optional(),
  reasonForAdmission: z.string().optional(),
  treatmentProvided: z.string().optional(),
  proceduresPerformed: z.string().optional(),
  doctorProgressNotes: z.string().optional(),
  hospitalCourse: z.string().optional().default(''),
  responseToTreatment: z.string().optional(),
  complications: z.string().optional(),
  investigationResults: z.string().optional(),
  dischargeCondition: z.string().optional().default('STABLE'),
  vitalSigns: z.string().optional(),
  clinicalStatus: z.string().optional(),
  mobilityStatus: z.string().optional(),
  woundStatus: z.string().optional(),
  typeSpecificNotes: z.string().optional(),
  acknowledgementBy: z.string().optional(),
  referredHospital: z.string().optional(),
  referralReason: z.string().optional(),
  timeOfDeath: z.string().optional(),
  causeOfDeath: z.string().optional(),
  policeIntimated: z.boolean().optional().default(false),
  preparedByName: z.string().optional(),
  doctorRegNumber: z.string().optional(),
  doctorSignature: z.string().optional(),
  diagnoses: z.array(DiagnosisItemSchema).optional().default([]),
  medications: z.array(MedicationItemSchema).optional().default([]),
  instructions: z
    .object({
      dietInstructions: z.string().optional(),
      activityRestrictions: z.string().optional(),
      woundCareInstructions: z.string().optional(),
      medicationInstructions: z.string().optional(),
      precautions: z.string().optional(),
      emergencyInstructions: z.string().optional(),
    })
    .optional(),
  followUp: z
    .object({
      followUpDate: z.string().optional(),
      doctorName: z.string().optional(),
      doctorId: z.string().optional(),
      departmentName: z.string().optional(),
      departmentId: z.string().optional(),
      additionalInvestigations: z.string().optional(),
      instructions: z.string().optional(),
    })
    .optional(),
});

// GET /api/v1/discharge-summaries
router.get(
  '/',
  requireAnyPermission(['ipd.admissions.read', 'ipd.rounds.create', 'ipd.nursing.read', 'billing.bills.read']),
  async (req, res, next) => {
    try {
      const tenantId = req.tenantId!;
      const category = String(req.query.category || 'all').toLowerCase();
      const rawSearch = String(req.query.search || '').trim();
      const patientId = String(req.query.patientId || '').trim();
      const rawFromDate = String(req.query.fromDate || '').trim();
      const rawToDate = String(req.query.toDate || '').trim();
      const fromDate = rawFromDate
        ? /^\d{4}-\d{2}-\d{2}$/.test(rawFromDate)
          ? zonedWallTimeToUtc(rawFromDate, '00:00', DEFAULT_HOSPITAL_TIMEZONE)
          : new Date(rawFromDate)
        : null;
      const toDate = rawToDate
        ? /^\d{4}-\d{2}-\d{2}$/.test(rawToDate)
          ? new Date(zonedWallTimeToUtc(rawToDate, '23:59', DEFAULT_HOSPITAL_TIMEZONE).getTime() + 59_999)
          : new Date(rawToDate)
        : null;

      const searchTokens = rawSearch.split(/\s+/).filter(Boolean);
      const searchWhere =
        rawSearch.length > 0
          ? {
              OR: [
                { admissionNumber: { contains: rawSearch, mode: 'insensitive' as const } },
                {
                  patient: {
                    is: {
                      OR: [
                        { mrn: { contains: rawSearch, mode: 'insensitive' as const } },
                        { mobile: { contains: rawSearch, mode: 'insensitive' as const } },
                        { firstName: { contains: rawSearch, mode: 'insensitive' as const } },
                        { lastName: { contains: rawSearch, mode: 'insensitive' as const } },
                        ...(searchTokens.length > 1
                          ? [
                              {
                                AND: searchTokens.map((tok) => ({
                                  OR: [
                                    { firstName: { contains: tok, mode: 'insensitive' as const } },
                                    { lastName: { contains: tok, mode: 'insensitive' as const } },
                                  ],
                                })),
                              },
                            ]
                          : []),
                      ],
                    },
                  },
                },
              ],
            }
          : {};

      const branchScope =
        req.branchId && req.branchId !== 'all' ? { branchId: req.branchId } : {};

      const admissions = await req.prismaTenant.admission.findMany({
        where: {
          tenantId,
          status: { in: ['ADMITTED', 'TRANSFERRED', 'DISCHARGE_PLANNED', 'DISCHARGED'] },
          ...branchScope,
          ...(patientId ? { patientId } : {}),
          ...searchWhere,
        },
        include: {
          patient: {
            select: { id: true, mrn: true, firstName: true, lastName: true, dateOfBirth: true, gender: true, mobile: true },
          },
          department: { select: { id: true, name: true } },
          attendingDoctor: {
            include: { user: { select: { firstName: true, lastName: true } } },
          },
          bedAllocations: {
            orderBy: { startTime: 'desc' },
            take: 1,
            include: { bed: { include: { ward: { select: { name: true } } } } },
          },
          encounter: {
            select: {
              bills: {
                where: { status: { not: 'CANCELLED' } },
                select: { id: true, billNumber: true, grossTotal: true, paidAmount: true, outstandingAmount: true, status: true },
              },
            },
          },
          dischargePlan: true,
          dischargeSummary: {
            include: {
              medicationItems: true,
              instructions: true,
              followUp: true,
              approvals: { orderBy: { createdAt: 'desc' } },
            },
          },
        },
        orderBy: { admissionDate: 'desc' },
        take: 200,
      });

      const counts = {
        all: 0,
        not_started: 0,
        ready: 0,
        draft: 0,
        pending_approval: 0,
        completed: 0,
      };

      const mapped = admissions
        .map((adm: any) => {
          const sum = adm.dischargeSummary;
          const summaryStatus = sum ? sum.status : adm.status === 'DISCHARGE_PLANNED' || adm.dischargePlan?.status === 'READY' ? 'READY' : 'NOT_STARTED';
          const bedAlloc = adm.bedAllocations?.[0];
          const bills = adm.encounter?.bills || [];
          const totalBilled = bills.reduce((acc: number, b: any) => acc + (b.grossTotal || 0), 0);
          const totalPaid = bills.reduce((acc: number, b: any) => acc + (b.paidAmount || 0), 0);
          const outstandingDue = bills.reduce((acc: number, b: any) => acc + (b.outstandingAmount || 0), 0);
          return {
            admissionId: adm.id,
            admissionNumber: adm.admissionNumber,
            admissionDate: adm.admissionDate,
            admissionStatus: adm.status,
            dischargeDate:
              sum?.dischargeDate ||
              adm.actualDischargeDate ||
              (summaryStatus !== 'NOT_STARTED' ? adm.expectedDischargeDate || null : null),
            patient: adm.patient,
            department: adm.department,
            attendingDoctor: adm.attendingDoctor,
            wardBed: bedAlloc?.bed ? `${bedAlloc.bed.ward?.name || ''} / ${bedAlloc.bed.bedNumber}`.replace(/^ \/ /, '') : 'Unassigned',
            dischargeType: sum?.dischargeType || 'NORMAL',
            summaryStatus,
            summary: sum || null,
            billingSummary: {
              totalBilled,
              totalPaid,
              outstandingDue,
              billNumbers: bills.map((b: any) => b.billNumber),
            },
          };
        })
        .filter((row: any) => {
          if (searchTokens.length > 0) {
            const haystack = [
              row.patient?.firstName || '',
              row.patient?.lastName || '',
              row.patient?.mrn || '',
              row.patient?.mobile || '',
              row.admissionNumber || '',
            ]
              .join(' ')
              .toLowerCase();
            if (!searchTokens.every((tok) => haystack.includes(tok.toLowerCase()))) {
              return false;
            }
          }
          if (fromDate && !Number.isNaN(fromDate.getTime()) && new Date(row.admissionDate) < fromDate) return false;
          if (toDate && !Number.isNaN(toDate.getTime())) {
            const end = /^\d{4}-\d{2}-\d{2}$/.test(rawToDate)
              ? toDate
              : (() => {
                  const d = new Date(toDate);
                  d.setHours(23, 59, 59, 999);
                  return d;
                })();
            if (new Date(row.admissionDate) > end) return false;
          }
          return true;
        });

      for (const row of mapped) {
        counts.all++;
        if (row.summaryStatus === 'READY') counts.ready++;
        else if (row.summaryStatus === 'DRAFT') counts.draft++;
        else if (row.summaryStatus === 'PENDING_APPROVAL') counts.pending_approval++;
        else if (row.summaryStatus === 'COMPLETED' || row.summaryStatus === 'AMENDED') counts.completed++;
        else counts.not_started++;
      }

      const items = mapped.filter((row: any) => {
        if (category === 'not_started') return row.summaryStatus === 'NOT_STARTED';
        if (category === 'ready') return row.summaryStatus === 'READY';
        if (category === 'draft') return row.summaryStatus === 'DRAFT';
        if (category === 'pending_approval') return row.summaryStatus === 'PENDING_APPROVAL';
        if (category === 'completed') return row.summaryStatus === 'COMPLETED' || row.summaryStatus === 'AMENDED';
        return true;
      });

      res.json({ success: true, data: { counts, items } });
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/v1/discharge-summaries/admissions/:admissionId/prefill
router.get(
  '/admissions/:admissionId/prefill',
  requireAnyPermission(['ipd.admissions.read', 'ipd.rounds.create', 'ipd.nursing.read']),
  async (req, res, next) => {
    try {
      const tenantId = req.tenantId!;
      const admission = await req.prismaTenant.admission.findFirst({
        where: { id: req.params.admissionId, tenantId },
        include: {
          patient: true,
          department: true,
          admittingDoctor: { include: { user: { select: { firstName: true, lastName: true } } } },
          attendingDoctor: { include: { user: { select: { firstName: true, lastName: true } } } },
          bedAllocations: {
            orderBy: { startTime: 'desc' },
            take: 1,
            include: { bed: { include: { ward: true } } },
          },
          dischargeSummary: {
            include: {
              diagnoses: true,
              medicationItems: true,
              instructions: true,
              followUp: true,
              approvals: { orderBy: { createdAt: 'desc' } },
            },
          },
        },
      });
      if (!admission) throw AppError.notFound('Admission not found');

      const [allergies, doctorRounds, procedures, medicationOrders, labSamples, radStudies] = await Promise.all([
        req.prismaTenant.patientAllergy.findMany({ where: { patientId: admission.patientId } }),
        req.prismaTenant.doctorRound.findMany({
          where: { admissionId: admission.id },
          take: 10,
        }),
        req.prismaTenant.clinicalProcedure.findMany({
          where: { admissionId: admission.id },
          take: 10,
        }),
        req.prismaTenant.medicationOrder.findMany({
          where: { admissionId: admission.id },
          orderBy: { createdAt: 'desc' },
          take: 15,
        }),
        req.prismaTenant.labSample.findMany({
          where: { tenantId, patientId: admission.patientId, status: 'VERIFIED' },
          include: { orderItem: { select: { testName: true } }, results: true },
          orderBy: { updatedAt: 'desc' },
          take: 10,
        }),
        req.prismaTenant.radiologyStudy.findMany({
          where: { tenantId, patientId: admission.patientId, status: 'VERIFIED' },
          include: { orderItem: { select: { testName: true } }, report: true },
          orderBy: { updatedAt: 'desc' },
          take: 10,
        }),
      ]);

      res.json({
        success: true,
        data: {
          admission,
          allergies,
          doctorRounds,
          procedures,
          medicationOrders,
          labSamples,
          radStudies,
          existingSummary: admission.dischargeSummary || null,
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/v1/discharge-summaries (Create or Update Draft)
router.post(
  '/',
  requireAnyPermission(['ipd.admissions.edit', 'ipd.rounds.create', 'ipd.nursing.create']),
  async (req, res, next) => {
    try {
      const tenantId = req.tenantId!;
      const userId = req.user!.userId;
      const body = SaveDischargeSummarySchema.parse(req.body);

      const admission = await req.prismaTenant.admission.findFirst({
        where: { id: body.admissionId, tenantId },
      });
      if (!admission) throw AppError.notFound('Admission not found');

      const existing = await req.prismaTenant.dischargeSummary.findUnique({
        where: { admissionId: admission.id },
      });
      if (existing?.isLocked) {
        throw AppError.conflict('Finalized discharge summary is locked. Use the amendment workflow for corrections.');
      }

      let parsedDischargeDate: Date | null = null;
      if (body.dischargeDate) {
        parsedDischargeDate = new Date(body.dischargeDate);
        if (Number.isNaN(parsedDischargeDate.getTime())) {
          throw AppError.badRequest('Invalid discharge date and time', 'INVALID_DISCHARGE_DATE');
        }
        if (parsedDischargeDate.getTime() < new Date(admission.admissionDate).getTime()) {
          throw AppError.badRequest(
            'Discharge date and time cannot be earlier than admission date and time',
            'DISCHARGE_BEFORE_ADMISSION'
          );
        }
      }

      const resolvedFinalDiagnosis = (body.finalDiagnosis || body.primaryDiagnosis || '').trim();
      const resolvedHospitalCourse = (body.hospitalCourse || '').trim();
      const resolvedDischargeCondition = (body.dischargeCondition || '').trim();
      if (!resolvedFinalDiagnosis || !resolvedHospitalCourse || !resolvedDischargeCondition) {
        throw AppError.badRequest(
          'Final diagnosis, hospital course, and discharge condition are required',
          'MISSING_REQUIRED_FIELDS'
        );
      }

      const summaryData: any = {
        tenantId,
        hospitalId: admission.hospitalId,
        patientId: admission.patientId,
        admissionId: admission.id,
        doctorId: admission.attendingDocId,
        status: 'DRAFT',
        dischargeType: body.dischargeType,
        dischargeDate: parsedDischargeDate,
        chiefComplaints: body.chiefComplaints,
        historyOfPresentIllness: body.historyOfPresentIllness,
        pastMedicalHistory: body.pastMedicalHistory,
        pastSurgicalHistory: body.pastSurgicalHistory,
        knownAllergies: body.knownAllergies,
        clinicalExamFindings: body.clinicalExamFindings,
        provisionalDiagnosis: body.provisionalDiagnosis,
        finalDiagnosis: resolvedFinalDiagnosis,
        primaryDiagnosis: body.primaryDiagnosis,
        secondaryDiagnosis: body.secondaryDiagnosis,
        comorbidities: body.comorbidities,
        reasonForAdmission: body.reasonForAdmission,
        treatmentProvided: body.treatmentProvided,
        proceduresPerformed: body.proceduresPerformed,
        doctorProgressNotes: body.doctorProgressNotes,
        hospitalCourse: resolvedHospitalCourse,
        responseToTreatment: body.responseToTreatment,
        complications: body.complications,
        investigationResults: body.investigationResults,
        dischargeCondition: resolvedDischargeCondition,
        vitalSigns: body.vitalSigns,
        clinicalStatus: body.clinicalStatus,
        mobilityStatus: body.mobilityStatus,
        woundStatus: body.woundStatus,
        typeSpecificNotes: body.typeSpecificNotes,
        acknowledgementBy: body.acknowledgementBy,
        referredHospital: body.referredHospital,
        referralReason: body.referralReason,
        timeOfDeath: body.timeOfDeath ? new Date(body.timeOfDeath) : null,
        causeOfDeath: body.causeOfDeath,
        policeIntimated: body.policeIntimated ?? false,
        preparedByName: body.preparedByName,
        doctorRegNumber: body.doctorRegNumber,
        doctorSignature: body.doctorSignature,
        completedById: existing?.completedById || userId,
        createdById: existing?.createdById || userId,
        updatedById: userId,
      };

      // One transaction: the summary and its medicines, diagnoses and advice always match
      const summary = await req.prismaTenant.$transaction(async (tx: any) => {
        if (existing) {
          // The doctor may have approved it since it was opened
          const saved = await tx.dischargeSummary.updateMany({
            where: { id: existing.id, isLocked: false },
            data: summaryData,
          });
          if (saved.count === 0) {
            throw AppError.conflict('Finalized discharge summary is locked. Use the amendment workflow for corrections.');
          }
        }
        const summary = existing || (await tx.dischargeSummary.create({ data: summaryData }));

        await tx.dischargeDiagnosis.deleteMany({ where: { summaryId: summary.id } });
        if (body.diagnoses.length > 0) {
          await tx.dischargeDiagnosis.createMany({
            data: body.diagnoses.map((d) => ({ ...d, summaryId: summary.id })),
          });
        }

        await tx.dischargeMedication.deleteMany({ where: { summaryId: summary.id } });
        if (body.medications.length > 0) {
          await tx.dischargeMedication.createMany({
            data: body.medications.map((m) => ({ ...m, summaryId: summary.id })),
          });
        }

        if (body.instructions) {
          await tx.dischargeInstruction.upsert({
            where: { summaryId: summary.id },
            update: { ...body.instructions },
            create: { summaryId: summary.id, ...body.instructions },
          });
        }

        if (body.followUp) {
          await tx.dischargeFollowUp.upsert({
            where: { summaryId: summary.id },
            update: {
              ...body.followUp,
              followUpDate: body.followUp.followUpDate ? new Date(body.followUp.followUpDate) : null,
            },
            create: {
              summaryId: summary.id,
              ...body.followUp,
              followUpDate: body.followUp.followUpDate ? new Date(body.followUp.followUpDate) : null,
            },
          });
        }
        return summary;
      }, { maxWait: 10_000, timeout: 30_000 });

      const full = await req.prismaTenant.dischargeSummary.findUnique({
        where: { id: summary.id },
        include: { diagnoses: true, medicationItems: true, instructions: true, followUp: true, approvals: true },
      });

      res.status(existing ? 200 : 201).json({ success: true, data: full });
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/v1/discharge-summaries/:id/submit
router.post(
  '/:id/submit',
  requireAnyPermission(['ipd.admissions.edit', 'ipd.rounds.create']),
  async (req, res, next) => {
    try {
      const summary = await req.prismaTenant.dischargeSummary.findFirst({
        where: {
          id: req.params.id,
          OR: [{ tenantId: req.tenantId! }, { admission: { tenantId: req.tenantId! } }],
        },
        include: {
          admission: {
            include: {
              patient: { select: { id: true, firstName: true, lastName: true, email: true } },
            },
          },
          followUp: true,
        },
      });
      if (!summary) throw AppError.notFound('Discharge summary not found');
      if (summary.isLocked) throw AppError.conflict('Summary is already finalized');
      if (!summary.finalDiagnosis?.trim() || !summary.hospitalCourse?.trim() || !summary.dischargeCondition?.trim()) {
        throw AppError.badRequest('Final diagnosis, hospital course, and discharge condition are required before submission');
      }

      const updated = await req.prismaTenant.dischargeSummary.update({
        where: { id: summary.id },
        data: { tenantId: req.tenantId!, status: 'PENDING_APPROVAL', updatedById: req.user!.userId },
      });

      await req.prismaTenant.dischargeApproval.create({
        data: {
          summaryId: summary.id,
          action: 'SUBMITTED',
          actorId: req.user!.userId,
          actorName: req.user!.email,
          comments: req.body?.comments || 'Submitted for doctor approval',
        },
      });

      if (summary.doctorId) {
        const doc = await req.prismaTenant.doctor.findFirst({
          where: { id: summary.doctorId },
          select: { userId: true },
        }).catch(() => null);
        if (doc?.userId) {
          void notificationService.dispatch({
            tenantId: req.tenantId!,
            recipientId: doc.userId,
            channel: 'IN_APP',
            title: 'Discharge Summary Pending Approval',
            message: 'A discharge summary has been submitted for your review and approval.',
            priority: 'HIGH',
            metadata: { link: '/ipd/discharge-summary', summaryId: summary.id },
          });
        }
      }

      res.json({ success: true, data: updated });
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/v1/discharge-summaries/:id/approve
router.post(
  '/:id/approve',
  requireAnyPermission(['ipd.admissions.edit', 'ipd.rounds.create']),
  async (req, res, next) => {
    try {
      const summary = await req.prismaTenant.dischargeSummary.findFirst({
        where: {
          id: req.params.id,
          OR: [{ tenantId: req.tenantId! }, { admission: { tenantId: req.tenantId! } }],
        },
        include: {
          admission: {
            include: {
              patient: { select: { id: true, firstName: true, lastName: true, email: true } },
            },
          },
          followUp: true,
        },
      });
      if (!summary) throw AppError.notFound('Discharge summary not found');
      if (summary.isLocked) throw AppError.conflict('Discharge summary is already finalized');
      await assertMaySign(req, 'approve');
      if (!summary.finalDiagnosis?.trim() || !summary.hospitalCourse?.trim() || !summary.dischargeCondition?.trim()) {
        throw AppError.badRequest('Final diagnosis, hospital course, and discharge condition are required before approval');
      }

      const updated = await req.prismaTenant.dischargeSummary.update({
        where: { id: summary.id },
        data: {
          tenantId: req.tenantId!,
          status: 'COMPLETED',
          isLocked: true,
          approvedById: req.user!.userId,
          approvedAt: new Date(),
          doctorRegNumber: req.body?.doctorRegNumber || summary.doctorRegNumber,
          doctorSignature: req.body?.doctorSignature || summary.doctorSignature,
          updatedById: req.user!.userId,
        },
      });

      await req.prismaTenant.dischargeApproval.create({
        data: {
          summaryId: summary.id,
          action: 'APPROVED',
          actorId: req.user!.userId,
          actorName: req.user!.email,
          comments: req.body?.comments || 'Approved & finalized',
        },
      });

      if (summary.createdById) {
        void notificationService.dispatch({
          tenantId: req.tenantId!,
          recipientId: summary.createdById,
          channel: 'IN_APP',
          title: 'Discharge Summary Approved',
          message: 'Discharge summary has been approved and finalized.',
          priority: 'NORMAL',
          metadata: { link: '/ipd/discharge-summary', summaryId: summary.id },
        });
      }

      const pat = (summary as any).admission?.patient;
      const fu = (summary as any).followUp;
      if (pat?.id) {
        const fuDate = fu?.followUpDate
          ? new Date(fu.followUpDate).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata' })
          : null;
        void notificationService.dispatch({
          tenantId: req.tenantId!,
          recipientId: pat.id,
          channel: 'IN_APP',
          title: 'Discharge Summary Ready',
          message: fuDate
            ? `Your discharge summary is ready. Follow-up scheduled for ${fuDate}.`
            : 'Your discharge summary is finalized and ready for download on the Patient Portal.',
          deepLink: '/portal',
          metadata: { link: '/portal', summaryId: summary.id },
        });
        if (pat.email) {
          void notificationService.dispatch({
            tenantId: req.tenantId!,
            recipientId: pat.id,
            recipientContact: pat.email,
            channel: 'EMAIL',
            title: 'Discharge Summary & Follow-up Plan Ready',
            message: `Hello ${pat.firstName || 'Patient'},\n\nYour discharge summary (${summary.summaryNumber || summary.id}) is ready to download from the Patient Portal.${fuDate ? `\n\nFollow-up Visit: ${fuDate}${fu?.doctorName ? ` with ${fu.doctorName}` : ''}` : ''}\n\nWishing you a speedy recovery.`,
            metadata: { summaryId: summary.id },
          });
        }
      }

      res.json({ success: true, data: updated });
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/v1/discharge-summaries/:id/amend
router.post(
  '/:id/amend',
  requireAnyPermission(['ipd.admissions.edit', 'ipd.rounds.create']),
  async (req, res, next) => {
    try {
      const reason = String(req.body?.amendmentReason || '').trim();
      if (reason.length < 5) throw AppError.badRequest('Amendment reason (min 5 characters) is required');

      const summary = await req.prismaTenant.dischargeSummary.findFirst({
        where: {
          id: req.params.id,
          OR: [{ tenantId: req.tenantId! }, { admission: { tenantId: req.tenantId! } }],
        },
        include: {
          admission: {
            include: {
              patient: { select: { id: true, firstName: true, lastName: true, email: true } },
            },
          },
          followUp: true,
        },
      });
      if (!summary) throw AppError.notFound('Discharge summary not found');
      if (!summary.isLocked) throw AppError.badRequest('Only finalized summaries require an amendment');
      await assertMaySign(req, 'amend');

      const before = {
        finalDiagnosis: summary.finalDiagnosis,
        hospitalCourse: summary.hospitalCourse,
        dischargeCondition: summary.dischargeCondition,
      };
      const after = {
        finalDiagnosis: req.body?.finalDiagnosis ?? before.finalDiagnosis,
        hospitalCourse: req.body?.hospitalCourse ?? before.hospitalCourse,
        dischargeCondition: req.body?.dischargeCondition ?? before.dischargeCondition,
      };
      const updated = await req.prismaTenant.$transaction(async (tx: any) => {
        const amended = await tx.dischargeSummary.update({
          where: { id: summary.id },
          data: { status: 'AMENDED', ...after, updatedById: req.user!.userId },
        });
        await tx.dischargeApproval.create({
          data: {
            summaryId: summary.id,
            action: 'AMENDED',
            actorId: req.user!.userId,
            actorName: req.user!.email,
            amendmentReason: reason,
          },
        });
        // The signed text is replaced on the summary, so the earlier wording is kept here
        await tx.auditLog.create({
          data: {
            tenantId: req.tenantId!,
            userId: req.user!.userId,
            action: 'DISCHARGE_SUMMARY_AMENDED',
            entity: 'DischargeSummary',
            entityId: summary.id,
            before,
            after: { ...after, reason },
          },
        });
        return amended;
      });

      res.json({ success: true, data: updated });
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/v1/discharge-summaries/:id/finalize-discharge
router.post(
  '/:id/finalize-discharge',
  requireAnyPermission(['ipd.admissions.edit', 'billing.bills.finalize']),
  async (req, res, next) => {
    try {
      const summary = await req.prismaTenant.dischargeSummary.findFirst({
        where: {
          id: req.params.id,
          OR: [{ tenantId: req.tenantId! }, { admission: { tenantId: req.tenantId! } }],
        },
        include: {
          admission: {
            include: {
              patient: { select: { id: true, firstName: true, lastName: true, email: true } },
            },
          },
          followUp: true,
        },
      });
      if (!summary) throw AppError.notFound('Discharge summary not found');
      if (!['COMPLETED', 'AMENDED'].includes(summary.status)) {
        throw AppError.badRequest('Discharge summary must be approved and finalized before discharging the patient');
      }

      const result = await finalizeAdmissionDischarge({
        prismaTenant: req.prismaTenant,
        tenantId: req.tenantId!,
        userId: req.user!.userId,
        admissionId: summary.admissionId,
        fallbackBranchId: req.branchId && req.branchId !== 'all' ? req.branchId : undefined,
        dischargeDateOverride: summary.dischargeDate,
        canApproveSummary: await maySignAsDoctor(req),
        overridePolicyReason: String(req.body?.overridePolicyReason || ''),
        overrideAuthorized: mayOverrideDischarge(req),
      });

      if (result.alreadyDischarged) {
        return res.json({
          success: true,
          alreadyDischarged: true,
          message: 'Patient is already discharged',
          data: result,
        });
      }

      res.json({
        success: true,
        message: 'Patient discharged and bed released',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }
);

export function renderDischargeSummaryPdf(res: any, summary: any, hospital: any, inline = false) {
  const doc = new PDFDocument({ size: 'A4', margin: 40 });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader(
    'Content-Disposition',
    `${inline ? 'inline' : 'attachment'}; filename="Discharge-Summary-${summary.admission.admissionNumber}.pdf"`
  );
  doc.pipe(res);

  doc.fontSize(16).font('Helvetica-Bold').text(hospital?.name || 'Hospital Discharge Summary', { align: 'center' });
  const hospContactLine = [hospital?.address, hospital?.phone ? `Tel: ${hospital.phone}` : null, hospital?.email, hospital?.registrationNumber ? `Reg: ${hospital.registrationNumber}` : null]
    .filter(Boolean)
    .join('  |  ');
  if (hospContactLine) doc.fontSize(9).font('Helvetica').text(hospContactLine, { align: 'center' });
  doc.moveDown(0.5);
  doc.fontSize(13).font('Helvetica-Bold').text('DISCHARGE SUMMARY', { align: 'center' });
  doc.moveDown(0.5);

  const p = summary.admission.patient;
  const bed = summary.admission.bedAllocations?.[0]?.bed;
  doc.fontSize(9).font('Helvetica');
  doc.text(`Patient: ${p.firstName} ${p.lastName}   |   UHID/MRN: ${p.mrn}   |   Gender: ${p.gender}`);
  doc.text(`Admission No: ${summary.admission.admissionNumber}   |   Ward/Bed: ${bed ? `${bed.ward?.name} / ${bed.bedNumber}` : 'N/A'}`);
  doc.text(`Admitted: ${new Date(summary.admission.admissionDate).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}   |   Discharge Type: ${summary.dischargeType}`);
  if (summary.dischargeDate) {
    doc.text(`Discharged: ${new Date(summary.dischargeDate).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}`);
  }
  doc.text(`Treating Doctor: Dr. ${summary.admission.attendingDoctor?.user?.firstName || ''} ${summary.admission.attendingDoctor?.user?.lastName || ''}`);
  doc.moveDown(0.7);

  const section = (title: string, body?: string | null) => {
    if (!body) return;
    doc.fontSize(10).font('Helvetica-Bold').text(title);
    doc.fontSize(9).font('Helvetica').text(body);
    doc.moveDown(0.4);
  };

  section('Chief Complaints', summary.chiefComplaints);
  section('History of Present Illness', summary.historyOfPresentIllness);
  section('Past Medical History', summary.pastMedicalHistory);
  section('Known Allergies', summary.knownAllergies);
  section('Final Diagnosis', summary.finalDiagnosis);
  section('Clinical Examination Findings', summary.clinicalExamFindings);
  section('Procedures Performed', summary.proceduresPerformed);
  section('Hospital Course & Treatment Provided', summary.hospitalCourse);
  section('Investigation Results', summary.investigationResults);
  section('Condition at Discharge', `${summary.dischargeCondition}${summary.vitalSigns ? ` | Vitals: ${summary.vitalSigns}` : ''}`);

  if (summary.medicationItems?.length > 0) {
    doc.fontSize(10).font('Helvetica-Bold').text('Discharge Medications');
    doc.fontSize(9).font('Helvetica');
    for (const m of summary.medicationItems) {
      doc.text(`• ${m.medicineName} — ${m.dosage}, ${m.frequency}, ${m.route}, for ${m.duration}${m.instructions ? ` (${m.instructions})` : ''}`);
    }
    doc.moveDown(0.4);
  } else if (summary.medications) {
    section('Discharge Medications', summary.medications);
  }

  if (summary.instructions) {
    section('Diet & Activity Instructions', [summary.instructions.dietInstructions, summary.instructions.activityRestrictions].filter(Boolean).join(' | '));
    section('Warning Signs & Emergency Instructions', [summary.instructions.precautions, summary.instructions.emergencyInstructions].filter(Boolean).join(' | '));
  }

  if (summary.followUp) {
    section(
      'Follow-Up Plan',
      `${summary.followUp.followUpDate ? new Date(summary.followUp.followUpDate).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' }) : 'As advised'} — ${summary.followUp.doctorName || ''} ${summary.followUp.instructions || ''}`
    );
  } else if (summary.followUpPlan) {
    section('Follow-Up Plan', summary.followUpPlan);
  }

  const encBills = summary.admission?.encounter?.bills || [];
  const totalBilled = encBills.reduce((acc: number, b: any) => acc + (b.grossTotal || 0), 0);
  const totalPaid = encBills.reduce((acc: number, b: any) => acc + (b.paidAmount || 0), 0);
  const outstandingDue = encBills.reduce((acc: number, b: any) => acc + (b.outstandingAmount || 0), 0);
  section(
    'Final Bill & Dues Summary',
    encBills.length > 0
      ? `Invoices: ${encBills.map((b: any) => b.billNumber).join(', ')}  |  Total Billed: Rs. ${totalBilled.toFixed(2)}  |  Paid: Rs. ${totalPaid.toFixed(2)}  |  Outstanding Due: Rs. ${outstandingDue.toFixed(2)}`
      : 'No inpatient invoices recorded.'
  );

  doc.moveDown(1);
  doc.fontSize(9).font('Helvetica-Bold').text(`Authorized By: ${summary.doctorSignature || `Dr. ${summary.admission.attendingDoctor?.user?.firstName || ''} ${summary.admission.attendingDoctor?.user?.lastName || ''}`}${summary.doctorRegNumber ? ` (Reg: ${summary.doctorRegNumber})` : ''}`);

  doc.end();
}

// GET /api/v1/discharge-summaries/:id/pdf
router.get(
  '/:id/pdf',
  requireAnyPermission(['ipd.admissions.read', 'ipd.rounds.create', 'ipd.nursing.read', 'billing.bills.read']),
  async (req, res, next) => {
    try {
      const summary = await req.prismaTenant.dischargeSummary.findFirst({
        where: {
          id: req.params.id,
          OR: [{ tenantId: req.tenantId! }, { admission: { tenantId: req.tenantId! } }],
        },
        include: {
          admission: {
            include: {
              patient: true,
              department: true,
              attendingDoctor: { include: { user: { select: { firstName: true, lastName: true } } } },
              bedAllocations: { orderBy: { startTime: 'desc' }, take: 1, include: { bed: { include: { ward: true } } } },
              encounter: {
                select: {
                  bills: {
                    where: { status: { not: 'CANCELLED' } },
                    select: { billNumber: true, grossTotal: true, paidAmount: true, outstandingAmount: true, status: true },
                  },
                },
              },
            },
          },
          medicationItems: true,
          instructions: true,
          followUp: true,
        },
      });
      if (!summary) throw AppError.notFound('Discharge summary not found');

      const hospital = summary.hospitalId
        ? await req.prismaTenant.hospital.findUnique({ where: { id: summary.hospitalId } })
        : null;

      renderDischargeSummaryPdf(res, summary, hospital);
    } catch (error) {
      next(error);
    }
  }
);

export default router;
