'use client';

import { formatDateTimeIN, formatDateIN } from '@/lib/dateFormat';
import React, { useEffect, useState } from 'react';
import {
  ShieldCheck,
  AlertTriangle,
  Server,
  FileCheck2,
  Plus,
  BellRing,
  CheckCircle2,
  RefreshCw,
  ChevronDown,
} from 'lucide-react';
import { Button, Badge, Input, ErrorState } from '@enterprise-hms/ui';
import { platformAdminApi } from '@/lib/api';

type TabKey = 'overview' | 'incidents' | 'subprocessors' | 'dpa';

interface PrivacyOverview {
  consentCount: number;
  withdrawnCount: number;
  openRequestsCount: number;
  openIncidentsCount: number;
  overdueIncidentsCount?: number;
  activeDpaCount: number;
  totalCustomersCount?: number;
  pendingDpaCount?: number;
  subprocessorsCount: number;
  webhookStatus?: {
    configured: boolean;
    providerName: string;
    endpointMasked?: string | null;
    signatureEnabled: boolean;
    lastDeliveryAt?: string | null;
    lastDeliveryStatus?: string | null;
    lastError?: string | null;
    recentDeliveries?: any[];
  };
  deliveryChannels?: {
    webhookConfigured: boolean;
    emailConfigured: boolean;
    smsConfigured: boolean;
  };
}

interface IncidentNotification {
  id: string;
  recipientCategory: string;
  recipientTarget: string;
  deliveryChannel: string;
  deliveryProvider: string;
  deliveryStatus: string;
  attemptCount: number;
  deliveredAt?: string | null;
  failureReason?: string | null;
}

interface SecurityIncident {
  id: string;
  tenantId?: string | null;
  incidentNumber: string;
  title: string;
  description: string;
  severity: string;
  status: string;
  affectedIndividualsCount: number;
  detectedAt: string;
  notificationSlaHours: number;
  dpbNotificationDueAt: string;
  hospitalNotifiedAt?: string | null;
  dpbNotifiedAt?: string | null;
  principalsNotifiedAt?: string | null;
  notifications?: IncidentNotification[];
}

interface Subprocessor {
  id: string;
  name: string;
  category: string;
  purpose: string;
  dataShared: string;
  processingLocation: string;
  agreementReference?: string | null;
  approvalStatus: string;
  securityAssessmentStatus: string;
  dpaStatus: string;
}

interface CustomerDpaRow {
  tenantId: string;
  organizationName: string;
  tenantCode: string;
  dpa: {
    id: string;
    dpaVersion: string;
    status: string;
    agreementReference?: string | null;
    evidenceReference?: string | null;
    signedByHospitalName?: string | null;
    signedByAtriowingsName?: string | null;
    signedAt?: string | null;
  } | null;
}

export default function PlatformPrivacyPage() {
  const [activeTab, setActiveTab] = useState<TabKey>('overview');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [overview, setOverview] = useState<PrivacyOverview | null>(null);
  const [incidents, setIncidents] = useState<SecurityIncident[]>([]);
  const [subprocessors, setSubprocessors] = useState<Subprocessor[]>([]);
  const [dpas, setDpas] = useState<CustomerDpaRow[]>([]);

  const [incForm, setIncForm] = useState({
    title: '',
    description: '',
    severity: 'HIGH',
    affectedIndividualsCount: 0,
    notificationSlaHours: 72,
  });
  const [creatingInc, setCreatingInc] = useState(false);

  const [spForm, setSpForm] = useState({
    name: '',
    category: 'CLOUD_HOSTING',
    purpose: '',
    dataShared: '',
    processingLocation: 'India (Mumbai)',
    agreementReference: '',
    approvalStatus: 'APPROVED',
    securityAssessmentStatus: 'REVIEWED',
    dpaStatus: 'ACTIVE',
    retentionPractice: 'Deleted on tenant termination or within 30 days',
    transferSafeguards: 'TLS 1.3 in transit, AES-256 at rest, contractual DPA',
  });
  const [savingSp, setSavingSp] = useState(false);

  const [dpaEvidence, setDpaEvidence] = useState<Record<string, { ref: string; evidence: string }>>({});
  const [incidentFilter, setIncidentFilter] = useState<'OPEN' | 'CLOSED' | 'ALL'>('OPEN');
  const [selectedIncidentIds, setSelectedIncidentIds] = useState<string[]>([]);
  const [dpaSearch, setDpaSearch] = useState('');
  const [dpaFilter, setDpaFilter] = useState<'ALL' | 'PENDING' | 'ACTIVE'>('ALL');
  const [dpaPage, setDpaPage] = useState(1);
  const DPA_PAGE_SIZE = 25;

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 5000);
  };

  const [testingPing, setTestingPing] = useState(false);
  const [showWebhookConfig, setShowWebhookConfig] = useState(false);
  const [webhookUrlInput, setWebhookUrlInput] = useState('');
  const [webhookSecretInput, setWebhookSecretInput] = useState('');
  const [savingWebhookConfig, setSavingWebhookConfig] = useState(false);

  const handleSaveWebhookConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingWebhookConfig(true);
    setError(null);
    try {
      await platformAdminApi.saveWebhookConfig({
        webhookUrl: webhookUrlInput.trim(),
        secret: webhookSecretInput ? webhookSecretInput.trim() : undefined,
      });
      setShowWebhookConfig(false);
      setWebhookSecretInput('');
      showToast('DPDP webhook settings saved.');
      await loadAll();
    } catch (err: any) {
      setError(err?.message || 'Failed to save DPDP webhook settings');
    } finally {
      setSavingWebhookConfig(false);
    }
  };

  const handleTestWebhookPing = async () => {
    setTestingPing(true);
    try {
      const res = await platformAdminApi.testWebhookPing();
      const entry = res?.data;
      if (entry?.status === 'SENT') {
        showToast(`Webhook test ping delivered (HTTP ${entry.httpStatus || 200}, ${entry.signed ? 'HMAC signed' : 'unsigned'})`);
      } else {
        setError(entry?.error || 'Webhook test ping failed');
      }
      await loadAll();
    } catch (err: any) {
      setError(err?.message || 'Webhook test ping failed');
    } finally {
      setTestingPing(false);
    }
  };

  const loadAll = async () => {
    setLoading(true);
    setError(null);
    try {
      const secondaryPromise = Promise.allSettled([
        platformAdminApi.getIncidents(),
        platformAdminApi.getSubprocessors(),
        platformAdminApi.getDpas(),
      ]);

      const errors: string[] = [];
      try {
        const ovRes = await platformAdminApi.getPrivacyOverview();
        setOverview(ovRes?.data || null);
      } catch (err: any) {
        errors.push(err?.message || 'Overview failed');
      }
      setLoading(false);

      const [incRes, spRes, dpaRes] = await secondaryPromise;
      if (incRes.status === 'fulfilled') setIncidents(Array.isArray(incRes.value?.data) ? incRes.value.data : []);
      else errors.push(incRes.reason?.message || 'Incidents failed');

      if (spRes.status === 'fulfilled') setSubprocessors(Array.isArray(spRes.value?.data) ? spRes.value.data : []);
      else errors.push(spRes.reason?.message || 'Subprocessors failed');

      if (dpaRes.status === 'fulfilled') setDpas(Array.isArray(dpaRes.value?.data) ? dpaRes.value.data : []);
      else errors.push(dpaRes.reason?.message || 'DPAs failed');

      if (errors.length > 0) {
        setError(errors.join(' | '));
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load platform DPDP governance data');
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const handleCreateIncident = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingInc(true);
    setError(null);
    try {
      await platformAdminApi.createIncident(incForm);
      setIncForm({
        title: '',
        description: '',
        severity: 'HIGH',
        affectedIndividualsCount: 0,
        notificationSlaHours: 72,
      });
      showToast('Security incident logged with configured notification SLA.');
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create security incident');
    } finally {
      setCreatingInc(false);
    }
  };

  const handleDispatchNotification = async (
    incidentId: string,
    recipientCategory: 'HOSPITAL' | 'DPB' | 'DATA_PRINCIPALS'
  ) => {
    setError(null);
    try {
      const res = await platformAdminApi.dispatchIncidentNotification(incidentId, {
        recipientCategory,
        recipientTarget: `${recipientCategory.toLowerCase()}@notification-target`,
        deliveryChannel: 'WEBHOOK',
      });
      const status = res?.data?.deliveryStatus;
      showToast(
        status === 'SENT'
          ? `Notification delivered (${recipientCategory}).`
          : `Notification recorded as ${status || 'PENDING'} (configure delivery provider in env for live dispatch).`
      );
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to dispatch notification');
    }
  };

  const handleRetryNotification = async (notifId: string) => {
    setError(null);
    try {
      const res = await platformAdminApi.retryIncidentNotification(notifId);
      showToast(`Retry completed with status: ${res?.data?.deliveryStatus || 'UNKNOWN'}.`);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to retry notification');
    }
  };

  const handleUpdateIncidentStatus = async (incidentId: string, status: 'CONTAINED' | 'REMEDIATED' | 'CLOSED') => {
    setError(null);
    try {
      await platformAdminApi.updateIncident(incidentId, { status });
      showToast(`Incident updated to ${status}.`);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update incident status');
    }
  };

  const handleBulkResolveIncidents = async (status: 'REMEDIATED' | 'CLOSED') => {
    if (selectedIncidentIds.length === 0) return;
    setError(null);
    try {
      await platformAdminApi.bulkUpdateIncidents({
        ids: selectedIncidentIds,
        status,
        remediationNotes: `Batch marked ${status} by Platform Admin`,
      });
      setSelectedIncidentIds([]);
      showToast(`Updated ${selectedIncidentIds.length} incident(s) to ${status}.`);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Bulk incident update failed');
    }
  };

  const handleAddSubprocessor = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSp(true);
    setError(null);
    try {
      await platformAdminApi.upsertSubprocessor(spForm);
      setSpForm({
        name: '',
        category: 'CLOUD_HOSTING',
        purpose: '',
        dataShared: '',
        processingLocation: 'India (Mumbai)',
        agreementReference: '',
        approvalStatus: 'APPROVED',
        securityAssessmentStatus: 'REVIEWED',
        dpaStatus: 'ACTIVE',
        retentionPractice: 'Deleted on tenant termination or within 30 days',
        transferSafeguards: 'TLS 1.3 in transit, AES-256 at rest, contractual DPA',
      });
      showToast('Subprocessor register updated.');
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save subprocessor');
    } finally {
      setSavingSp(false);
    }
  };

  const handleActivateDpa = async (tenantId: string, orgName: string) => {
    setError(null);
    const ev = dpaEvidence[tenantId] || { ref: '', evidence: '' };
    try {
      await platformAdminApi.updateDpa(tenantId, {
        dpaVersion: '1.0',
        status: 'ACTIVE',
        agreementReference: ev.ref,
        evidenceReference: ev.evidence,
        signedByHospitalName: `${orgName} Authorized Signatory`,
        signedByAtriowingsName: 'Atriowings Privacy Officer',
        permittedPurposes:
          'Hospital HMS hosting, clinical workflow processing, backups, and security monitoring strictly on Hospital Data Fiduciary instructions.',
        subprocessorsApproved: true,
      });
      showToast(`DPA activated with execution evidence for ${orgName}.`);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to activate DPA');
    }
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-8 w-72 bg-surface-subtle rounded animate-pulse" />
        <div className="h-48 bg-surface-subtle rounded animate-pulse" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-text flex items-center gap-2">
            <ShieldCheck className="w-6 h-6 text-brand shrink-0" />
            Atriowings DPDP Privacy &amp; Breach Governance
          </h1>
          <p className="text-sm text-text-muted mt-1">
            Data Processor oversight (aggregate counts only, zero patient PHI), verified breach notification delivery,
            subprocessors &amp; evidence-backed DPAs.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={loadAll} className="h-8 whitespace-nowrap self-start sm:self-auto">
          <RefreshCw className="w-3.5 h-3.5 shrink-0" />
          Refresh
        </Button>
      </div>

      {toast && (
        <div className="p-3 rounded-lg border border-stable bg-surface text-sm text-stable flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{toast}</span>
        </div>
      )}

      {error && <ErrorState title="Platform privacy error" message={error} onRetry={loadAll} />}

      <div className="flex flex-wrap gap-2 border-b border-border pb-2">
        {[
          { key: 'overview', label: 'Governance Overview', icon: ShieldCheck },
          { key: 'incidents', label: `Breach & Delivery (${incidents.length})`, icon: AlertTriangle },
          { key: 'subprocessors', label: `Subprocessors (${subprocessors.length})`, icon: Server },
          { key: 'dpa', label: `Customer DPAs (${dpas.length})`, icon: FileCheck2 },
        ].map(({ key, label, icon: Icon }) => (
          <Button
            key={key}
            variant={activeTab === key ? 'primary' : 'ghost'}
            size="sm"
            onClick={() => setActiveTab(key as TabKey)}
          >
            <Icon className="w-4 h-4 mr-1.5" />
            {label}
          </Button>
        ))}
      </div>

      {activeTab === 'overview' && overview && (
        <div className="space-y-4">
          {overview.deliveryChannels && !overview.deliveryChannels.webhookConfigured && (
            <div className="p-4 rounded-xl border border-warning-border bg-warning-bg text-warning-text text-xs flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="font-semibold">DPB Breach Webhook Not Configured</p>
                <p className="mt-0.5">
                  Set <code className="font-mono">DPDP_INCIDENT_WEBHOOK_URL</code> (and optionally{' '}
                  <code className="font-mono">EMAIL_WEBHOOK_URL</code> / <code className="font-mono">SMS_WEBHOOK_URL</code>) in the API server environment for automated DPB &amp; fiduciary notice delivery.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <Badge variant={overview.deliveryChannels.webhookConfigured ? 'stable' : 'warning'}>
                  DPB Webhook: {overview.deliveryChannels.webhookConfigured ? 'Configured' : 'Missing'}
                </Badge>
                <Badge variant={overview.deliveryChannels.emailConfigured ? 'stable' : 'neutral'}>
                  Email: {overview.deliveryChannels.emailConfigured ? 'Ready' : 'Not set'}
                </Badge>
                <Badge variant={overview.deliveryChannels.smsConfigured ? 'stable' : 'neutral'}>
                  SMS: {overview.deliveryChannels.smsConfigured ? 'Ready' : 'Not set'}
                </Badge>
              </div>
            </div>
          )}
          <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
            {[
              { label: 'Granted Patient Consents', value: overview.consentCount },
              { label: 'Withdrawn Consents', value: overview.withdrawnCount },
              { label: 'Open Data Principal Requests', value: overview.openRequestsCount },
              {
                label: 'Open Security Incidents',
                value: overview.openIncidentsCount,
                sub: overview.overdueIncidentsCount ? `${overview.overdueIncidentsCount} past SLA due date` : undefined,
              },
              {
                label: 'Active Customer DPAs',
                value: `${overview.activeDpaCount}/${overview.totalCustomersCount ?? overview.activeDpaCount + (overview.pendingDpaCount || 0)}`,
                sub: overview.pendingDpaCount ? `${overview.pendingDpaCount} pending execution` : '100% coverage',
              },
              { label: 'Active Subprocessors', value: overview.subprocessorsCount },
            ].map((stat) => (
              <div key={stat.label} className="rounded-xl border border-border bg-surface p-5 shadow-sm">
                <p className="text-xs text-text-muted">{stat.label}</p>
                <p className="text-2xl font-bold text-text mt-1">{stat.value}</p>
                {stat.sub && <p className="text-xs text-warning-text mt-1">{stat.sub}</p>}
              </div>
            ))}
          </div>

          {overview.webhookStatus && (
            <div className="rounded-xl border border-border bg-surface p-5 shadow-sm space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-text">DPDP Webhook Delivery &amp; Signature Status</h3>
                  <p className="text-xs text-text-muted">
                    {overview.webhookStatus.endpointMasked
                      ? `Endpoint: ${overview.webhookStatus.endpointMasked}`
                      : 'No DPDP_INCIDENT_WEBHOOK_URL / DPDP_WEBHOOK_URL configured'}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={overview.webhookStatus.configured ? 'stable' : 'warning'} size="sm">
                    {overview.webhookStatus.configured ? 'Configured' : 'Not Configured'}
                  </Badge>
                  <Badge variant={overview.webhookStatus.signatureEnabled ? 'stable' : 'neutral'} size="sm">
                    {overview.webhookStatus.signatureEnabled ? 'HMAC-SHA256 Signed' : 'Unsigned'}
                  </Badge>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setShowWebhookConfig((v) => !v)}
                  >
                    {showWebhookConfig ? 'Cancel' : 'Configure Webhook'}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    isLoading={testingPing}
                    onClick={handleTestWebhookPing}
                  >
                    Send Test Ping
                  </Button>
                </div>
              </div>

              {showWebhookConfig && (
                <form
                  onSubmit={handleSaveWebhookConfig}
                  className="p-3 rounded-lg border border-border bg-surface-subtle grid grid-cols-1 md:grid-cols-3 gap-3 items-end text-xs"
                >
                  <div>
                    <label className="block font-medium text-text mb-1">DPDP Webhook URL</label>
                    <input
                      type="url"
                      value={webhookUrlInput}
                      onChange={(e) => setWebhookUrlInput(e.target.value)}
                      placeholder="https://dpb-relay.hospital.org/dpdp-webhook"
                      className="w-full px-2.5 py-1.5 rounded border border-border bg-surface text-text"
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-text mb-1">HMAC Signing Secret (optional)</label>
                    <input
                      type="password"
                      value={webhookSecretInput}
                      onChange={(e) => setWebhookSecretInput(e.target.value)}
                      placeholder="Leave blank to keep existing"
                      className="w-full px-2.5 py-1.5 rounded border border-border bg-surface text-text"
                    />
                  </div>
                  <div className="flex gap-2">
                    <Button type="submit" size="sm" isLoading={savingWebhookConfig}>
                      Save Webhook Config
                    </Button>
                  </div>
                </form>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs bg-surface-subtle p-3 rounded-lg border border-border">
                <div>
                  <span className="text-text-muted">Last Delivery Status:</span>{' '}
                  <span className="font-semibold text-text">{overview.webhookStatus.lastDeliveryStatus || 'None yet'}</span>
                </div>
                <div>
                  <span className="text-text-muted">Last Delivery Time:</span>{' '}
                  <span className="font-semibold text-text">
                    {overview.webhookStatus.lastDeliveryAt
                      ? formatDateTimeIN(overview.webhookStatus.lastDeliveryAt)
                      : '—'}
                  </span>
                </div>
                <div>
                  <span className="text-text-muted">Last Error:</span>{' '}
                  <span className="font-semibold text-text">{overview.webhookStatus.lastError || 'None'}</span>
                </div>
              </div>

              {Array.isArray(overview.webhookStatus.recentDeliveries) && overview.webhookStatus.recentDeliveries.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold text-text-muted uppercase tracking-wider">Recent Delivery Log</div>
                  <div className="divide-y divide-border border border-border rounded-lg max-h-44 overflow-y-auto text-xs">
                    {overview.webhookStatus.recentDeliveries.map((d: any) => (
                      <div key={d.id} className="px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Badge variant={d.status === 'SENT' ? 'stable' : 'warning'} size="sm">{d.status}</Badge>
                          <span className="font-mono text-text">{d.event}</span>
                          {d.httpStatus && <span className="text-text-muted">HTTP {d.httpStatus}</span>}
                          <span className="text-text-muted">({d.attempts} attempt{d.attempts === 1 ? '' : 's'})</span>
                          {(d.responseSnippet || d.error) && (
                            <span className="text-text-muted truncate max-w-xs" title={d.responseSnippet || d.error}>
                              — {d.responseSnippet || d.error}
                            </span>
                          )}
                        </div>
                        <span className="text-text-muted">{formatDateTimeIN(d.deliveredAt)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {activeTab === 'incidents' && (
        <div className="space-y-6">
          <div className="rounded-xl border border-border bg-surface p-5 shadow-sm space-y-4">
            <h2 className="text-lg font-semibold text-text">Report Personal Data Breach</h2>
            <form onSubmit={handleCreateIncident} className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div className="md:col-span-2">
                <label className="block text-xs font-medium text-text-muted mb-1">Incident Title</label>
                <Input
                  value={incForm.title}
                  onChange={(e) => setIncForm({ ...incForm, title: e.target.value })}
                  required
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-text-muted mb-1">Severity</label>
                <div className="relative flex items-center">
                  <select
                    className="w-full h-[38px] rounded-md border border-border bg-surface pl-3 pr-8 text-sm text-text cursor-pointer focus:outline-none focus:ring-2 focus:ring-ring focus:border-brand"
                    value={incForm.severity}
                    onChange={(e) => setIncForm({ ...incForm, severity: e.target.value })}
                  >
                    <option value="LOW">LOW</option>
                    <option value="MEDIUM">MEDIUM</option>
                    <option value="HIGH">HIGH</option>
                    <option value="CRITICAL">CRITICAL</option>
                  </select>
                  <ChevronDown className="w-4 h-4 text-text-muted pointer-events-none absolute right-2.5" aria-hidden="true" />
                </div>
              </div>
              <div className="md:col-span-2">
                <label className="block text-xs font-medium text-text-muted mb-1">Nature &amp; Impact</label>
                <Input
                  value={incForm.description}
                  onChange={(e) => setIncForm({ ...incForm, description: e.target.value })}
                  required
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-text-muted mb-1">SLA Window (Hours)</label>
                <Input
                  type="number"
                  min={1}
                  max={720}
                  value={incForm.notificationSlaHours}
                  onChange={(e) =>
                    setIncForm({ ...incForm, notificationSlaHours: Number(e.target.value) || 72 })
                  }
                />
              </div>
              <div className="md:col-span-3">
                <Button type="submit" disabled={creatingInc}>
                  <Plus className="w-4 h-4 mr-1.5" />
                  {creatingInc ? 'Logging...' : 'Log Incident'}
                </Button>
              </div>
            </form>
          </div>

          <div className="rounded-xl border border-border bg-surface p-5 shadow-sm space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-lg font-semibold text-text">Incident Register &amp; Verified Delivery Log</h2>
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative inline-flex items-center">
                  <select
                    className="h-8 rounded-md border border-border bg-surface pl-3 pr-8 text-xs font-medium text-text cursor-pointer focus:outline-none focus:ring-2 focus:ring-ring focus:border-brand"
                    value={incidentFilter}
                    onChange={(e) => {
                      setIncidentFilter(e.target.value as any);
                      setSelectedIncidentIds([]);
                    }}
                  >
                    <option value="OPEN">Open Incidents</option>
                    <option value="CLOSED">Remediated / Closed</option>
                    <option value="ALL">All Incidents</option>
                  </select>
                  <ChevronDown className="w-3.5 h-3.5 text-text-muted pointer-events-none absolute right-2.5" aria-hidden="true" />
                </div>
                {selectedIncidentIds.length > 0 && (
                  <Button size="sm" variant="primary" onClick={() => handleBulkResolveIncidents('CLOSED')}>
                    Close Selected ({selectedIncidentIds.length})
                  </Button>
                )}
              </div>
            </div>
            {(() => {
              const filteredIncidents = incidents.filter((inc) => {
                const isClosed = inc.status === 'REMEDIATED' || inc.status === 'CLOSED';
                if (incidentFilter === 'OPEN') return !isClosed;
                if (incidentFilter === 'CLOSED') return isClosed;
                return true;
              });
              if (filteredIncidents.length === 0) {
                return <p className="text-sm text-text-muted">No matching security incidents.</p>;
              }
              return filteredIncidents.slice(0, 50).map((inc) => {
                const isClosed = inc.status === 'REMEDIATED' || inc.status === 'CLOSED';
                const checked = selectedIncidentIds.includes(inc.id);
                return (
                <div key={inc.id} className="p-3 rounded-lg border border-border bg-surface-subtle space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      {!isClosed && (
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setSelectedIncidentIds((prev) =>
                              e.target.checked ? [...prev, inc.id] : prev.filter((x) => x !== inc.id)
                            )
                          }
                          aria-label={`Select incident ${inc.incidentNumber}`}
                        />
                      )}
                      <span className="font-mono text-xs font-semibold text-text">{inc.incidentNumber}</span>
                      <Badge variant={inc.severity === 'CRITICAL' || inc.severity === 'HIGH' ? 'critical' : 'warning'}>
                        {inc.severity}
                      </Badge>
                      <Badge variant={isClosed ? 'stable' : 'outline'}>{inc.status}</Badge>
                    </div>
                    <span className="text-xs text-text-muted">
                      SLA ({inc.notificationSlaHours}h) Due: {formatDateTimeIN(inc.dpbNotificationDueAt)}
                    </span>
                  </div>
                  <p className="font-medium text-sm text-text">{inc.title}</p>
                  <p className="text-xs text-text-muted">{inc.description}</p>
                  <div className="flex flex-wrap gap-2 pt-1">
                    {(['HOSPITAL', 'DPB', 'DATA_PRINCIPALS'] as const).map((cat) => (
                      <Button
                        key={cat}
                        size="sm"
                        variant="outline"
                        onClick={() => handleDispatchNotification(inc.id, cat)}
                      >
                        <BellRing className="w-3.5 h-3.5 mr-1" />
                        Dispatch {cat} Notice
                      </Button>
                    ))}
                    {!isClosed && inc.status !== 'CONTAINED' && (
                      <Button size="sm" variant="secondary" onClick={() => handleUpdateIncidentStatus(inc.id, 'CONTAINED')}>
                        Mark Contained
                      </Button>
                    )}
                    {!isClosed && (
                      <Button size="sm" variant="primary" onClick={() => handleUpdateIncidentStatus(inc.id, 'CLOSED')}>
                        Remediate &amp; Close
                      </Button>
                    )}
                  </div>
                  {inc.notifications && inc.notifications.length > 0 && (
                    <div className="space-y-1 pt-2 border-t border-border">
                      {inc.notifications.map((n) => (
                        <div key={n.id} className="flex items-center justify-between text-xs">
                          <span className="text-text-muted">
                            {n.recipientCategory} ({n.deliveryChannel}/{n.deliveryProvider}) &mdash; Attempts:{' '}
                            {n.attemptCount}
                          </span>
                          <div className="flex items-center gap-2">
                            <Badge
                              variant={
                                n.deliveryStatus === 'SENT'
                                  ? 'stable'
                                  : n.deliveryStatus === 'NOT_CONFIGURED'
                                  ? 'warning'
                                  : 'critical'
                              }
                            >
                              {n.deliveryStatus}
                            </Badge>
                            {n.deliveryStatus !== 'SENT' && (
                              <Button size="sm" variant="ghost" onClick={() => handleRetryNotification(n.id)}>
                                Retry
                              </Button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                );
              });
            })()}
          </div>
        </div>
      )}

      {activeTab === 'subprocessors' && (
        <div className="space-y-6">
          <div className="rounded-xl border border-border bg-surface p-5 shadow-sm space-y-4">
            <h2 className="text-lg font-semibold text-text">Register / Update Subprocessor</h2>
            <form onSubmit={handleAddSubprocessor} className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-text-muted mb-1">Vendor Name</label>
                <Input
                  value={spForm.name}
                  onChange={(e) => setSpForm({ ...spForm, name: e.target.value })}
                  required
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-text-muted mb-1">Category</label>
                <div className="relative flex items-center">
                  <select
                    className="w-full h-[38px] rounded-md border border-border bg-surface pl-3 pr-8 text-sm text-text cursor-pointer focus:outline-none focus:ring-2 focus:ring-ring focus:border-brand"
                    value={spForm.category}
                    onChange={(e) => setSpForm({ ...spForm, category: e.target.value })}
                  >
                    <option value="CLOUD_HOSTING">CLOUD_HOSTING</option>
                    <option value="DATABASE">DATABASE</option>
                    <option value="SPEECH">SPEECH</option>
                    <option value="OCR">OCR</option>
                    <option value="MESSAGING">MESSAGING</option>
                    <option value="PAYMENTS">PAYMENTS</option>
                    <option value="VIDEO">VIDEO</option>
                  </select>
                  <ChevronDown className="w-4 h-4 text-text-muted pointer-events-none absolute right-2.5" aria-hidden="true" />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-text-muted mb-1">Agreement Reference</label>
                <Input
                  value={spForm.agreementReference}
                  onChange={(e) => setSpForm({ ...spForm, agreementReference: e.target.value })}
                  placeholder="DPA-SUB-2026-01"
                />
              </div>
              <div className="md:col-span-2">
                <label className="block text-xs font-medium text-text-muted mb-1">Purpose</label>
                <Input
                  value={spForm.purpose}
                  onChange={(e) => setSpForm({ ...spForm, purpose: e.target.value })}
                  required
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-text-muted mb-1">Data Shared</label>
                <Input
                  value={spForm.dataShared}
                  onChange={(e) => setSpForm({ ...spForm, dataShared: e.target.value })}
                  required
                />
              </div>
              <div className="md:col-span-3">
                <Button type="submit" disabled={savingSp}>
                  <Plus className="w-4 h-4 mr-1.5" />
                  {savingSp ? 'Saving...' : 'Save Subprocessor'}
                </Button>
              </div>
            </form>
          </div>

          <div className="rounded-xl border border-border bg-surface p-5 shadow-sm space-y-3">
            <h2 className="text-lg font-semibold text-text">Active Subprocessor Register</h2>
            {subprocessors.length === 0 ? (
              <p className="text-sm text-text-muted">No subprocessors registered yet.</p>
            ) : (
              subprocessors.map((sp) => (
                <div key={sp.id} className="p-3 rounded-lg border border-border bg-surface-subtle space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-sm text-text">{sp.name}</span>
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="info">{sp.category}</Badge>
                      <Badge variant={sp.approvalStatus === 'APPROVED' ? 'stable' : 'warning'}>
                        {sp.approvalStatus}
                      </Badge>
                      <Badge variant="outline">{sp.securityAssessmentStatus}</Badge>
                    </div>
                  </div>
                  <p className="text-xs text-text-muted">
                    <strong>Purpose:</strong> {sp.purpose} &bull; <strong>Location:</strong> {sp.processingLocation}
                  </p>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {activeTab === 'dpa' && (() => {
        const q = dpaSearch.trim().toLowerCase();
        const filteredDpas = dpas.filter((row) => {
          const isActive = row.dpa?.status === 'ACTIVE' || row.dpa?.status === 'EXECUTED';
          if (dpaFilter === 'ACTIVE' && !isActive) return false;
          if (dpaFilter === 'PENDING' && isActive) return false;
          if (!q) return true;
          return (
            row.organizationName.toLowerCase().includes(q) ||
            row.tenantCode.toLowerCase().includes(q)
          );
        });
        const totalDpaPages = Math.max(1, Math.ceil(filteredDpas.length / DPA_PAGE_SIZE));
        const safePage = Math.min(dpaPage, totalDpaPages);
        const pageRows = filteredDpas.slice((safePage - 1) * DPA_PAGE_SIZE, safePage * DPA_PAGE_SIZE);

        return (
          <div className="rounded-xl border border-border bg-surface p-5 shadow-sm space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-lg font-semibold text-text">
                Hospital Customer Data Processing Agreements ({filteredDpas.length})
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                <div className="w-full sm:w-56">
                  <Input
                    placeholder="Search org or code..."
                    value={dpaSearch}
                    onChange={(e) => {
                      setDpaSearch(e.target.value);
                      setDpaPage(1);
                    }}
                  />
                </div>
                <div className="relative inline-flex items-center">
                  <select
                    className="h-[38px] rounded-md border border-border bg-surface pl-3 pr-8 text-xs font-medium text-text cursor-pointer focus:outline-none focus:ring-2 focus:ring-ring focus:border-brand"
                    value={dpaFilter}
                    onChange={(e) => {
                      setDpaFilter(e.target.value as any);
                      setDpaPage(1);
                    }}
                  >
                    <option value="ALL">All Statuses</option>
                    <option value="PENDING">Pending / Draft</option>
                    <option value="ACTIVE">Active / Executed</option>
                  </select>
                  <ChevronDown className="w-3.5 h-3.5 text-text-muted pointer-events-none absolute right-2.5" aria-hidden="true" />
                </div>
              </div>
            </div>
            {pageRows.map((row) => (
              <div key={row.tenantId} className="p-3 rounded-lg border border-border space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-sm text-text">{row.organizationName}</span>
                    <span className="font-mono text-xs text-text-muted">{row.tenantCode}</span>
                    <Badge variant={row.dpa?.status === 'ACTIVE' || row.dpa?.status === 'EXECUTED' ? 'stable' : 'warning'}>
                      {row.dpa?.status || 'NOT_EXECUTED'}
                    </Badge>
                  </div>
                  {row.dpa?.signedAt && (
                    <span className="text-xs text-text-muted">
                      Signed: {formatDateIN(row.dpa.signedAt)}
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <Input
                    placeholder="Agreement Ref (e.g. DPA-2026-001)"
                    value={dpaEvidence[row.tenantId]?.ref ?? row.dpa?.agreementReference ?? ''}
                    onChange={(e) =>
                      setDpaEvidence({
                        ...dpaEvidence,
                        [row.tenantId]: {
                          ref: e.target.value,
                          evidence: dpaEvidence[row.tenantId]?.evidence ?? row.dpa?.evidenceReference ?? '',
                        },
                      })
                    }
                  />
                  <Input
                    placeholder="Signed Evidence Ref / SHA256"
                    value={dpaEvidence[row.tenantId]?.evidence ?? row.dpa?.evidenceReference ?? ''}
                    onChange={(e) =>
                      setDpaEvidence({
                        ...dpaEvidence,
                        [row.tenantId]: {
                          ref: dpaEvidence[row.tenantId]?.ref ?? row.dpa?.agreementReference ?? '',
                          evidence: e.target.value,
                        },
                      })
                    }
                  />
                  <Button size="sm" variant="primary" onClick={() => handleActivateDpa(row.tenantId, row.organizationName)}>
                    Activate DPA (With Evidence)
                  </Button>
                </div>
              </div>
            ))}
            {totalDpaPages > 1 && (
              <div className="flex items-center justify-between pt-2 text-xs text-text-muted">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={safePage <= 1}
                  onClick={() => setDpaPage((p) => Math.max(1, p - 1))}
                >
                  Previous
                </Button>
                <span>
                  Page {safePage} of {totalDpaPages}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={safePage >= totalDpaPages}
                  onClick={() => setDpaPage((p) => Math.min(totalDpaPages, p + 1))}
                >
                  Next
                </Button>
              </div>
            )}
          </div>
        );
      })()}
    </div>
  );
}
