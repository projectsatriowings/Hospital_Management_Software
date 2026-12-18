'use client';

import { formatTimeIN, formatDateIN } from '@/lib/dateFormat';
import React, { useState, useEffect, useCallback } from 'react';
import { Volume2, Clock, Users } from 'lucide-react';
import { schedulingApi } from '@/lib/api';
import { useHospitalProfile } from '@/lib/hospitalProfile';

// Waiting-room TV display: open this page on the TV browser (staff login once).
// Auto-refreshes every 10 seconds. Big tokens, readable from a distance.
export default function QueueTvDisplayPage() {
  const [board, setBoard] = useState<any>(() => {
    if (typeof window !== 'undefined') {
      try {
        const selectedBranch = localStorage.getItem('hms_selected_branch_id') || 'all';
        const cached = sessionStorage.getItem(`hms_tv_board_cache_${selectedBranch}`);
        if (cached) return JSON.parse(cached);
      } catch {}
    }
    return null;
  });
  const profileName = useHospitalProfile()?.name;
  const [fallbackHospitalName, setFallbackHospitalName] = useState<string>('Hospital');
  const [branchLabel, setBranchLabel] = useState<string>('');
  useEffect(() => {
    try {
      const raw = localStorage.getItem('hms_user');
      if (raw) {
        const u = JSON.parse(raw);
        if (u?.tenantName) setFallbackHospitalName(u.tenantName);
      }
      const rawBranch = localStorage.getItem('hms_selected_branch');
      if (rawBranch && rawBranch !== 'All Branches') {
        try {
          const parsed = JSON.parse(rawBranch);
          setBranchLabel(parsed?.name || parsed?.displayName || String(rawBranch));
        } catch {
          setBranchLabel(rawBranch);
        }
      }
    } catch {}
  }, []);
  const hospitalName = profileName || fallbackHospitalName;
  const effectiveBranch = board?.branchName || branchLabel;
  const headerTitle = effectiveBranch ? `${hospitalName} · ${effectiveBranch}` : hospitalName;
  const [now, setNow] = useState(new Date());
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadBoard = useCallback(async () => {
    try {
      const selectedBranch =
        typeof window !== 'undefined' ? localStorage.getItem('hms_selected_branch_id') : null;
      const branchParam = selectedBranch && selectedBranch !== 'all' ? selectedBranch : undefined;
      const res: any = await schedulingApi.getDisplayBoard(branchParam);
      const nextBoard = res?.data?.displayBoard || res?.displayBoard;
      if (nextBoard) {
        setBoard(nextBoard);
        setLastUpdated(new Date());
        setLoadError(null);
        try {
          sessionStorage.setItem(`hms_tv_board_cache_${branchParam || 'all'}`, JSON.stringify(nextBoard));
        } catch {}
      }
    } catch (err: any) {
      setLoadError(err?.message || 'Unable to refresh token display');
    }
  }, []);

  useEffect(() => {
    loadBoard();
    const refresh = setInterval(loadBoard, 4000);
    const clock = setInterval(() => setNow(new Date()), 1000);
    const onFocusOrStorage = () => void loadBoard();
    window.addEventListener('focus', onFocusOrStorage);
    window.addEventListener('storage', onFocusOrStorage);
    return () => {
      clearInterval(refresh);
      clearInterval(clock);
      window.removeEventListener('focus', onFocusOrStorage);
      window.removeEventListener('storage', onFocusOrStorage);
    };
  }, [loadBoard]);

  const nowCalling: any[] = board?.nowCalling || [];
  const nextTokens: any[] = board?.nextTokens || [];

  return (
    <div className="fixed inset-0 z-50 bg-background text-text flex flex-col p-6 sm:p-8 overflow-y-auto">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-border pb-5">
        <div>
          <h1 className="text-4xl font-bold tracking-tight">{headerTitle}</h1>
          <div className="flex flex-wrap items-center gap-3 mt-1.5">
            <p className="text-text-muted text-lg">OPD Token Display</p>
            {board && (
              <>
                <span className="px-3 py-0.5 rounded-full text-sm font-semibold bg-stable-bg text-stable-text border border-stable-border">
                  Calling: {board.calledCount ?? nowCalling.length}
                </span>
                <span className="px-3 py-0.5 rounded-full text-sm font-semibold bg-warning-bg text-warning-text border border-warning-border">
                  Waiting: {board.waitingCount ?? nextTokens.length}
                </span>
              </>
            )}
          </div>
        </div>
        <div className="text-right">
          <div className="flex items-center gap-2 text-3xl font-semibold tabular-nums">
            <Clock className="w-7 h-7 text-text-muted" />
            {formatTimeIN(now)}
          </div>
          <p className="text-text-muted text-base">
            {formatDateIN(now)}
          </p>
        </div>
      </div>

      {loadError && (
        <div className="mt-4 px-4 py-2 rounded-xl bg-critical-bg border border-critical-border text-critical-text text-sm font-medium">
          {loadError}
        </div>
      )}

      {/* Now Calling */}
      <div className="flex-1 py-8">
        <div className="flex items-center gap-3 mb-6">
          <Volume2 className="w-8 h-8 text-stable animate-pulse" />
          <h2 className="text-2xl font-bold uppercase tracking-widest text-stable">
            Now Calling
          </h2>
        </div>

        {!board && !loadError ? (
          <div className="h-64 flex items-center justify-center rounded-3xl border-2 border-dashed border-border">
            <p className="text-2xl text-text-muted animate-pulse">Syncing live token display...</p>
          </div>
        ) : nowCalling.length === 0 ? (
          <div className="h-64 flex items-center justify-center rounded-3xl border-2 border-dashed border-border">
            <p className="text-3xl text-text-subtle">Please wait — tokens will appear here</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
            {nowCalling.map((c: any, idx: number) => (
              <div
                key={idx}
                className="rounded-3xl bg-stable-bg border-2 border-stable-border p-8 text-center"
              >
                <div className="text-8xl font-black text-stable tabular-nums leading-none">
                  {c.token}
                </div>
                <div className="mt-4 text-3xl font-semibold truncate">{c.patientName}</div>
                <div className="mt-2 text-xl text-text-muted truncate">
                  {c.doctorName}
                  {c.room ? ` · ${c.room}` : ''}
                </div>
                <div className="mt-3 inline-block px-4 py-1 rounded-full bg-stable text-brand-foreground text-base font-bold">
                  {c.status === 'IN_CONSULTATION' ? 'IN CONSULTATION' : 'PLEASE COME IN'}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Next tokens */}
      <div className="border-t border-border pt-6">
        <div className="flex items-center gap-3 mb-4">
          <Users className="w-6 h-6 text-warning" />
          <h2 className="text-xl font-bold uppercase tracking-widest text-warning">
            Next in Queue
          </h2>
        </div>
        {nextTokens.length === 0 ? (
          <p className="text-xl text-text-subtle">No one waiting right now</p>
        ) : (
          <div className="flex flex-wrap gap-3">
            {nextTokens.map((t: any, idx: number) => (
              <span
                key={idx}
                className={`px-6 py-3 rounded-2xl text-3xl font-bold tabular-nums border-2 ${
                  t.priority && t.priority !== 'REGULAR'
                    ? 'bg-critical-bg border-critical-border text-critical-text'
                    : 'bg-surface border-border text-text'
                }`}
              >
                {t.token}
              </span>
            ))}
          </div>
        )}
        <p className="mt-6 text-text-subtle text-base">
          Please wait for your token number to be called.
          {lastUpdated
            ? ` · Updated ${formatTimeIN(lastUpdated)}`
            : ''}
        </p>
      </div>
    </div>
  );
}
