'use client';

import React, { useEffect } from 'react';
import Link from 'next/link';
import { Button } from '@enterprise-hms/ui';
import { isChunkLoadError, triggerChunkHardReload } from '@/components/ChunkRecovery';

export default function DashboardErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const isChunkErr = isChunkLoadError(error);

  useEffect(() => {
    console.error('Dashboard runtime error:', error);
    if (isChunkErr) {
      triggerChunkHardReload();
    }
  }, [error, isChunkErr]);

  return (
    <div className="min-h-[60vh] flex items-center justify-center p-6">
      <div className="max-w-md w-full bg-surface border border-border rounded-xl p-6 space-y-4 text-center shadow-sm">
        <h2 className="text-lg font-bold text-text">
          {isChunkErr ? 'New Application Version Available' : 'Something went wrong on this screen'}
        </h2>
        <p className="text-xs text-text-muted break-words">
          {isChunkErr
            ? 'A newer HMS deployment replaced this page script. Reload to load the latest build cleanly.'
            : error?.message || 'An unexpected rendering error occurred.'}
        </p>
        <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
          <Button
            variant="primary"
            size="sm"
            onClick={() => {
              if (isChunkErr) {
                triggerChunkHardReload(undefined, true);
              } else {
                reset();
              }
            }}
          >
            {isChunkErr ? 'Hard Reload Latest Build' : 'Retry Screen'}
          </Button>
          {!isChunkErr && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => triggerChunkHardReload(undefined, true)}
            >
              Reload Page
            </Button>
          )}
          <Link href="/dashboard">
            <Button variant="outline" size="sm">
              Back to Dashboard
            </Button>
          </Link>
        </div>
      </div>
    </div>
  );
}
