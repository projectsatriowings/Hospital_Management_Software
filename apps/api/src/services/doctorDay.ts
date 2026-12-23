/**
 * Dashboard cards that depend on the doctor type the admin chose: a surgeon's surgeries, the
 * patients in ICU, a doctor's own inpatients. Doctors without a type keep the general dashboard.
 */
export interface DaySection {
  id: string;
  title: string;
  href: string;
  items: Array<{ label: string; value: number | string; href?: string; tone?: string }>;
}

export interface DayList {
  id: string;
  title: string;
  href: string;
  emptyText: string;
  total: number;
  rows: Array<{
    id: string;
    time?: string;
    title: string;
    detail: string;
    status: string;
    tone?: 'critical' | 'warning' | 'stable' | 'info';
    href?: string;
  }>;
}

const LIST_LIMIT = 10;
const ACTIVE_ADMISSION = ['ADMITTED', 'TRANSFERRED', 'DISCHARGE_PLANNED'];
const DEFAULT_ORDER = ['appointments', 'queue', 'opd', 'surgery', 'ipd', 'icu', 'emergency'];
const LEADING_SECTIONS: Record<string, string[]> = {
  SURGEON: ['surgery', 'ipd'],
  ANAESTHETIST: ['surgery', 'icu'],
  INTENSIVIST: ['icu', 'ipd'],
  EMERGENCY: ['emergency', 'ipd'],
};

/** The work a doctor of this type does most comes first; the rest keep the usual order. */
export function orderSections<T extends { id: string }>(sections: T[], doctorType: string): T[] {
  const order = [...new Set([...(LEADING_SECTIONS[doctorType] || []), ...DEFAULT_ORDER])];
  const rank = (id: string) => (order.includes(id) ? order.indexOf(id) : order.length);
  return [...sections].sort((a, b) => rank(a.id) - rank(b.id));
}

const patientName = (p: any) => [p?.firstName, p?.lastName].filter(Boolean).join(' ') || 'Patient';

interface DoctorDayInput {
  db: any;
  userId: string;
  doctorId: string;
  doctorType: string;
  branchId?: string;
  dayStart: Date;
  dayEnd: Date;
  weekEnd: Date;
  show: { surgery: boolean; icu: boolean; inpatients: boolean };
}

type Loaded = { section: DaySection; list?: DayList } | null;

export async function loadDoctorDay(input: DoctorDayInput): Promise<{ sections: DaySection[]; lists: DayList[] }> {
  const loaded: Loaded[] = await Promise.all([
    input.show.surgery ? loadSurgeries(input) : null,
    input.show.icu ? loadIcu(input) : null,
    input.show.inpatients ? loadInpatients(input) : null,
  ]);
  return {
    sections: loaded.flatMap((l) => (l ? [l.section] : [])),
    lists: loaded.flatMap((l) => (l?.list ? [l.list] : [])),
  };
}

async function loadSurgeries({ db, userId, doctorId, doctorType, branchId, dayStart, dayEnd, weekEnd }: DoctorDayInput): Promise<Loaded> {
  const isAnaesthetist = doctorType === 'ANAESTHETIST';
  const inBranch = branchId ? { ot: { branchId } } : {};
  const noAnaesthetist = { ...inBranch, team: { none: { role: 'ANESTHETIST' } } };
  const mine = {
    OR: [
      { team: { some: { userId } } },
      // Asked for by this doctor and booked before anyone chose the surgeon
      { request: { requestedById: doctorId }, team: { none: { role: 'SURGEON' } } },
    ],
  };
  // Running past midnight still counts as today's work
  const today = {
    OR: [
      { status: { not: 'CANCELLED' }, scheduledStart: { gte: dayStart, lt: dayEnd } },
      { status: 'IN_PROGRESS', scheduledStart: { lt: dayStart } },
    ],
  };

  const [surgeries, upcoming, waitingForSlot] = await Promise.all([
    db.surgerySchedule.findMany({
      where: { AND: [today, isAnaesthetist ? { OR: [mine, noAnaesthetist] } : mine] },
      orderBy: { scheduledStart: 'asc' },
      select: {
        id: true,
        scheduledStart: true,
        status: true,
        ot: { select: { name: true } },
        team: { select: { userId: true, role: true } },
        request: {
          select: {
            requestedById: true,
            procedureName: true,
            patient: { select: { id: true, firstName: true, lastName: true, mrn: true } },
          },
        },
      },
    }),
    db.surgerySchedule.count({
      where: { AND: [mine, { status: 'SCHEDULED', scheduledStart: { gte: dayEnd, lt: weekEnd } }] },
    }),
    isAnaesthetist
      ? 0
      : db.surgeryRequest.count({ where: { requestedById: doctorId, status: { in: ['REQUESTED', 'APPROVED'] } } }),
  ]);

  const has = (s: any, role: string) => s.team.some((m: any) => m.role === role);
  const isMine = (s: any) =>
    s.team.some((m: any) => m.userId === userId) || (s.request.requestedById === doctorId && !has(s, 'SURGEON'));
  const own = surgeries.filter(isMine);
  const notStarted = own.filter((s: any) => ['SCHEDULED', 'PREPARING'].includes(s.status)).length;
  const inTheatre = own.filter((s: any) => s.status === 'IN_PROGRESS').length;
  const openWithoutAnaesthetist = surgeries.filter((s: any) => !has(s, 'ANESTHETIST') && s.status !== 'COMPLETED').length;

  return {
    section: {
      id: 'surgery',
      title: 'My surgeries',
      href: '/operations/ot',
      items: [
        { label: 'Today', value: own.length },
        { label: 'Not started yet', value: notStarted, tone: notStarted > 0 ? 'warning' : undefined },
        { label: 'In theatre now', value: inTheatre },
        { label: 'Next 6 days', value: upcoming },
        isAnaesthetist
          ? {
              label: 'No anaesthetist chosen today',
              value: openWithoutAnaesthetist,
              tone: openWithoutAnaesthetist > 0 ? 'critical' : undefined,
            }
          : { label: 'My requests without a slot', value: waitingForSlot, tone: waitingForSlot > 0 ? 'warning' : undefined },
      ],
    },
    list: {
      id: 'surgery',
      title: "Today's surgeries",
      href: '/operations/ot',
      emptyText: 'No surgeries for you today.',
      total: surgeries.length,
      rows: surgeries.slice(0, LIST_LIMIT).map((s: any) => {
        const missing =
          s.status === 'COMPLETED'
            ? null
            : isAnaesthetist && !has(s, 'ANESTHETIST')
              ? 'No anaesthetist chosen'
              : !isAnaesthetist && !has(s, 'SURGEON')
                ? 'No surgeon chosen'
                : null;
        return {
          id: s.id,
          time: s.scheduledStart,
          title: patientName(s.request.patient),
          detail: [s.request.procedureName, s.ot.name, s.request.patient?.mrn, missing].filter(Boolean).join(' · '),
          status: s.status,
          tone: missing ? 'warning' : s.status === 'COMPLETED' ? 'stable' : 'info',
          href: s.request.patient ? `/patients/${s.request.patient.id}` : undefined,
        };
      }),
    },
  };
}

const ACUITY = ['LOW', 'MODERATE', 'HIGH', 'CRITICAL'];

async function loadIcu({ db, branchId, dayStart }: DoctorDayInput): Promise<Loaded> {
  // Same rule as the bed board: an ICU ward, or an ICU / ventilator bed in any ward
  const icuBed = {
    ...(branchId ? { ward: { branchId } } : {}),
    OR: [{ ward: { wardType: 'ICU' } }, { bedType: { in: ['ICU', 'VENTILATOR'] } }],
  };
  const [admissions, freeBeds] = await Promise.all([
    db.admission.findMany({
      where: { status: { in: ACTIVE_ADMISSION }, bedAllocations: { some: { status: 'ACTIVE', bed: icuBed } } },
      select: {
        id: true,
        encounterId: true,
        patient: { select: { firstName: true, lastName: true, mrn: true } },
        bedAllocations: {
          where: { status: 'ACTIVE' },
          select: { bed: { select: { bedNumber: true, ward: { select: { name: true } } } } },
        },
      },
    }),
    db.bed.count({ where: { ...icuBed, status: 'AVAILABLE' } }),
  ]);
  const readings = admissions.length
    ? await db.iCUFlowsheet.findMany({
        where: { encounterId: { in: admissions.map((a: any) => a.encounterId) } },
        orderBy: { recordTime: 'desc' },
        distinct: ['encounterId'],
        select: { encounterId: true, recordTime: true, vitalSigns: true },
      })
    : [];
  const latest = new Map<string, any>(readings.map((r: any) => [r.encounterId, r]));

  const patients = admissions
    .map((a: any) => {
      const reading = latest.get(a.encounterId);
      const vitals = (reading?.vitalSigns || {}) as any;
      return {
        admission: a,
        recordTime: reading?.recordTime as Date | undefined,
        acuity: reading ? String(vitals.preliminaryAcuityIndicator?.riskCategory || 'LOW') : null,
        alarms: Array.isArray(vitals.criticalAlarms) ? (vitals.criticalAlarms as string[]) : [],
      };
    })
    .sort(
      (x: any, y: any) =>
        y.alarms.length - x.alarms.length || ACUITY.indexOf(y.acuity || '') - ACUITY.indexOf(x.acuity || '')
    );
  const withAlarms = patients.filter((p: any) => p.alarms.length > 0).length;
  const notRecorded = patients.filter((p: any) => !p.recordTime || p.recordTime < dayStart).length;

  return {
    section: {
      id: 'icu',
      title: 'ICU',
      href: '/icu',
      items: [
        { label: 'Patients in ICU', value: patients.length },
        { label: 'With critical alarms', value: withAlarms, tone: withAlarms > 0 ? 'critical' : undefined },
        { label: 'No reading today', value: notRecorded, tone: notRecorded > 0 ? 'warning' : undefined },
        { label: 'Free ICU beds', value: freeBeds, tone: freeBeds === 0 ? 'critical' : 'stable' },
      ],
    },
    list: {
      id: 'icu',
      title: 'ICU patients',
      href: '/icu',
      emptyText: 'No patients in ICU beds.',
      total: patients.length,
      rows: patients.slice(0, LIST_LIMIT).map(({ admission, recordTime, acuity, alarms }: any) => {
        const bed = admission.bedAllocations[0]?.bed;
        return {
          id: admission.id,
          time: recordTime,
          title: patientName(admission.patient),
          detail: [bed && `${bed.ward.name}, bed ${bed.bedNumber}`, admission.patient?.mrn, ...alarms]
            .filter(Boolean)
            .join(' · '),
          status: acuity ? `${acuity} acuity` : 'No reading yet',
          tone: alarms.length > 0 ? 'critical' : !acuity || acuity !== 'LOW' ? 'warning' : 'stable',
          href: `/ipd/chart/${admission.id}`,
        };
      }),
    },
  };
}

async function loadInpatients({ db, doctorId, doctorType, branchId, dayStart, dayEnd }: DoctorDayInput): Promise<Loaded> {
  const mine = {
    status: { in: ACTIVE_ADMISSION },
    OR: [{ attendingDocId: doctorId }, { admittingDocId: doctorId }],
  };
  const [total, admittedToday, noRoundToday, dischargePlanned, freeBeds] = await Promise.all([
    db.admission.count({ where: mine }),
    db.admission.count({ where: { ...mine, admissionDate: { gte: dayStart, lt: dayEnd } } }),
    db.admission.count({ where: { ...mine, doctorRounds: { none: { createdAt: { gte: dayStart } } } } }),
    db.admission.count({ where: { ...mine, status: 'DISCHARGE_PLANNED' } }),
    // An emergency doctor needs to know whether there is a bed to admit into
    doctorType === 'EMERGENCY'
      ? db.bed.count({ where: { status: 'AVAILABLE', ...(branchId ? { ward: { branchId } } : {}) } })
      : null,
  ]);
  return {
    section: {
      id: 'ipd',
      title: 'My inpatients',
      href: '/ipd',
      items: [
        { label: 'Under my care', value: total },
        { label: 'No round yet today', value: noRoundToday, tone: noRoundToday > 0 ? 'warning' : undefined },
        { label: 'Admitted today', value: admittedToday },
        { label: 'Discharge planned', value: dischargePlanned },
        ...(freeBeds === null
          ? []
          : [{ label: 'Free beds', value: freeBeds, tone: freeBeds === 0 ? 'critical' : 'stable' }]),
      ],
    },
  };
}
