/**
 * Stale Operational Record Cleanup Policy
 * Automatically closes abandoned ER visits, expired/stale telemedicine sessions,
 * and past-due unstarted OT schedules so operational boards stay accurate.
 */
export const STALE_ER_HOURS = 48;
export const STALE_OT_HOURS = 48;

export async function autoCloseStaleErVisits(db: any, tenantId?: string) {
  const cutoff = new Date(Date.now() - STALE_ER_HOURS * 60 * 60 * 1000);
  const now = new Date();
  const where: any = {
    ...(tenantId ? { tenantId } : {}),
    type: 'EMERGENCY',
    status: { in: ['OPEN', 'WAITING', 'IN_PROGRESS'] },
    startTime: { lt: cutoff },
    admission: { is: null },
  };
  const res = await db.encounter.updateMany({
    where,
    data: { status: 'COMPLETED', endTime: now },
  });
  return { closedErVisits: res.count || 0 };
}

export async function autoCloseStaleOtSchedules(db: any, tenantId?: string) {
  const cutoff = new Date(Date.now() - STALE_OT_HOURS * 60 * 60 * 1000);
  const res = await db.surgerySchedule.updateMany({
    where: {
      ...(tenantId ? { tenantId } : {}),
      status: 'SCHEDULED',
      scheduledStart: { lt: cutoff },
    },
    data: { status: 'CANCELLED' },
  });
  return { closedOtSchedules: res.count || 0 };
}
