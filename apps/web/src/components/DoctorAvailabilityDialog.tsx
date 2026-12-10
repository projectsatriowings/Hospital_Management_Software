'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Dialog, Button, Input, Select } from '@enterprise-hms/ui';
import { Trash2 } from 'lucide-react';
import { schedulingApi } from '@/lib/api';

const DAYS = [
  { value: 1, short: 'Mon', label: 'Monday' },
  { value: 2, short: 'Tue', label: 'Tuesday' },
  { value: 3, short: 'Wed', label: 'Wednesday' },
  { value: 4, short: 'Thu', label: 'Thursday' },
  { value: 5, short: 'Fri', label: 'Friday' },
  { value: 6, short: 'Sat', label: 'Saturday' },
  { value: 0, short: 'Sun', label: 'Sunday' },
];

interface ScheduleRow {
  id: string;
  doctorId: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  slotDuration: number;
}

interface Props {
  isOpen: boolean;
  onClose: () => void;
  doctors: Array<{ id: string; name: string }>;
  initialDoctorId?: string;
  onSaved?: () => void;
}

/**
 * Weekly OPD sessions per doctor. A doctor can have several sessions a day
 * (e.g. 09:00-13:00 and 17:00-20:00). Doctors without any session get the
 * hospital's default OPD hours when booking.
 */
export function DoctorAvailabilityDialog({ isOpen, onClose, doctors, initialDoctorId, onSaved }: Props) {
  const [doctorId, setDoctorId] = useState(initialDoctorId || '');
  const [schedules, setSchedules] = useState<ScheduleRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [days, setDays] = useState<number[]>([1, 2, 3, 4, 5, 6]);
  const [startTime, setStartTime] = useState('09:00');
  const [endTime, setEndTime] = useState('13:00');
  const [slotMinutes, setSlotMinutes] = useState('15');

  useEffect(() => {
    if (isOpen) {
      setDoctorId((prev) => prev || initialDoctorId || doctors[0]?.id || '');
      setError(null);
    }
  }, [isOpen, initialDoctorId, doctors]);

  const load = useCallback(async () => {
    if (!doctorId) {
      setSchedules([]);
      return;
    }
    setLoading(true);
    try {
      const res: any = await schedulingApi.getSchedules({ doctorId });
      setSchedules(Array.isArray(res?.data) ? res.data : []);
    } catch (err: any) {
      setError(err?.message || 'Could not load the schedule');
    } finally {
      setLoading(false);
    }
  }, [doctorId]);

  useEffect(() => {
    if (isOpen) load();
  }, [isOpen, load]);

  const byDay = useMemo(() => {
    const map = new Map<number, ScheduleRow[]>();
    for (const s of schedules) {
      if (!map.has(s.dayOfWeek)) map.set(s.dayOfWeek, []);
      map.get(s.dayOfWeek)!.push(s);
    }
    return map;
  }, [schedules]);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!doctorId) return setError('Select a doctor.');
    if (days.length === 0) return setError('Select at least one day.');
    if (endTime <= startTime) return setError('End time must be after start time.');

    setSaving(true);
    const failures: string[] = [];
    for (const day of days) {
      try {
        await schedulingApi.createSchedule({
          doctorId,
          dayOfWeek: day,
          startTime,
          endTime,
          slotDuration: Number(slotMinutes) || 15,
        });
      } catch (err: any) {
        const label = DAYS.find((d) => d.value === day)?.short;
        failures.push(`${label}: ${err?.message || 'failed'}`);
      }
    }
    setSaving(false);
    if (failures.length) setError(failures.join(' · '));
    await load();
    onSaved?.();
  };

  const handleRemove = async (id: string) => {
    setError(null);
    try {
      await schedulingApi.deleteSchedule(id);
      await load();
      onSaved?.();
    } catch (err: any) {
      setError(err?.message || 'Could not remove the session');
    }
  };

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title="Doctor Availability"
      description="Weekly OPD sessions used to offer appointment slots."
    >
      <div className="space-y-4">
        {error && (
          <div className="p-2.5 rounded-lg bg-critical-bg border border-critical-border text-xs text-critical-text">
            {error}
          </div>
        )}

        <Select
          label="Doctor"
          value={doctorId}
          onChange={(e) => setDoctorId(e.target.value)}
          options={doctors.map((d) => ({ value: d.id, label: d.name }))}
        />

        <div className="rounded-lg border border-border divide-y divide-border">
          {loading ? (
            <p className="p-3 text-xs text-text-muted">Loading sessions...</p>
          ) : schedules.length === 0 ? (
            <p className="p-3 text-xs text-text-muted">
              No sessions yet. Until you add some, this doctor can be booked during the hospital&apos;s
              default OPD hours.
            </p>
          ) : (
            DAYS.filter((d) => byDay.has(d.value)).map((d) => (
              <div key={d.value} className="flex items-start gap-3 p-2.5">
                <span className="w-10 text-xs font-semibold text-text pt-1">{d.short}</span>
                <div className="flex flex-wrap gap-2">
                  {byDay.get(d.value)!.map((s) => (
                    <span
                      key={s.id}
                      className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface-subtle px-2 py-1 text-xs font-mono"
                    >
                      {s.startTime}–{s.endTime}
                      <span className="text-text-muted">({s.slotDuration}m)</span>
                      <button
                        type="button"
                        aria-label={`Remove ${d.label} ${s.startTime} session`}
                        onClick={() => handleRemove(s.id)}
                        className="text-text-muted hover:text-critical"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>
              </div>
            ))
          )}
        </div>

        <form onSubmit={handleAdd} className="space-y-3 rounded-lg border border-border p-3">
          <p className="text-xs font-semibold text-text">Add a session</p>
          <div className="flex flex-wrap gap-1.5">
            {DAYS.map((d) => {
              const on = days.includes(d.value);
              return (
                <button
                  key={d.value}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setDays((prev) => (on ? prev.filter((x) => x !== d.value) : [...prev, d.value]))}
                  className={`px-2.5 py-1 rounded-md border text-xs ${
                    on ? 'bg-brand text-brand-foreground border-brand' : 'bg-surface border-border text-text-muted'
                  }`}
                >
                  {d.short}
                </button>
              );
            })}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <Input label="From" type="time" required value={startTime} onChange={(e) => setStartTime(e.target.value)} />
            <Input label="To" type="time" required value={endTime} onChange={(e) => setEndTime(e.target.value)} />
            <Select
              label="Slot length"
              value={slotMinutes}
              onChange={(e) => setSlotMinutes(e.target.value)}
              options={['10', '15', '20', '30'].map((m) => ({ value: m, label: `${m} min` }))}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={onClose}>
              Done
            </Button>
            <Button type="submit" variant="primary" size="sm" isLoading={saving} disabled={saving || !doctorId}>
              Add Session
            </Button>
          </div>
        </form>
      </div>
    </Dialog>
  );
}
