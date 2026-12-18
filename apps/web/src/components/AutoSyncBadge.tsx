'use client';

import React from 'react';
import { RefreshCw } from 'lucide-react';
import { Button } from '@enterprise-hms/ui';
import { formatTimeIN } from '@/lib/dateFormat';

export interface AutoSyncBadgeProps {
  lastUpdated?: Date | string | null;
  refreshing?: boolean;
  onRefresh?: () => void;
  intervalSeconds?: number;
  label?: string;
}

/**
 * Shared live auto-refresh affordance matching Queue Board ("Auto-sync active"),
 * showing the last-updated IST timestamp and an optional manual Refresh button.
 */
export function AutoSyncBadge({
  lastUpdated,
  refreshing = false,
  onRefresh,
  intervalSeconds,
  label = 'Auto-sync active',
}: AutoSyncBadgeProps) {
  const formattedTime = lastUpdated ? formatTimeIN(lastUpdated) : null;

  return (
    <div className="inline-flex flex-wrap items-center gap-2">
      <span
        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-border bg-surface-subtle text-[11px] font-mono text-text-muted"
        title={intervalSeconds ? `Automatically refreshes every ${intervalSeconds}s` : 'Automatically refreshes'}
      >
        <span className="w-1.5 h-1.5 rounded-full bg-stable animate-pulse" aria-hidden="true" />
        <span>{label}</span>
        {formattedTime && <span>· Updated {formattedTime}</span>}
      </span>
      {onRefresh && (
        <Button variant="outline" size="sm" onClick={onRefresh} disabled={refreshing}>
          <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${refreshing ? 'animate-spin' : ''}`} />
          Refresh
        </Button>
      )}
    </div>
  );
}
