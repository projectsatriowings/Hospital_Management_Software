'use client';

import { formatDateTimeIN, formatDateIN } from '@/lib/dateFormat';
import React, { useEffect, useMemo, useState } from 'react';
import { Calendar, Clock, FileText, Plus, Save } from 'lucide-react';
import { doctorSelfApi } from '@/lib/api';
import { Button, DateInput, Input } from '@enterprise-hms/ui';

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ORDERED_DAYS = [1, 2, 3, 4, 5, 6, 0]; // Monday -> Sunday

interface DayConfig {
  dayOfWeek: number;
  enabled: boolean;
  morningEnabled: boolean;
  morningStart: string;
  morningEnd: string;
  afternoonEnabled: boolean;
  afternoonStart: string;
  afternoonEnd: string;
}

const defaultDays = (): DayConfig[] =>
  ORDERED_DAYS.map((d) => ({
    dayOfWeek: d,
    enabled: d !== 0,
    morningEnabled: true,
    morningStart: '09:00',
    morningEnd: '13:00',
    afternoonEnabled: true,
    afternoonStart: '14:00',
    afternoonEnd: '17:00',
  }));

function minutesBetween(start: string, end: string): number {
  const [sh, sm] = start.split(':').map(Number);
  const [eh, em] = end.split(':').map(Number);
  if (Number.isNaN(sh) || Number.isNaN(eh)) return 0;
  return Math.max(0, eh * 60 + em - (sh * 60 + sm));
}

export default function DoctorSchedulePage() {
  const [tab, setTab] = useState<'schedule' | 'leave' | 'reports'>('schedule');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const [doctor, setDoctor] = useState<any>(null);
  const [days, setDays] = useState<DayConfig[]>(defaultDays);
  const [slotDuration, setSlotDuration] = useState(15);
  const [leaves, setLeaves] = useState<any[]>([]);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Leave form
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [leaveCategory, setLeaveCategory] = useState<'FULL_DAY' | 'HALF_DAY'>('FULL_DAY');
  const [leaveSession, setLeaveSession] = useState<'MORNING' | 'AFTERNOON'>('MORNING');
  const [leaveReason, setLeaveReason] = useState('');

  // Report filters
  const [reportFilter, setReportFilter] = useState<'all' | 'today' | 'month' | 'custom'>('all');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');

  // Centered Modals state
  const [editModalLeave, setEditModalLeave] = useState<any | null>(null);
  const [editFrom, setEditFrom] = useState('');
  const [editTo, setEditTo] = useState('');
  const [editType, setEditType] = useState('FULL_DAY');
  const [editReason, setEditReason] = useState('');
  const [amendReason, setAmendReason] = useState('');

  const [cancelModalLeave, setCancelModalLeave] = useState<any | null>(null);
  const [cancelReasonInput, setCancelReasonInput] = useState('');

  const [historyModal, setHistoryModal] = useState<{ leave: any; logs: any[] } | null>(null);

  const loadAll = async () => {
    setLoading(true);
    try {
      const [schedRes, leaveRes] = await Promise.all([
        doctorSelfApi.getMySchedule(),
        doctorSelfApi.getMyLeaves(),
      ]);
      const doc = schedRes?.data?.doctor;
      const rows: any[] = schedRes?.data?.schedules || [];
      setDoctor(doc);
      setLeaves(leaveRes?.data || []);

      if (rows.length > 0) {
        const latest = rows.reduce((max: string, r: any) => (r.updatedAt && r.updatedAt > max ? r.updatedAt : max), '');
        setLastUpdated(latest || null);
        setSlotDuration(rows[0].slotDuration || 15);
        const byDay = new Map<number, any[]>();
        for (const r of rows) {
          const list = byDay.get(r.dayOfWeek) || [];
          list.push(r);
          byDay.set(r.dayOfWeek, list);
        }
        setDays(
          ORDERED_DAYS.map((d) => {
            const sessions = (byDay.get(d) || []).sort((a, b) => a.startTime.localeCompare(b.startTime));
            if (sessions.length === 0) {
              return {
                dayOfWeek: d,
                enabled: false,
                morningEnabled: false,
                morningStart: '09:00',
                morningEnd: '13:00',
                afternoonEnabled: false,
                afternoonStart: '14:00',
                afternoonEnd: '17:00',
              };
            }
            const morning = sessions.find((s) => s.startTime < '13:00');
            const afternoon = sessions.find((s) => s.startTime >= '13:00');
            return {
              dayOfWeek: d,
              enabled: true,
              morningEnabled: !!morning,
              morningStart: morning?.startTime || '09:00',
              morningEnd: morning?.endTime || '13:00',
              afternoonEnabled: !!afternoon,
              afternoonStart: afternoon?.startTime || '14:00',
              afternoonEnd: afternoon?.endTime || '17:00',
            };
          })
        );
      }
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message || 'Failed to load doctor schedule' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const handleSaveSchedule = async () => {
    setFeedback(null);
    setSaving(true);
    try {
      await doctorSelfApi.saveMySchedule({ days, slotDuration });
      setFeedback({ type: 'success', message: 'Working schedule saved successfully.' });
      setIsEditing(false);
      await loadAll();
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message || 'Failed to save schedule' });
    } finally {
      setSaving(false);
    }
  };

  const handleSubmitLeave = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    const effectiveTo = leaveCategory === 'HALF_DAY' ? fromDate : toDate;
    if (!fromDate || !effectiveTo) {
      setFeedback({ type: 'error', message: 'From Date and To Date are required.' });
      return;
    }
    if (effectiveTo < fromDate) {
      setFeedback({ type: 'error', message: 'To Date must be greater than or equal to From Date.' });
      return;
    }
    const resolvedLeaveType =
      leaveCategory === 'FULL_DAY'
        ? 'FULL_DAY'
        : leaveSession === 'MORNING'
        ? 'HALF_DAY_MORNING'
        : 'HALF_DAY_AFTERNOON';
    setSaving(true);
    try {
      await doctorSelfApi.submitMyLeave({
        fromDate,
        toDate: effectiveTo,
        leaveType: resolvedLeaveType,
        reason: leaveReason,
      });
      setFeedback({ type: 'success', message: 'Leave request submitted.' });
      setFromDate('');
      setToDate('');
      setLeaveReason('');
      await loadAll();
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message || 'Failed to submit leave' });
    } finally {
      setSaving(false);
    }
  };

  const totalWeeklyHours = useMemo(() => {
    let mins = 0;
    for (const d of days) {
      if (!d.enabled) continue;
      if (d.morningEnabled) mins += minutesBetween(d.morningStart, d.morningEnd);
      if (d.afternoonEnabled) mins += minutesBetween(d.afternoonStart, d.afternoonEnd);
    }
    return (mins / 60).toFixed(1);
  }, [days]);

  const filteredLeaves = useMemo(() => {
    const now = new Date();
    const todayStr = now.toISOString().slice(0, 10);
    const monthPrefix = todayStr.slice(0, 7);
    return leaves.filter((l) => {
      const d = String(l.startDate).slice(0, 10);
      if (reportFilter === 'today') return d === todayStr;
      if (reportFilter === 'month') return d.startsWith(monthPrefix);
      if (reportFilter === 'custom') {
        if (customFrom && d < customFrom) return false;
        if (customTo && d > customTo) return false;
      }
      return true;
    });
  }, [leaves, reportFilter, customFrom, customTo]);

  if (loading) {
    return <div className="p-6 text-sm text-text-muted">Loading doctor schedule &amp; leaves...</div>;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-text">
            {doctor?.user ? 'My Schedule, Leave & Reports' : 'Doctor Schedules, Leave & Reports'}
          </h1>
          <p className="text-xs text-text-muted mt-0.5">
            {doctor ? `Dr. ${doctor.user?.firstName} ${doctor.user?.lastName} • ${doctor.department?.name || ''} (${doctor.branch?.name || ''})` : 'Configure your working hours and leave requests.'}
          </p>
        </div>
        <div className="flex items-center gap-2 bg-surface-subtle p-1 rounded-xl border border-border">
          <button
            type="button"
            onClick={() => setTab('schedule')}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium ${tab === 'schedule' ? 'bg-surface text-text shadow-sm' : 'text-text-muted'}`}
          >
            <Clock className="w-3.5 h-3.5 inline mr-1" /> My Schedule
          </button>
          <button
            type="button"
            onClick={() => setTab('leave')}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium ${tab === 'leave' ? 'bg-surface text-text shadow-sm' : 'text-text-muted'}`}
          >
            <Calendar className="w-3.5 h-3.5 inline mr-1" /> Leave Management
          </button>
          <button
            type="button"
            onClick={() => setTab('reports')}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium ${tab === 'reports' ? 'bg-surface text-text shadow-sm' : 'text-text-muted'}`}
          >
            <FileText className="w-3.5 h-3.5 inline mr-1" /> Reports
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`rounded-xl border px-4 py-3 text-xs ${
            feedback.type === 'success'
              ? 'border-success-border bg-success-bg text-success-text'
              : 'border-critical-border bg-critical-bg text-critical-text'
          }`}
        >
          {feedback.message}
        </div>
      )}

      {tab === 'schedule' && (
        <div className="bg-surface border border-border rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-3">
              <label className="text-xs font-medium text-text">Appointment Duration (mins):</label>
              <input
                type="number"
                min={5}
                max={120}
                disabled={!isEditing}
                value={slotDuration}
                onChange={(e) => setSlotDuration(Number(e.target.value) || 15)}
                className="w-24 rounded-lg border border-border bg-surface px-2.5 py-1.5 text-sm text-text disabled:opacity-60"
              />
              {!isEditing && lastUpdated && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium bg-success-bg text-success-text border border-success-border">
                  ✓ Saved • Last updated: {formatDateTimeIN(lastUpdated)}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              {doctor && (!isEditing ? (
                <Button variant="primary" size="sm" onClick={() => setIsEditing(true)}>
                  Edit Schedule
                </Button>
              ) : (
                <>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setIsEditing(false);
                      loadAll();
                    }}
                  >
                    Cancel
                  </Button>
                  <Button variant="primary" size="sm" isLoading={saving} onClick={handleSaveSchedule}>
                    <Save className="w-3.5 h-3.5 mr-1.5" /> Save Working Schedule
                  </Button>
                </>
              ))}
            </div>
          </div>

          <div className="divide-y divide-border">
            {days.map((d, idx) => (
              <div key={d.dayOfWeek} className="py-3 grid grid-cols-1 md:grid-cols-12 gap-3 items-center text-xs">
                <div className="md:col-span-2 flex items-center gap-2">
                  <input
                    type="checkbox"
                    disabled={!isEditing}
                    checked={d.enabled}
                    onChange={(e) => {
                      const next = [...days];
                      next[idx] = { ...d, enabled: e.target.checked };
                      setDays(next);
                    }}
                  />
                  <span className="font-semibold text-text">{DAY_NAMES[d.dayOfWeek]}</span>
                </div>

                {d.enabled ? (
                  <>
                    <div className="md:col-span-5 flex items-center gap-2">
                      <input
                        type="checkbox"
                        disabled={!isEditing}
                        checked={d.morningEnabled}
                        onChange={(e) => {
                          const next = [...days];
                          next[idx] = { ...d, morningEnabled: e.target.checked };
                          setDays(next);
                        }}
                      />
                      <span className="text-text-muted w-16">Morning</span>
                      <input
                        type="time"
                        disabled={!isEditing || !d.morningEnabled}
                        value={d.morningStart}
                        onChange={(e) => {
                          const next = [...days];
                          next[idx] = { ...d, morningStart: e.target.value };
                          setDays(next);
                        }}
                        className="rounded border border-border bg-surface px-2 py-1 text-text disabled:opacity-40"
                      />
                      <span>–</span>
                      <input
                        type="time"
                        disabled={!isEditing || !d.morningEnabled}
                        value={d.morningEnd}
                        onChange={(e) => {
                          const next = [...days];
                          next[idx] = { ...d, morningEnd: e.target.value };
                          setDays(next);
                        }}
                        className="rounded border border-border bg-surface px-2 py-1 text-text disabled:opacity-40"
                      />
                    </div>
                    <div className="md:col-span-5 flex items-center gap-2">
                      <input
                        type="checkbox"
                        disabled={!isEditing}
                        checked={d.afternoonEnabled}
                        onChange={(e) => {
                          const next = [...days];
                          next[idx] = { ...d, afternoonEnabled: e.target.checked };
                          setDays(next);
                        }}
                      />
                      <span className="text-text-muted w-16">Afternoon</span>
                      <input
                        type="time"
                        disabled={!isEditing || !d.afternoonEnabled}
                        value={d.afternoonStart}
                        onChange={(e) => {
                          const next = [...days];
                          next[idx] = { ...d, afternoonStart: e.target.value };
                          setDays(next);
                        }}
                        className="rounded border border-border bg-surface px-2 py-1 text-text disabled:opacity-40"
                      />
                      <span>–</span>
                      <input
                        type="time"
                        disabled={!isEditing || !d.afternoonEnabled}
                        value={d.afternoonEnd}
                        onChange={(e) => {
                          const next = [...days];
                          next[idx] = { ...d, afternoonEnd: e.target.value };
                          setDays(next);
                        }}
                        className="rounded border border-border bg-surface px-2 py-1 text-text disabled:opacity-40"
                      />
                    </div>
                  </>
                ) : (
                  <div className="md:col-span-10 text-text-muted italic">Holiday / Off</div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'leave' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <form onSubmit={handleSubmitLeave} className="bg-surface border border-border rounded-xl p-5 space-y-4">
            <h2 className="text-sm font-bold text-text">Request Leave</h2>
            <div className="grid grid-cols-2 gap-3">
              <DateInput
                label="From Date *"
                required
                value={fromDate}
                onChange={(e) => {
                  setFromDate(e.target.value);
                  if (leaveCategory === 'HALF_DAY' || !toDate || toDate < e.target.value) {
                    setToDate(e.target.value);
                  }
                }}
              />
              <DateInput
                label="To Date *"
                required
                disabled={leaveCategory === 'HALF_DAY'}
                min={fromDate || undefined}
                value={leaveCategory === 'HALF_DAY' ? fromDate : toDate}
                onChange={(e) => setToDate(e.target.value)}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-text mb-1">Leave Type *</label>
              <select
                value={leaveCategory}
                onChange={(e) => {
                  const val = e.target.value as 'FULL_DAY' | 'HALF_DAY';
                  setLeaveCategory(val);
                  if (val === 'HALF_DAY' && fromDate) setToDate(fromDate);
                }}
                className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-text"
              >
                <option value="FULL_DAY">Full Day Leave</option>
                <option value="HALF_DAY">Half Day Leave</option>
              </select>
            </div>
            {leaveCategory === 'HALF_DAY' && (
              <div>
                <label className="block text-xs font-medium text-text mb-1">Session *</label>
                <select
                  value={leaveSession}
                  onChange={(e) => setLeaveSession(e.target.value as 'MORNING' | 'AFTERNOON')}
                  className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-text"
                >
                  <option value="MORNING">Morning</option>
                  <option value="AFTERNOON">Afternoon</option>
                </select>
              </div>
            )}
            <Input
              label="Reason *"
              required
              value={leaveReason}
              onChange={(e) => setLeaveReason(e.target.value)}
              placeholder="Personal / Medical / Conference"
            />
            <Button type="submit" variant="primary" isLoading={saving} className="w-full">
              <Plus className="w-3.5 h-3.5 mr-1.5" /> Submit Leave Request
            </Button>
          </form>

          <div className="lg:col-span-2 bg-surface border border-border rounded-xl p-5">
            <h2 className="text-sm font-bold text-text mb-3">Leave History ({leaves.length})</h2>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="border-b border-border text-text-muted">
                  <tr>
                    <th className="py-2">From Date</th>
                    <th className="py-2">To Date</th>
                    <th className="py-2">Leave Type</th>
                    <th className="py-2">Session</th>
                    <th className="py-2">Total</th>
                    <th className="py-2">Reason</th>
                    <th className="py-2">Status</th>
                    <th className="py-2">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {leaves.map((l) => {
                    const isHalf = l.leaveType === 'HALF_DAY_MORNING' || l.leaveType === 'HALF_DAY_AFTERNOON';
                    const sessionLabel =
                      l.leaveType === 'HALF_DAY_MORNING'
                        ? 'Morning'
                        : l.leaveType === 'HALF_DAY_AFTERNOON'
                        ? 'Afternoon'
                        : 'Full Day';
                    const startMs = new Date(String(l.startDate).slice(0, 10)).getTime();
                    const endMs = new Date(String(l.endDate).slice(0, 10)).getTime();
                    const totalDays = isHalf
                      ? '0.5 day'
                      : `${Math.max(1, Math.round((endMs - startMs) / 86400000) + 1)} day(s)`;
                    return (
                      <tr key={l.id}>
                        <td className="py-2 font-medium text-text">{formatDateIN(l.startDate)}</td>
                        <td className="py-2 font-medium text-text">{formatDateIN(l.endDate)}</td>
                        <td className="py-2">{isHalf ? 'Half Day' : 'Full Day'}</td>
                        <td className="py-2">{sessionLabel}</td>
                        <td className="py-2">{totalDays}</td>
                        <td className="py-2 text-text-muted">{l.reason}</td>
                        <td className="py-2 font-semibold">{l.status}</td>
                        <td className="py-2">
                          <div className="flex flex-wrap gap-1.5">
                            {l.status === 'PENDING' && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditModalLeave(l);
                                    setEditFrom(String(l.startDate).slice(0, 10));
                                    setEditTo(String(l.endDate).slice(0, 10));
                                    setEditType(l.leaveType);
                                    setEditReason(l.reason || '');
                                    setAmendReason('');
                                  }}
                                  className="px-2 py-0.5 rounded border border-border text-[11px] hover:bg-surface-subtle"
                                >
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setCancelModalLeave(l);
                                    setCancelReasonInput('');
                                  }}
                                  className="px-2 py-0.5 rounded border border-critical-border text-critical-text text-[11px]"
                                >
                                  Cancel
                                </button>
                              </>
                            )}
                            {l.status === 'APPROVED' && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditModalLeave(l);
                                    setEditFrom(String(l.startDate).slice(0, 10));
                                    setEditTo(String(l.endDate).slice(0, 10));
                                    setEditType(l.leaveType);
                                    setEditReason(l.reason || '');
                                    setAmendReason('');
                                  }}
                                  className="px-2 py-0.5 rounded border border-border text-[11px] hover:bg-surface-subtle"
                                >
                                  Edit Leave
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setCancelModalLeave(l);
                                    setCancelReasonInput('');
                                  }}
                                  className="px-2 py-0.5 rounded border border-critical-border text-critical-text text-[11px]"
                                >
                                  Cancel Leave
                                </button>
                              </>
                            )}
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  const res = await doctorSelfApi.getMyLeaveHistory(l.id);
                                  setHistoryModal({ leave: l, logs: res?.data || [] });
                                } catch (err: any) {
                                  setFeedback({ type: 'error', message: err.message });
                                }
                              }}
                              className="px-2 py-0.5 rounded border border-border text-[11px] text-text-muted hover:text-text"
                            >
                              History
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {leaves.length === 0 && (
                    <tr>
                      <td colSpan={8} className="py-6 text-center text-text-muted">No leave requests submitted yet.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === 'reports' && (
        <div className="space-y-6">
          <div className="bg-surface border border-border rounded-xl p-5">
            <h2 className="text-sm font-bold text-text mb-3">My Schedule Report</h2>
            {!doctor ? (
              <div className="rounded-lg border border-border bg-surface-subtle p-6 text-center text-xs text-text-muted">
                No doctor profile is linked to this account. Log in as a registered Doctor (or open a specific doctor&apos;s schedule) to view a schedule report.
              </div>
            ) : (
            <>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs mb-4">
              <div>
                <span className="text-text-muted">Doctor</span>
                <p className="font-semibold text-text">
                  {`Dr. ${doctor.user?.firstName || ''} ${doctor.user?.lastName || ''}`.trim()}
                </p>
              </div>
              <div>
                <span className="text-text-muted">Appointment Duration</span>
                <p className="font-semibold text-text">{slotDuration} mins</p>
              </div>
              <div>
                <span className="text-text-muted">Total Weekly Hours</span>
                <p className="font-semibold text-text">{totalWeeklyHours} hrs</p>
              </div>
              <div>
                <span className="text-text-muted">Working Days</span>
                <p className="font-semibold text-text">{days.filter((d) => d.enabled).length} days/week</p>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 text-xs">
              {days.map((d) => (
                <div key={d.dayOfWeek} className="rounded-lg border border-border p-2.5">
                  <div className="font-semibold text-text">{DAY_NAMES[d.dayOfWeek]}</div>
                  {d.enabled ? (
                    <div className="text-text-muted mt-1 space-y-0.5">
                      {d.morningEnabled && <div>AM: {d.morningStart} – {d.morningEnd}</div>}
                      {d.afternoonEnabled && <div>PM: {d.afternoonStart} – {d.afternoonEnd}</div>}
                    </div>
                  ) : (
                    <div className="text-text-muted mt-1">Holiday</div>
                  )}
                </div>
              ))}
            </div>
            </>
            )}
          </div>

          <div className="bg-surface border border-border rounded-xl p-5">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
              <h2 className="text-sm font-bold text-text">My Leave Report</h2>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {(['all', 'today', 'month', 'custom'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setReportFilter(f)}
                    className={`px-2.5 py-1 rounded-md border ${reportFilter === f ? 'border-brand bg-brand/10 text-brand font-semibold' : 'border-border text-text-muted'}`}
                  >
                    {f === 'all' ? 'All' : f === 'today' ? 'Today' : f === 'month' ? 'This Month' : 'Custom'}
                  </button>
                ))}
                {reportFilter === 'custom' && (
                  <>
                    <DateInput value={customFrom} onChange={(e) => setCustomFrom(e.target.value)} className="w-36 px-2 py-1 text-xs" />
                    <DateInput value={customTo} onChange={(e) => setCustomTo(e.target.value)} className="w-36 px-2 py-1 text-xs" />
                  </>
                )}
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="border-b border-border text-text-muted">
                  <tr>
                    <th className="py-2">Leave Date</th>
                    <th className="py-2">Leave Type</th>
                    <th className="py-2">Reason</th>
                    <th className="py-2">Submitted</th>
                    <th className="py-2">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {filteredLeaves.map((l) => (
                    <tr key={l.id}>
                      <td className="py-2 font-medium text-text">{formatDateIN(l.startDate)}</td>
                      <td className="py-2">{l.leaveType}</td>
                      <td className="py-2 text-text-muted">{l.reason}</td>
                      <td className="py-2 text-text-muted">{formatDateIN(l.createdAt)}</td>
                      <td className="py-2 font-semibold">{l.status}</td>
                    </tr>
                  ))}
                  {filteredLeaves.length === 0 && (
                    <tr>
                      <td colSpan={5} className="py-6 text-center text-text-muted">No leaves matching the selected filter.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
      {editModalLeave && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-border bg-surface p-5 shadow-xl space-y-4">
            <h3 className="text-sm font-bold text-text">
              {editModalLeave.status === 'APPROVED' ? 'Request Leave Amendment' : 'Edit Pending Leave'}
            </h3>
            <div className="grid grid-cols-2 gap-3">
              <DateInput label="From Date *" value={editFrom} onChange={(e) => setEditFrom(e.target.value)} />
              <DateInput label="To Date *" min={editFrom} value={editTo} onChange={(e) => setEditTo(e.target.value)} />
            </div>
            <div>
              <label className="block text-xs font-medium text-text mb-1">Leave Type</label>
              <select
                value={editType}
                onChange={(e) => setEditType(e.target.value)}
                className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-text"
              >
                <option value="FULL_DAY">Full Day Leave</option>
                <option value="HALF_DAY_MORNING">Half Day — Morning</option>
                <option value="HALF_DAY_AFTERNOON">Half Day — Afternoon</option>
              </select>
            </div>
            <Input label="Reason *" value={editReason} onChange={(e) => setEditReason(e.target.value)} />
            {editModalLeave.status === 'APPROVED' && (
              <Input
                label="Amendment Reason *"
                value={amendReason}
                onChange={(e) => setAmendReason(e.target.value)}
                placeholder="Why are you changing this approved leave?"
              />
            )}
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" size="sm" onClick={() => setEditModalLeave(null)}>
                Cancel
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={async () => {
                  try {
                    if (editModalLeave.status === 'APPROVED') {
                      await doctorSelfApi.amendMyLeave(editModalLeave.id, {
                        fromDate: editFrom,
                        toDate: editTo,
                        leaveType: editType,
                        reason: editReason,
                        amendmentReason: amendReason,
                      });
                      setFeedback({ type: 'success', message: 'Amendment request submitted (AMENDMENT_PENDING).' });
                    } else {
                      await doctorSelfApi.editMyLeave(editModalLeave.id, {
                        fromDate: editFrom,
                        toDate: editTo,
                        leaveType: editType,
                        reason: editReason,
                      });
                      setFeedback({ type: 'success', message: 'Pending leave updated.' });
                    }
                    setEditModalLeave(null);
                    await loadAll();
                  } catch (err: any) {
                    setFeedback({ type: 'error', message: err.message });
                  }
                }}
              >
                {editModalLeave.status === 'APPROVED' ? 'Submit Amendment' : 'Save Changes'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {cancelModalLeave && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-border bg-surface p-5 shadow-xl space-y-4">
            <h3 className="text-sm font-bold text-text">
              {cancelModalLeave.status === 'APPROVED' ? 'Request Leave Cancellation' : 'Cancel Pending Leave'}
            </h3>
            <p className="text-xs text-text-muted">
              Leave: {new Date(cancelModalLeave.startDate).toLocaleDateString()} – {new Date(cancelModalLeave.endDate).toLocaleDateString()} ({cancelModalLeave.leaveType})
            </p>
            <Input
              label={cancelModalLeave.status === 'APPROVED' ? 'Cancellation Reason *' : 'Cancellation Reason (optional)'}
              value={cancelReasonInput}
              onChange={(e) => setCancelReasonInput(e.target.value)}
              placeholder="Enter reason for cancellation"
            />
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" size="sm" onClick={() => setCancelModalLeave(null)}>
                Close
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={async () => {
                  try {
                    await doctorSelfApi.cancelMyLeave(cancelModalLeave.id, cancelReasonInput.trim());
                    setFeedback({
                      type: 'success',
                      message:
                        cancelModalLeave.status === 'APPROVED'
                          ? 'Cancellation requested (CANCELLATION_REQUESTED).'
                          : 'Leave request cancelled.',
                    });
                    setCancelModalLeave(null);
                    await loadAll();
                  } catch (err: any) {
                    setFeedback({ type: 'error', message: err.message });
                  }
                }}
              >
                Confirm Cancel
              </Button>
            </div>
          </div>
        </div>
      )}

      {historyModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-lg rounded-xl border border-border bg-surface p-5 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-text">Leave Audit History</h3>
              <button
                type="button"
                onClick={() => setHistoryModal(null)}
                className="text-xs text-text-muted hover:text-text"
              >
                Close
              </button>
            </div>
            <div className="rounded-lg bg-surface-subtle p-3 text-xs space-y-1">
              <div>
                <span className="text-text-muted">Dates:</span>{' '}
                <span className="font-medium text-text">
                  {new Date(historyModal.leave.startDate).toLocaleDateString()} – {new Date(historyModal.leave.endDate).toLocaleDateString()}
                </span>
              </div>
              <div>
                <span className="text-text-muted">Current Status:</span>{' '}
                <span className="font-semibold text-text">{historyModal.leave.status}</span>
              </div>
            </div>
            <div className="max-h-64 overflow-y-auto divide-y divide-border text-xs">
              {historyModal.logs.map((log) => (
                <div key={log.id} className="py-2.5">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-text">{log.action}</span>
                    <span className="text-text-muted">{new Date(log.createdAt).toLocaleString()}</span>
                  </div>
                  {log.after && (
                    <div className="text-text-muted mt-1 break-words">
                      {JSON.stringify(log.after)}
                    </div>
                  )}
                </div>
              ))}
              {historyModal.logs.length === 0 && (
                <div className="py-6 text-center text-text-muted">No audit history recorded yet.</div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
