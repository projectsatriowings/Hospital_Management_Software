'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, Calendar, Clock, RefreshCw } from 'lucide-react';
import { Badge, Button, ErrorState, Skeleton } from '@enterprise-hms/ui';
import { analyticsApi } from '@/lib/api';
import { formatDateIN, formatTimeIN } from '@/lib/dateFormat';
import MyDayList from '@/components/MyDayList';
import QuickActions from '@/components/QuickActions';

type MyDay = Awaited<ReturnType<typeof analyticsApi.getMyDay>>['data'];

const TONE_CLASS: Record<string, string> = {
  warning: 'text-warning-text',
  critical: 'text-critical-text',
  stable: 'text-stable-text',
};

function greeting(): string {
  const h = new Date().getHours();
  if (h < 12) return 'Good morning';
  if (h < 17) return 'Good afternoon';
  return 'Good evening';
}

/**
 * Dashboard for staff logins (doctor, nurse, reception, pharmacy, lab, billing).
 * Shows only the work this person can act on, from live data.
 */
export default function MyDayDashboard({ userName, showAdminTasks }: { userName?: string; showAdminTasks?: boolean }) {
  const [data, setData] = useState<MyDay | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (manual = false) => {
    if (manual) setRefreshing(true);
    try {
      const res = await analyticsApi.getMyDay();
      setData(res.data);
      setError(null);
    } catch (err: any) {
      setError(err?.message || 'Could not load your dashboard');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    load();
    const onRefresh = () => {
      void load(false);
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') void load(false);
    };
    window.addEventListener('hms:refresh-badges', onRefresh);
    document.addEventListener('visibilitychange', onVisible);
    const t = setInterval(() => document.visibilityState === 'visible' && load(), 30000);
    return () => {
      window.removeEventListener('hms:refresh-badges', onRefresh);
      document.removeEventListener('visibilitychange', onVisible);
      clearInterval(t);
    };
  }, [load]);

  if (loading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-8 w-64" />
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-36" />
          ))}
        </div>
      </div>
    );
  }

  if (error || !data) {
    return <ErrorState title="Dashboard unavailable" message={error || 'No data'} onRetry={() => load(true)} />;
  }

  const roleLabel = data.roles.filter(Boolean).join(', ');
  // The list for this doctor's main work (the first card) goes above the cards
  const lists = data.lists ?? [];
  const mainLists = lists.filter((list) => list.id === data.sections[0]?.id);
  const otherLists = lists.filter((list) => !mainLists.includes(list));

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-text tracking-tight">
            {greeting()}
            {userName ? `, ${userName}` : ''}
          </h1>
          <p className="text-xs text-text-muted mt-0.5 flex flex-wrap items-center gap-2">
            {roleLabel && <Badge variant="info" size="sm">{roleLabel}</Badge>}
            <span>Your work for {formatDateIN(`${data.date}T00:00:00`)}</span>
            <span className="inline-flex items-center gap-1 font-mono text-[11px]">
              <Clock className="w-3 h-3" /> Updated {formatTimeIN(data.lastUpdated)}
            </span>
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => load(true)} disabled={refreshing}>
          <RefreshCw className={`w-3.5 h-3.5 mr-1 ${refreshing ? 'animate-spin' : ''}`} />
          Refresh
        </Button>
      </div>

      <QuickActions showGreeting={false} showAdminTasks={showAdminTasks} />

      {mainLists.map((list) => (
        <MyDayList key={list.id} list={list} today={data.date} />
      ))}

      {data.sections.length === 0 ? (
        <div className="p-6 text-center text-sm text-text-muted border border-dashed border-border rounded-lg">
          Nothing is assigned to your login yet. Ask your hospital administrator to check your role and the
          modules enabled for your hospital.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {data.sections.map((section) => (
            <Link
              key={section.id}
              href={section.href}
              className="group p-4 bg-surface border border-border rounded-xl hover:border-primary/50 hover:shadow-sm transition"
            >
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-sm font-semibold text-text">{section.title}</h2>
                <ArrowRight className="w-4 h-4 text-text-muted group-hover:text-primary transition" />
              </div>
              <dl className="grid grid-cols-2 gap-3">
                {section.items.map((item) => (
                  <div key={item.label}>
                    <dt className="text-[11px] text-text-muted">{item.label}</dt>
                    <dd className={`text-lg font-bold ${item.tone ? TONE_CLASS[item.tone] || 'text-text' : 'text-text'}`}>
                      {item.value.toLocaleString()}
                    </dd>
                  </div>
                ))}
              </dl>
            </Link>
          ))}
        </div>
      )}

      {otherLists.map((list) => (
        <MyDayList key={list.id} list={list} today={data.date} />
      ))}

      {data.sections.some((s) => s.id === 'appointments') && (
        <div className="bg-surface border border-border rounded-xl">
          <div className="flex items-center justify-between px-4 py-3 border-b border-border">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-text flex items-center gap-1.5">
                <Calendar className="w-4 h-4 text-info" />
                {data.isDoctor ? 'My next patients' : 'Upcoming appointments (today–7d)'}
              </h2>
              <Badge variant="neutral" size="sm">
                {(data as any).upcomingTotalCount ?? data.upcomingAppointments.length}
                {(data as any).upcomingTotalCount > data.upcomingAppointments.length
                  ? ` (showing ${data.upcomingAppointments.length})`
                  : ''}
              </Badge>
            </div>
            <Link href="/appointments" className="text-xs text-primary hover:underline">
              View all
            </Link>
          </div>
          {data.upcomingAppointments.length === 0 ? (
            <p className="px-4 py-6 text-center text-xs text-text-muted">No more appointments today.</p>
          ) : (
            <ul className="divide-y divide-border">
              {data.upcomingAppointments.map((a) => (
                <li key={a.id} className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="font-mono text-text-muted w-32 shrink-0">
                      {formatDateIN(a.startTime)} · {formatTimeIN(a.startTime)}
                    </span>
                    <div className="min-w-0">
                      {a.patientId ? (
                        <Link href={`/patients/${a.patientId}`} className="font-medium text-text hover:underline truncate block">
                          {a.patientName || 'Patient'}
                        </Link>
                      ) : (
                        <span className="font-medium text-text">{a.patientName || 'Patient'}</span>
                      )}
                      <span className="text-text-muted">
                        {a.mrn}
                        {!data.isDoctor && a.doctorName ? ` · ${a.doctorName}` : ''}
                      </span>
                    </div>
                  </div>
                  <Badge
                    variant={
                      a.status === 'ARRIVED' ||
                      a.status === 'REQUESTED' ||
                      a.status === 'PENDING' ||
                      a.status === 'RESCHEDULE_REQUESTED'
                        ? 'warning'
                        : 'info'
                    }
                    size="sm"
                  >
                    {a.status === 'ARRIVED'
                      ? 'Arrived'
                      : a.status === 'REQUESTED' || a.status === 'PENDING'
                      ? 'Requested'
                      : a.status === 'RESCHEDULE_REQUESTED'
                      ? 'Reschedule requested'
                      : a.status.charAt(0) + a.status.slice(1).toLowerCase()}
                  </Badge>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
