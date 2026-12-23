'use client';

import React from 'react';
import Link from 'next/link';
import { Badge } from '@enterprise-hms/ui';
import { analyticsApi } from '@/lib/api';
import { formatStatusLabel, formatTimeIN, formatDateIN } from '@/lib/dateFormat';

type DayList = NonNullable<Awaited<ReturnType<typeof analyticsApi.getMyDay>>['data']['lists']>[number];

/** One worklist on a doctor's dashboard, such as today's surgeries or the patients in ICU. */
export default function MyDayList({ list, today }: { list: DayList; today: string }) {
  const todayLabel = formatDateIN(`${today}T00:00:00`);
  const when = (time?: string) => {
    if (!time) return '—';
    const day = formatDateIN(time);
    return day === todayLabel ? formatTimeIN(time) : `${day} · ${formatTimeIN(time)}`;
  };

  return (
    <section className="bg-surface border border-border rounded-xl" aria-labelledby={`my-day-${list.id}`}>
      <div className="flex items-center justify-between px-4 py-3 border-b border-border">
        <div className="flex items-center gap-2">
          <h2 id={`my-day-${list.id}`} className="text-sm font-semibold text-text">
            {list.title}
          </h2>
          <Badge variant="neutral" size="sm">
            {list.total}
            {list.total > list.rows.length ? ` (showing ${list.rows.length})` : ''}
          </Badge>
        </div>
        <Link href={list.href} className="text-xs text-primary hover:underline">
          View all
        </Link>
      </div>
      {list.rows.length === 0 ? (
        <p className="px-4 py-6 text-center text-xs text-text-muted">{list.emptyText}</p>
      ) : (
        <ul className="divide-y divide-border">
          {list.rows.map((row) => (
            <li key={row.id} className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-3 min-w-0">
                <span className="font-mono text-text-muted w-20 shrink-0">{when(row.time)}</span>
                <div className="min-w-0">
                  {row.href ? (
                    <Link href={row.href} className="font-medium text-text hover:underline truncate block">
                      {row.title}
                    </Link>
                  ) : (
                    <span className="font-medium text-text">{row.title}</span>
                  )}
                  <span className="text-text-muted">{row.detail}</span>
                </div>
              </div>
              <Badge variant={row.tone || 'neutral'} size="sm">
                {formatStatusLabel(row.status)}
              </Badge>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
