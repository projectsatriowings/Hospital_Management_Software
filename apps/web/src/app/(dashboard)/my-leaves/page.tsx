'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { Calendar, Clock, FileText, Plus, Save } from 'lucide-react';
import { myLeaveApi } from '@/lib/api';
import { Button, Input } from '@enterprise-hms/ui';

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ORDERED_DAYS = [1, 2, 3, 4, 5, 6, 0];

interface ShiftDayConfig {
  dayOfWeek: number;
  enabled: boolean;
  morningEnabled: boolean;
  morningStart: string;
  morningEnd: string;
  eveningEnabled: boolean;
  eveningStart: string;
  eveningEnd: string;
}

const defaultShiftDays = (): ShiftDayConfig[] =>
  ORDERED_DAYS.map((d) => ({
    dayOfWeek: d,
    enabled: d !== 0,
    morningEnabled: true,
    morningStart: '08:00',
    morningEnd: '14:00',
    eveningEnabled: false,
    eveningStart: '14:00',
    eveningEnd: '20:00',
  }));

function minutesBetween(start: string, end: string): number {
  const [sh, sm] = start.split(':').map(Number);
  const [eh, em] = end.split(':').map(Number);
  if (Number.isNaN(sh) || Number.isNaN(eh)) return 0;
  return Math.max(0, eh * 60 + em - (sh * 60 + sm));
}

export default function MyLeavesPage() {
  const [tab, setTab] = useState<'schedule' | 'leave' | 'reports'>('schedule');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const [days, setDays] = useState<ShiftDayConfig[]>(defaultShiftDays);
  const [leaves, setLeaves] = useState<any[]>([]);
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [leaveCategory, setLeaveCategory] = useState<'FULL_DAY' | 'HALF_DAY'>('FULL_DAY');
  const [leaveSession, setLeaveSession] = useState<'MORNING' | 'AFTERNOON'>('MORNING');
  const [reason, setReason] = useState('');
  const [reportFilter, setReportFilter] = useState<'all' | 'today' | 'month' | 'custom'>('all');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const loadAll = async () => {
    setLoading(true);
    try {
      const [schedRes, leaveRes] = await Promise.all([
        myLeaveApi.getMySchedule(),
        myLeaveApi.getMyLeaves(),
      ]);
      if (schedRes?.data?.days?.length > 0) {
        setDays(schedRes.data.days);
      }
      setLastUpdated(schedRes?.data?.updatedAt || null);
      setLeaves(leaveRes?.data || []);
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message || 'Failed to load shift schedule & leaves' });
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
      await myLeaveApi.saveMySchedule({ days });
      setFeedback({ type: 'success', message: 'Shift schedule saved successfully.' });
      setIsEditing(false);
      await loadAll();
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message || 'Failed to save shift schedule' });
    } finally {
      setSaving(false);
    }
  };

  const handleSubmitLeave = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    const effectiveTo = leaveCategory === 'HALF_DAY' ? fromDate : toDate;
    if (!fromDate || !effectiveTo || effectiveTo < fromDate) {
      setFeedback({ type: 'error', message: 'Valid From Date and To Date are required.' });
      return;
    }
    const resolvedType =
      leaveCategory === 'FULL_DAY'
        ? 'FULL_DAY'
        : leaveSession === 'MORNING'
        ? 'HALF_DAY_MORNING'
        : 'HALF_DAY_AFTERNOON';
    setSaving(true);
    try {
      await myLeaveApi.submitMyLeave({
        fromDate,
        toDate: effectiveTo,
        leaveType: resolvedType,
        reason,
      });
      setFeedback({ type: 'success', message: 'Leave request submitted.' });
      setFromDate('');
      setToDate('');
      setReason('');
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
      if (d.eveningEnabled) mins += minutesBetween(d.eveningStart, d.eveningEnd);
    }
    return (mins / 60).toFixed(1);
  }, [days]);

  const filteredLeaves = useMemo(() => {
    const todayStr = new Date().toISOString().slice(0, 10);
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
    return <div className="p-6 text-sm text-text-muted">Loading shift schedule &amp; leaves...</div>;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-text">My Shift Schedule, Leave &amp; Reports</h1>
          <p className="text-xs text-text-muted mt-0.5">
            Configure your daily shift timings, submit leave requests, and view reports.
          </p>
        </div>
        <div className="flex items-center gap-2 bg-surface-subtle p-1 rounded-xl border border-border">
          <button
            type="button"
            onClick={() => setTab('schedule')}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium ${tab === 'schedule' ? 'bg-surface text-text shadow-sm' : 'text-text-muted'}`}
          >
            <Clock className="w-3.5 h-3.5 inline mr-1" /> My Shift Schedule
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
              <span className="text-xs font-medium text-text">Weekly Shift Timings</span>
              {!isEditing && lastUpdated && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium bg-success-bg text-success-text border border-success-border">
                  ✓ Saved • Last updated: {new Date(lastUpdated).toLocaleString()}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              {!isEditing ? (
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
                    <Save className="w-3.5 h-3.5 mr-1.5" /> Save Shift Schedule
                  </Button>
                </>
              )}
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
                        checked={d.eveningEnabled}
                        onChange={(e) => {
                          const next = [...days];
                          next[idx] = { ...d, eveningEnabled: e.target.checked };
                          setDays(next);
                        }}
                      />
                      <span className="text-text-muted w-16">Evening</span>
                      <input
                        type="time"
                        disabled={!isEditing || !d.eveningEnabled}
                        value={d.eveningStart}
                        onChange={(e) => {
                          const next = [...days];
                          next[idx] = { ...d, eveningStart: e.target.value };
                          setDays(next);
                        }}
                        className="rounded border border-border bg-surface px-2 py-1 text-text disabled:opacity-40"
                      />
                      <span>–</span>
                      <input
                        type="time"
                        disabled={!isEditing || !d.eveningEnabled}
                        value={d.eveningEnd}
                        onChange={(e) => {
                          const next = [...days];
                          next[idx] = { ...d, eveningEnd: e.target.value };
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
              <Input
                label="From Date *"
                type="date"
                required
                value={fromDate}
                onChange={(e: any) => {
                  setFromDate(e.target.value);
                  if (leaveCategory === 'HALF_DAY' || !toDate || toDate < e.target.value) {
                    setToDate(e.target.value);
                  }
                }}
              />
              <Input
                label="To Date *"
                type="date"
                required
                disabled={leaveCategory === 'HALF_DAY'}
                min={fromDate || undefined}
                value={leaveCategory === 'HALF_DAY' ? fromDate : toDate}
                onChange={(e: any) => setToDate(e.target.value)}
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
              value={reason}
              onChange={(e: any) => setReason(e.target.value)}
              placeholder="Personal / Medical / Emergency"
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
                    <th className="py-2">Type</th>
                    <th className="py-2">Session</th>
                    <th className="py-2">Reason</th>
                    <th className="py-2">Status</th>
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
                    return (
                      <tr key={l.id}>
                        <td className="py-2 font-medium text-text">{new Date(l.startDate).toLocaleDateString()}</td>
                        <td className="py-2 font-medium text-text">{new Date(l.endDate).toLocaleDateString()}</td>
                        <td className="py-2">{isHalf ? 'Half Day' : 'Full Day'}</td>
                        <td className="py-2">{sessionLabel}</td>
                        <td className="py-2 text-text-muted">{l.reason}</td>
                        <td className="py-2 font-semibold">{l.status}</td>
                      </tr>
                    );
                  })}
                  {leaves.length === 0 && (
                    <tr>
                      <td colSpan={6} className="py-6 text-center text-text-muted">No leave requests submitted yet.</td>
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
            <h2 className="text-sm font-bold text-text mb-3">My Shift Schedule Report</h2>
            <div className="grid grid-cols-2 gap-4 text-xs mb-4">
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
                      {d.eveningEnabled && <div>PM: {d.eveningStart} – {d.eveningEnd}</div>}
                    </div>
                  ) : (
                    <div className="text-text-muted mt-1">Holiday</div>
                  )}
                </div>
              ))}
            </div>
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
                    <input type="date" value={customFrom} onChange={(e) => setCustomFrom(e.target.value)} className="rounded border border-border px-2 py-1" />
                    <input type="date" value={customTo} onChange={(e) => setCustomTo(e.target.value)} className="rounded border border-border px-2 py-1" />
                  </>
                )}
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="border-b border-border text-text-muted">
                  <tr>
                    <th className="py-2">From Date</th>
                    <th className="py-2">To Date</th>
                    <th className="py-2">Leave Type</th>
                    <th className="py-2">Reason</th>
                    <th className="py-2">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {filteredLeaves.map((l) => (
                    <tr key={l.id}>
                      <td className="py-2 font-medium text-text">{new Date(l.startDate).toLocaleDateString()}</td>
                      <td className="py-2 font-medium text-text">{new Date(l.endDate).toLocaleDateString()}</td>
                      <td className="py-2">{l.leaveType}</td>
                      <td className="py-2 text-text-muted">{l.reason}</td>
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
    </div>
  );
}
