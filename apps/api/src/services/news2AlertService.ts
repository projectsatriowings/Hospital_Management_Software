import { prisma } from '@enterprise-hms/database';
import type { News2Result } from '@enterprise-hms/types';
import { invalidateSidebarBadgesCache } from '../routes/platform';
import { notificationService } from './notifications';

export interface News2EscalationInput {
  prismaTenant: any;
  tenantId: string;
  patientId: string;
  userId: string;
  news2: News2Result;
  source: 'IPD_NURSING' | 'OPD_VITALS';
  admissionId?: string;
  encounterId?: string;
}

/**
 * Triggers clinical escalation when NEWS2 score >= 5 or any single parameter scores 3 (Red Flag):
 * 1) Creates an active clinical PatientAlert flag on the patient record
 * 2) Dispatches in-app Notifications to active Doctors & Nurses (bell count)
 * 3) Records AuditLog (NEWS2_ESCALATION_ALERT_CREATED)
 * 4) Invalidates sidebar-badges cache so Critical Alerts & Bell update immediately
 */
export async function triggerNews2EscalationAlert(input: News2EscalationInput) {
  const { prismaTenant, tenantId, patientId, userId, news2, source, admissionId, encounterId } = input;
  if (news2.score < 5 && !news2.redFlag) {
    return null;
  }

  const severity = news2.risk === 'HIGH' ? 'HIGH' : 'MEDIUM';
  const description = `NEWS2 ${news2.score} (${news2.risk}${news2.redFlag ? ' RED FLAG' : ''}): ${news2.escalationAlert}`;

  // Supersede previous unacknowledged NEWS2 alerts for this patient so active flag reflects latest vitals
  await prismaTenant.patientAlert
    .updateMany({
      where: {
        patientId,
        alertType: 'CLINICAL',
        isActive: true,
        description: { startsWith: 'NEWS2 ' },
      },
      data: { isActive: false },
    })
    .catch(() => {});

  const alert = await prismaTenant.patientAlert.create({
    data: {
      patientId,
      alertType: 'CLINICAL',
      description,
      severity,
      isActive: true,
      recordedById: userId,
    },
  });

  await prismaTenant.auditLog
    .create({
      data: {
        tenantId,
        userId,
        action: 'NEWS2_ESCALATION_ALERT_CREATED',
        entity: 'PatientAlert',
        entityId: alert.id,
        after: {
          patientId,
          admissionId: admissionId || null,
          encounterId: encounterId || null,
          source,
          score: news2.score,
          risk: news2.risk,
          redFlag: news2.redFlag,
          redFlagParameters: news2.redFlagParameters,
        },
      },
    })
    .catch(() => {});

  // Enrich notification with patient name, MRN, bed, score, and IST time
  const [patientRow, activeBedAlloc] = await Promise.all([
    prismaTenant.patient
      .findFirst({
        where: { id: patientId },
        select: { firstName: true, lastName: true, mrn: true },
      })
      .catch(() => null),
    admissionId
      ? prismaTenant.bedAllocation
          .findFirst({
            where: { admissionId, status: 'ACTIVE' },
            select: { bed: { select: { bedNumber: true, ward: { select: { name: true } } } } },
          })
          .catch(() => null)
      : Promise.resolve(null),
  ]);
  const patientName = patientRow
    ? `${patientRow.firstName || ''} ${patientRow.lastName || ''}`.trim()
    : 'Patient';
  const patientMrn = patientRow?.mrn || 'N/A';
  const bedLabel = activeBedAlloc?.bed
    ? `${activeBedAlloc.bed.ward?.name ? `${activeBedAlloc.bed.ward.name} / ` : ''}${activeBedAlloc.bed.bedNumber}`
    : 'OPD';
  const recordedTimeIst = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(new Date());

  const enrichedMessage = `${patientName} (MRN: ${patientMrn}) · Bed ${bedLabel} · ${description} · ${recordedTimeIst} IST`;

  // Notify clinical staff (Doctors & Nurses) via in-app notifications + clear badge cache
  const link = admissionId ? `/ipd/chart/${admissionId}` : `/opd/consultation/${encounterId}`;
  try {
    // Dedupe: mark prior unread NEWS2 notifications for this patient/link as read before issuing the new one
    await notificationService.resolveByPatientId(tenantId, patientId, 'NEWS2').catch(() => 0);
    await notificationService.supersedeByDeepLink(tenantId, link, 'NEWS2');

    const recipients = await prisma.user.findMany({
      where: {
        tenantId,
        isActive: true,
        roles: {
          some: {
            role: {
              name: { in: ['Doctor', 'Nurse', 'Hospital Admin', 'DOCTOR', 'NURSE', 'HOSPITAL_ADMIN'] },
            },
          },
        },
      },
      select: { id: true },
      take: 50,
    });
    const uniqueRecipientIds = Array.from(new Set([...recipients.map((r) => r.id), userId]));
    if (uniqueRecipientIds.length > 0) {
      await Promise.all(
        uniqueRecipientIds.map((recipientId) =>
          notificationService.dispatch({
            tenantId,
            recipientId,
            channel: 'IN_APP',
            priority: news2.risk === 'HIGH' ? 'CRITICAL' : 'HIGH',
            title:
              news2.risk === 'HIGH'
                ? `URGENT: NEWS2 ${news2.score} HIGH — ${patientName} (${patientMrn})`
                : `NEWS2 ${news2.score} Alert — ${patientName} (${patientMrn})`,
            message: enrichedMessage,
            deepLink: link,
            metadata: {
              link,
              patientId,
              patientName,
              mrn: patientMrn,
              bed: bedLabel,
              alertId: alert.id,
              admissionId: admissionId || null,
              encounterId: encounterId || null,
              news2Score: news2.score,
              news2Risk: news2.risk,
              redFlag: news2.redFlag,
              recordedAtIst: `${recordedTimeIst} IST`,
            },
          })
        )
      );
    }
  } catch {
    // Non-blocking notification fan-out
  }

  await invalidateSidebarBadgesCache(tenantId);
  return alert;
}

/**
 * Resolves any active NEWS2 escalation alerts for a patient when a newer assessment
 * normalizes to LOW risk without a red flag, preventing contradictory LOW + RED FLAG badges.
 */
export async function resolveNormalizedNews2Alerts(params: {
  prismaTenant: any;
  tenantId: string;
  patientId: string;
}): Promise<void> {
  const { prismaTenant, tenantId, patientId } = params;
  await prismaTenant.patientAlert
    .updateMany({
      where: {
        patientId,
        isActive: true,
        description: { contains: 'NEWS2', mode: 'insensitive' },
      },
      data: {
        isActive: false,
      },
    })
    .catch(() => {});
  await notificationService.resolveByPatientId(tenantId, patientId, 'NEWS2').catch(() => 0);
  await invalidateSidebarBadgesCache(tenantId);
}
