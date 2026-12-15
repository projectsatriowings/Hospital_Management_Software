'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Activity, RefreshCw } from 'lucide-react';
import { Badge, Button, ErrorState, Skeleton } from '@enterprise-hms/ui';
import { settingsApi } from '@/lib/api';

export default function HospitalIntegrationsPage() {
  const [items, setItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadIntegrations = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await settingsApi.getIntegrations();
      setItems(Array.isArray(res?.data) ? res.data : []);
    } catch (err: any) {
      setError(err?.message || 'Failed to load integration status.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadIntegrations();
  }, [loadIntegrations]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-text flex items-center gap-2">
            <Activity className="w-6 h-6 text-brand" />
            External Integrations &amp; Gateways
          </h1>
          <p className="text-sm text-text-muted mt-1">
            Live readiness of PACS, Razorpay payments, Email/SMS gateways, ABDM, FHIR R4, and object storage.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link href="/settings/hospital">
            <Button variant="outline">Hospital Settings</Button>
          </Link>
          <Button variant="secondary" onClick={loadIntegrations} disabled={loading}>
            <RefreshCw className={`w-4 h-4 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
        </div>
      </div>

      {error ? (
        <ErrorState title="Integrations Unavailable" message={error} onRetry={loadIntegrations} />
      ) : loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <Skeleton height={110} className="w-full" />
          <Skeleton height={110} className="w-full" />
          <Skeleton height={110} className="w-full" />
          <Skeleton height={110} className="w-full" />
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {items.map((item) => {
            const variant =
              item.status === 'ACTIVE' || item.status === 'CONFIGURED'
                ? 'stable'
                : item.status === 'LOCAL_FALLBACK'
                ? 'info'
                : 'warning';
            return (
              <div
                key={item.id}
                className="bg-surface border border-border rounded-xl p-5 shadow-sm space-y-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-[11px] font-semibold text-text-muted uppercase tracking-wider">
                      {item.category}
                    </p>
                    <h2 className="text-sm font-bold text-text">{item.name}</h2>
                  </div>
                  <Badge variant={variant}>
                    {item.status === 'NOT_CONFIGURED'
                      ? 'Not Configured'
                      : item.status === 'LOCAL_FALLBACK'
                        ? 'Local Disk'
                        : item.status === 'CONFIGURED'
                          ? 'Configured'
                          : item.status === 'ACTIVE'
                            ? 'Active'
                            : 'Deferred'}
                  </Badge>
                </div>
                {item.endpoint && (
                  <p className="text-xs font-mono text-info-text">{item.endpoint}</p>
                )}
                <p className="text-xs text-text-muted leading-relaxed">{item.notes}</p>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
