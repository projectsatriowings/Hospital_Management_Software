'use client';

import React, { useEffect } from 'react';
import { isChunkLoadError, triggerChunkHardReload } from '@/components/ChunkRecovery';

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const isChunkErr = isChunkLoadError(error);

  useEffect(() => {
    if (isChunkErr) {
      triggerChunkHardReload();
    }
  }, [isChunkErr]);

  return (
    <html lang="en">
      <body style={{ fontFamily: 'system-ui, sans-serif', padding: 32, background: 'var(--bg-canvas, Canvas)', color: 'var(--text-primary, CanvasText)' }}>
        <div style={{ maxWidth: 480, margin: '64px auto', background: 'var(--bg-surface, Canvas)', border: '1px solid var(--border-default, GrayText)', borderRadius: 12, padding: 24 }}>
          <h2 style={{ margin: '0 0 8px', fontSize: 18 }}>
            {isChunkErr ? 'Application Updated' : 'Application Recovery'}
          </h2>
          <p style={{ margin: '0 0 16px', fontSize: 13, opacity: 0.78 }}>
            {isChunkErr
              ? 'A newer version of Enterprise HMS was deployed. Reloading to load the latest scripts.'
              : error?.message || 'An unexpected error occurred while rendering this page.'}
          </p>
          <div style={{ display: 'flex', gap: 12 }}>
            <button
              type="button"
              onClick={() => (isChunkErr ? triggerChunkHardReload(undefined, true) : reset())}
              style={{ padding: '8px 16px', borderRadius: 8, border: 'none', background: 'var(--color-brand, Highlight)', color: 'var(--color-brand-foreground, HighlightText)', cursor: 'pointer', fontWeight: 600 }}
            >
              {isChunkErr ? 'Hard Reload' : 'Reload View'}
            </button>
            {!isChunkErr && (
              <button
                type="button"
                onClick={() => triggerChunkHardReload(undefined, true)}
                style={{ padding: '8px 16px', borderRadius: 8, border: '1px solid var(--border-default, GrayText)', background: 'transparent', color: 'inherit', cursor: 'pointer', fontWeight: 600 }}
              >
                Hard Reload
              </button>
            )}
          </div>
        </div>
      </body>
    </html>
  );
}
