'use client';

import React from 'react';

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="en">
      <body style={{ fontFamily: 'system-ui, sans-serif', padding: 32, background: '#f8fafc', color: '#0f172a' }}>
        <div style={{ maxWidth: 480, margin: '64px auto', background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, padding: 24 }}>
          <h2 style={{ margin: '0 0 8px', fontSize: 18 }}>Application Recovery</h2>
          <p style={{ margin: '0 0 16px', fontSize: 13, color: '#475569' }}>
            {error?.message || 'An unexpected error occurred while rendering this page.'}
          </p>
          <button
            type="button"
            onClick={() => reset()}
            style={{ padding: '8px 16px', borderRadius: 8, border: 'none', background: '#0f766e', color: '#fff', cursor: 'pointer', fontWeight: 600 }}
          >
            Reload View
          </button>
        </div>
      </body>
    </html>
  );
}
