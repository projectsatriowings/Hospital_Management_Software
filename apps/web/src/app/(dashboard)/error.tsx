'use client';

import React, { useEffect } from 'react';
import Link from 'next/link';
import { Button } from '@enterprise-hms/ui';

export default function DashboardErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error('Dashboard runtime error:', error);
  }, [error]);

  return (
    <div className="min-h-[60vh] flex items-center justify-center p-6">
      <div className="max-w-md w-full bg-surface border border-border rounded-xl p-6 space-y-4 text-center shadow-sm">
        <h2 className="text-lg font-bold text-text">Something went wrong on this screen</h2>
        <p className="text-xs text-text-muted break-words">
          {error?.message || 'An unexpected rendering error occurred.'}
        </p>
        <div className="flex items-center justify-center gap-3 pt-2">
          <Button variant="primary" size="sm" onClick={() => reset()}>
            Retry Screen
          </Button>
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
