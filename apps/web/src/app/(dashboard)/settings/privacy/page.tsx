'use client';

import React, { useEffect, useState } from 'react';
import {
  ShieldCheck,
  FileText,
  Scale,
  Clock,
  AlertTriangle,
  Plus,
  CheckCircle2,
  XCircle,
  Save,
  RefreshCw,
  Download,
  History,
  Play,
  Archive,
  KeyRound,
} from 'lucide-react';
import { Button, Badge, Input, ErrorState } from '@enterprise-hms/ui';
import { privacyApi } from '@/lib/api';
import { formatDateIN, formatDateTimeIN } from '@/lib/dateFormat';

type TabKey = 'notice' | 'requests' | 'retention' | 'audit';

interface PrivacyNotice {
  id: string;
  version: string;
  title: string;
  summary: string;
  dataCategories: string[];
  purposes: Array<{
    code: string;
    name: string;
    description: string;
    legalBasis: string;
    isMandatoryForCare: boolean;
  }>;
  sharingRecipients: string[];
  privacyOfficerName: string;
  privacyOfficerEmail: string;
  grievanceOfficerName: string;
  grievanceOfficerEmail: string;
  grievanceOfficerPhone?: string | null;
  isActive: boolean;
  publishedAt: string;
  archivedAt?: string | null;
}

interface DataPrincipalRequest {
  id: string;
  requestNumber: string;
  patientId?: string | null;
  requestType: string;
  requesterName: string;
  requesterContact: string;
  requesterRelation: string;
  identityVerified: boolean;
  identityVerificationMethod?: string | null;
  description: string;
  status: string;
  slaDays: number;
  dueAt: string;
  retentionHoldReason?: string | null;
  resolutionNotes?: string | null;
  statusHistory?: Array<{ status: string; at: string; notes?: string }>;
  createdAt: string;
}

interface RetentionPolicy {
  id: string;
  category: string;
  purpose: string;
  retentionDays: number;
  legalBasis: string;
  statutoryReference?: string | null;
  autoAnonymize: boolean;
  legalHold: boolean;
}

interface RetentionExecutionLog {
  id: string;
  category: string;
  mode: string;
  status: string;
  eligibleCount: number;
  processedCount: number;
  failedCount: number;
  errorMessage?: string | null;
  retryCount: number;
  executedAt: string;
}

interface PrivacyAuditRow {
  id: string;
  action: string;
  entity: string;
  entityId?: string | null;
  createdAt: string;
}

interface DpaRecord {
  id: string;
  dpaVersion: string;
  status: string;
  agreementReference?: string | null;
  signedByHospitalName?: string | null;
  signedByAtriowingsName?: string | null;
  signedAt?: string | null;
}

interface SecurityIncident {
  id: string;
  incidentNumber: string;
  title: string;
  severity: string;
  status: string;
  detectedAt: string;
  dpbNotificationDueAt: string;
  description: string;
  notifications?: Array<{
    id: string;
    recipientCategory: string;
    deliveryChannel: string;
    deliveryStatus: string;
  }>;
}

export default function HospitalPrivacyPage() {
  const [activeTab, setActiveTab] = useState<TabKey>('notice');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [notice, setNotice] = useState<PrivacyNotice | null>(null);
  const [noticeHistory, setNoticeHistory] = useState<PrivacyNotice[]>([]);
  const [noticeForm, setNoticeForm] = useState({
    version: '1.1',
    title: '',
    summary: '',
    privacyOfficerName: '',
    privacyOfficerEmail: '',
    grievanceOfficerName: '',
    grievanceOfficerEmail: '',
    grievanceOfficerPhone: '',
  });
  const [savingNotice, setSavingNotice] = useState(false);

  const [requests, setRequests] = useState<DataPrincipalRequest[]>([]);
  const [newReq, setNewReq] = useState({
    requestType: 'ACCESS',
    requesterName: '',
    requesterContact: '',
    requesterRelation: 'SELF',
    description: '',
    patientId: '',
  });
  const [creatingReq, setCreatingReq] = useState(false);
  const [exportInfo, setExportInfo] = useState<{ exportId: string; downloadToken: string; expiresAt: string } | null>(
    null
  );

  const [policies, setPolicies] = useState<RetentionPolicy[]>([]);
  const [executions, setExecutions] = useState<RetentionExecutionLog[]>([]);
  const [runningSweep, setRunningSweep] = useState(false);

  const [auditLogs, setAuditLogs] = useState<PrivacyAuditRow[]>([]);
  const [dpa, setDpa] = useState<DpaRecord | null>(null);
  const [webhookStatus, setWebhookStatus] = useState<any | null>(null);
  const [webhookUrlInput, setWebhookUrlInput] = useState('');
  const [webhookSecretInput, setWebhookSecretInput] = useState('');
  const [savingWebhook, setSavingWebhook] = useState(false);
  const [testingPing, setTestingPing] = useState(false);
  const [acceptingDpa, setAcceptingDpa] = useState(false);
  const [dpaRefInput, setDpaRefInput] = useState('');
  const [dpaConfirmed, setDpaConfirmed] = useState(false);
  const [incidents, setIncidents] = useState<SecurityIncident[]>([]);
  const [incidentForm, setIncidentForm] = useState({
    title: '',
    severity: 'MEDIUM' as 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL',
    description: '',
  });
  const [loggingIncident, setLoggingIncident] = useState(false);

  const handleLogIncident = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!incidentForm.title.trim() || !incidentForm.description.trim()) return;
    setLoggingIncident(true);
    setError(null);
    try {
      await privacyApi.createIncident(incidentForm);
      setIncidentForm({ title: '', severity: 'MEDIUM', description: '' });
      showToast('Security incident logged');
      await loadAll();
    } catch (err: any) {
      setError(err.message || 'Failed to log incident');
    } finally {
      setLoggingIncident(false);
    }
  };

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 5000);
  };

  const loadTabData = async (targetTab: TabKey) => {
    try {
      if (targetTab === 'notice') {
        const [noticesRes, dpaRes, incRes, whRes] = await Promise.allSettled([
          privacyApi.getNotices(),
          privacyApi.getDpa(),
          privacyApi.getIncidents(),
          privacyApi.getWebhookStatus(),
        ]);
        if (noticesRes.status === 'fulfilled') setNoticeHistory(Array.isArray(noticesRes.value?.data) ? noticesRes.value.data : []);
        if (dpaRes.status === 'fulfilled') setDpa(dpaRes.value?.data || null);
        if (incRes.status === 'fulfilled') setIncidents(Array.isArray(incRes.value?.data) ? incRes.value.data : []);
        if (whRes.status === 'fulfilled') setWebhookStatus(whRes.value?.data || null);
      } else if (targetTab === 'requests') {
        const reqRes = await privacyApi.getRequests();
        setRequests(Array.isArray(reqRes?.data) ? reqRes.data : []);
      } else if (targetTab === 'retention') {
        const [retRes, execRes] = await Promise.allSettled([
          privacyApi.getRetentionPolicies(),
          privacyApi.getRetentionExecutions(),
        ]);
        if (retRes.status === 'fulfilled') setPolicies(Array.isArray(retRes.value?.data) ? retRes.value.data : []);
        if (execRes.status === 'fulfilled') setExecutions(Array.isArray(execRes.value?.data) ? execRes.value.data : []);
      } else if (targetTab === 'audit') {
        const auditRes = await privacyApi.getPrivacyAudit();
        setAuditLogs(Array.isArray(auditRes?.data) ? auditRes.data : []);
      }
    } catch {
      // Non-fatal tab secondary fetch
    }
  };

  const loadAll = async () => {
    setLoading(true);
    setError(null);
    try {
      const noticeRes = await privacyApi.getNotice();
      const n: PrivacyNotice | null = noticeRes?.data?.notice || null;
      setNotice(n);
      if (n) {
        setNoticeForm({
          version: `${n.version}-next`,
          title: n.title,
          summary: n.summary,
          privacyOfficerName: n.privacyOfficerName,
          privacyOfficerEmail: n.privacyOfficerEmail,
          grievanceOfficerName: n.grievanceOfficerName,
          grievanceOfficerEmail: n.grievanceOfficerEmail,
          grievanceOfficerPhone: n.grievanceOfficerPhone || '',
        });
      }
      setLoading(false);
      void loadTabData(activeTab);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load DPDP compliance settings');
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  useEffect(() => {
    if (!loading) {
      void loadTabData(activeTab);
    }
  }, [activeTab]);

  const handlePublishNotice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!notice) return;
    setSavingNotice(true);
    setError(null);
    try {
      await privacyApi.updateNotice({
        ...noticeForm,
        dataCategories: notice.dataCategories,
        purposes: notice.purposes,
        sharingRecipients: notice.sharingRecipients,
      });
      showToast(`Published privacy notice v${noticeForm.version}. Previous version preserved in history.`);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to publish privacy notice');
    } finally {
      setSavingNotice(false);
    }
  };

  const handleArchiveNotice = async (id: string) => {
    setError(null);
    try {
      await privacyApi.archiveNotice(id);
      showToast('Privacy notice version archived.');
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to archive notice');
    }
  };

  const handleCreateRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingReq(true);
    setError(null);
    try {
      await privacyApi.createRequest({
        ...newReq,
        patientId: newReq.patientId.trim() || undefined,
      });
      setNewReq({
        requestType: 'ACCESS',
        requesterName: '',
        requesterContact: '',
        requesterRelation: 'SELF',
        description: '',
        patientId: '',
      });
      showToast('Data Principal request logged under configured SLA.');
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create request');
    } finally {
      setCreatingReq(false);
    }
  };

  const handleVerifyIdentity = async (id: string) => {
    setError(null);
    try {
      await privacyApi.verifyRequestIdentity(id, {
        method: 'IN_PERSON_ID',
        evidenceRef: `VERIFIED-BY-STAFF-${Date.now()}`,
      });
      showToast('Requester identity verified and logged.');
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to verify identity');
    }
  };

  const handleGenerateExport = async (patientId: string, requestId: string) => {
    setError(null);
    try {
      const res = await privacyApi.createPatientExportJob(patientId, requestId);
      setExportInfo(res?.data || null);
      showToast('Time-limited patient data export generated (expires in 24 hours).');
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to generate patient export');
    }
  };

  const handleResolve = async (
    id: string,
    action: 'COMPLETE' | 'ERASURE' | 'ESCALATE',
    notes: string
  ) => {
    setError(null);
    try {
      await privacyApi.resolveRequest(id, { action, resolutionNotes: notes });
      showToast(`Request updated (${action}).`);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to resolve request');
    }
  };

  const handleToggleLegalHold = async (policy: RetentionPolicy) => {
    setError(null);
    try {
      await privacyApi.upsertRetentionPolicy({
        category: policy.category,
        purpose: policy.purpose,
        retentionDays: policy.retentionDays,
        legalBasis: policy.legalBasis,
        statutoryReference: policy.statutoryReference || undefined,
        autoAnonymize: policy.autoAnonymize,
        legalHold: !policy.legalHold,
      });
      showToast(`Legal hold ${!policy.legalHold ? 'enabled' : 'released'} for ${policy.category}.`);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update retention policy');
    }
  };

  const handleRunRetentionSweep = async (dryRun: boolean) => {
    setRunningSweep(true);
    setError(null);
    try {
      await privacyApi.executeRetentionSweep({ dryRun });
      showToast(dryRun ? 'Retention dry-run completed.' : 'Retention sweep executed and logged.');
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to run retention sweep');
    } finally {
      setRunningSweep(false);
    }
  };

  if (loading) {
    return (
      <div className="p-6 space-y-4">
        <div className="h-8 w-72 bg-surface-subtle rounded animate-pulse" />
        <div className="h-48 bg-surface-subtle rounded animate-pulse" />
      </div>
    );
  }

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-text flex items-center gap-2">
            <ShieldCheck className="w-6 h-6 text-brand" />
            Privacy &amp; DPDP Act Compliance
          </h1>
          <p className="text-sm text-text-muted mt-1">
            Hospital Data Fiduciary controls: notices, consent &amp; guardian verification, Data Principal rights,
            comprehensive export, retention enforcement, and audit history.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={loadAll}>
          <RefreshCw className="w-4 h-4 mr-1.5" />
          Refresh
        </Button>
      </div>

      {toast && (
        <div className="p-3 rounded-lg border border-stable bg-surface text-sm text-stable flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{toast}</span>
        </div>
      )}

      {error && <ErrorState title="Privacy action failed" message={error} onRetry={loadAll} />}

      <div className="flex flex-wrap gap-2 border-b border-border pb-2">
        {[
          { key: 'notice', label: 'Notices & Purposes', icon: FileText },
          { key: 'requests', label: `Data Principal Rights (${requests.length})`, icon: Scale },
          { key: 'retention', label: `Retention & Sweeps (${policies.length})`, icon: Clock },
          { key: 'audit', label: `Audit, DPA & Incidents (${auditLogs.length})`, icon: History },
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

      {activeTab === 'notice' && notice && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="rounded-xl border border-border bg-surface p-5 shadow-sm space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-lg font-semibold text-text">Publish New Privacy Notice Version</h2>
                <Badge variant="info">Active: v{notice.version}</Badge>
              </div>
              <form onSubmit={handlePublishNotice} className="space-y-4">
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-text-muted mb-1">New Version</label>
                    <Input
                      value={noticeForm.version}
                      onChange={(e) => setNoticeForm({ ...noticeForm, version: e.target.value })}
                      required
                    />
                  </div>
                  <div className="col-span-2">
                    <label className="block text-xs font-medium text-text-muted mb-1">Notice Title</label>
                    <Input
                      value={noticeForm.title}
                      onChange={(e) => setNoticeForm({ ...noticeForm, title: e.target.value })}
                      required
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-text-muted mb-1">Plain-Language Summary</label>
                  <textarea
                    className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-text"
                    rows={3}
                    value={noticeForm.summary}
                    onChange={(e) => setNoticeForm({ ...noticeForm, summary: e.target.value })}
                    required
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-text-muted mb-1">Privacy Officer Name</label>
                    <Input
                      value={noticeForm.privacyOfficerName}
                      onChange={(e) => setNoticeForm({ ...noticeForm, privacyOfficerName: e.target.value })}
                      required
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-text-muted mb-1">Privacy Officer Email</label>
                    <Input
                      type="email"
                      value={noticeForm.privacyOfficerEmail}
                      onChange={(e) => setNoticeForm({ ...noticeForm, privacyOfficerEmail: e.target.value })}
                      required
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-text-muted mb-1">Grievance Officer Name</label>
                    <Input
                      value={noticeForm.grievanceOfficerName}
                      onChange={(e) => setNoticeForm({ ...noticeForm, grievanceOfficerName: e.target.value })}
                      required
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-text-muted mb-1">Grievance Officer Email</label>
                    <Input
                      type="email"
                      value={noticeForm.grievanceOfficerEmail}
                      onChange={(e) => setNoticeForm({ ...noticeForm, grievanceOfficerEmail: e.target.value })}
                      required
                    />
                  </div>
                </div>
                <Button type="submit" disabled={savingNotice}>
                  <Save className="w-4 h-4 mr-1.5" />
                  {savingNotice ? 'Publishing...' : 'Publish New Notice Version'}
                </Button>
              </form>
            </div>

            <div className="rounded-xl border border-border bg-surface p-5 shadow-sm space-y-4">
              <h2 className="text-lg font-semibold text-text">Notice Version History &amp; Purposes</h2>
              <div className="space-y-2">
                {noticeHistory.map((item) => (
                  <div
                    key={item.id}
                    className="p-2.5 rounded border border-border bg-surface-subtle flex items-center justify-between gap-2 text-xs"
                  >
                    <div>
                      <span className="font-semibold text-text">v{item.version}</span> &mdash; {item.title}
                      <p className="text-text-muted">Published: {formatDateIN(item.publishedAt)}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge variant={item.isActive ? 'stable' : item.archivedAt ? 'neutral' : 'outline'}>
                        {item.isActive ? 'ACTIVE' : item.archivedAt ? 'ARCHIVED' : 'SUPERSEDED'}
                      </Badge>
                      {!item.archivedAt && !item.isActive && (
                        <Button size="sm" variant="ghost" onClick={() => handleArchiveNotice(item.id)}>
                          <Archive className="w-3.5 h-3.5" />
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
              <div className="space-y-2 pt-2">
                <h3 className="text-sm font-semibold text-text">Itemized Processing Purposes</h3>
                {notice.purposes.map((p) => (
                  <div key={p.code} className="p-2.5 rounded border border-border bg-surface-subtle text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-text">{p.name}</span>
                      <Badge variant={p.isMandatoryForCare ? 'info' : 'neutral'}>
                        {p.isMandatoryForCare ? p.legalBasis : 'Explicit Consent'}
                      </Badge>
                    </div>
                    <p className="text-text-muted mt-1">{p.description}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'requests' && (
        <div className="space-y-6">
          {exportInfo && (
            <div className="p-4 rounded-xl border border-brand bg-surface-subtle text-sm space-y-1">
              <div className="font-semibold text-text flex items-center gap-2">
                <Download className="w-4 h-4 text-brand" />
                Time-Limited Patient Data Export Ready
              </div>
              <p className="text-xs text-text-muted">
                Export ID: <span className="font-mono">{exportInfo.exportId}</span> &bull; Expires:{' '}
                {formatDateTimeIN(exportInfo.expiresAt)}
              </p>
            </div>
          )}

          <div className="rounded-xl border border-border bg-surface p-5 shadow-sm space-y-4">
            <h2 className="text-lg font-semibold text-text">Log Data Principal Request / Grievance</h2>
            <form onSubmit={handleCreateRequest} className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-text-muted mb-1">Request Type</label>
                <select
                  className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-text"
                  value={newReq.requestType}
                  onChange={(e) => setNewReq({ ...newReq, requestType: e.target.value })}
                >
                  <option value="ACCESS">Right to Access Export</option>
                  <option value="CORRECTION">Right to Correction / Update</option>
                  <option value="ERASURE">Right to Erasure / Anonymisation</option>
                  <option value="GRIEVANCE">Grievance Redressal</option>
                  <option value="WITHDRAWAL">Consent Withdrawal</option>
                  <option value="NOMINATION">Nomination</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-text-muted mb-1">Requester Name</label>
                <Input
                  value={newReq.requesterName}
                  onChange={(e) => setNewReq({ ...newReq, requesterName: e.target.value })}
                  required
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-text-muted mb-1">Contact</label>
                <Input
                  value={newReq.requesterContact}
                  onChange={(e) => setNewReq({ ...newReq, requesterContact: e.target.value })}
                  required
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-text-muted mb-1">Patient ID (Optional)</label>
                <Input
                  value={newReq.patientId}
                  onChange={(e) => setNewReq({ ...newReq, patientId: e.target.value })}
                  placeholder="Patient UUID"
                />
              </div>
              <div className="md:col-span-2">
                <label className="block text-xs font-medium text-text-muted mb-1">Request Details</label>
                <Input
                  value={newReq.description}
                  onChange={(e) => setNewReq({ ...newReq, description: e.target.value })}
                  required
                />
              </div>
              <div className="md:col-span-3">
                <Button type="submit" disabled={creatingReq}>
                  <Plus className="w-4 h-4 mr-1.5" />
                  {creatingReq ? 'Submitting...' : 'Submit Request'}
                </Button>
              </div>
            </form>
          </div>

          <div className="rounded-xl border border-border bg-surface p-5 shadow-sm space-y-3">
            <h2 className="text-lg font-semibold text-text">Request Queue &amp; Identity Verification</h2>
            {requests.length === 0 ? (
              <p className="text-sm text-text-muted">No Data Principal requests recorded yet.</p>
            ) : (
              requests.map((r) => (
                <div key={r.id} className="p-3 rounded-lg border border-border bg-surface-subtle space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-text">{r.requestNumber}</span>
                      <Badge variant="info">{r.requestType}</Badge>
                      <Badge
                        variant={
                          r.status === 'COMPLETED'
                            ? 'stable'
                            : r.status === 'PARTIALLY_COMPLETED' || r.status === 'REJECTED_RETENTION'
                            ? 'warning'
                            : 'neutral'
                        }
                      >
                        {r.status}
                      </Badge>
                      <Badge variant={r.identityVerified ? 'stable' : 'warning'}>
                        {r.identityVerified ? 'ID Verified' : 'ID Unverified'}
                      </Badge>
                    </div>
                    <span className="text-xs text-text-muted">
                      SLA ({r.slaDays}d) Due: {formatDateIN(r.dueAt)}
                    </span>
                  </div>
                  <p className="text-sm text-text">
                    <strong>{r.requesterName}</strong> ({r.requesterRelation}) &mdash; {r.description}
                  </p>
                  {r.retentionHoldReason && (
                    <p className="text-xs text-warning">Retention / Exception: {r.retentionHoldReason}</p>
                  )}
                  <div className="flex flex-wrap gap-2 pt-1">
                    {!r.identityVerified && (
                      <Button size="sm" variant="outline" onClick={() => handleVerifyIdentity(r.id)}>
                        <KeyRound className="w-3.5 h-3.5 mr-1" />
                        Verify Identity
                      </Button>
                    )}
                    {r.patientId && r.identityVerified && r.requestType === 'ACCESS' && (
                      <Button size="sm" variant="outline" onClick={() => handleGenerateExport(r.patientId!, r.id)}>
                        <Download className="w-3.5 h-3.5 mr-1" />
                        Generate Export
                      </Button>
                    )}
                    {(r.status === 'SUBMITTED' || r.status === 'IN_REVIEW') && (
                      <>
                        {r.requestType === 'ERASURE' ? (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={!r.identityVerified}
                            onClick={() =>
                              handleResolve(r.id, 'ERASURE', 'Evaluated selective erasure and statutory retention.')
                            }
                          >
                            Execute / Evaluate Erasure
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            variant="primary"
                            disabled={!r.identityVerified}
                            onClick={() =>
                              handleResolve(r.id, 'COMPLETE', 'Request fulfilled following verification.')
                            }
                          >
                            <CheckCircle2 className="w-3.5 h-3.5 mr-1" />
                            Complete Request
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => handleResolve(r.id, 'ESCALATE', 'Escalated to Grievance Officer.')}
                        >
                          <XCircle className="w-3.5 h-3.5 mr-1" />
                          Escalate
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {activeTab === 'retention' && (
        <div className="space-y-6">
          <div className="rounded-xl border border-border bg-surface p-5 shadow-sm space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-lg font-semibold text-text">Data Retention Policies &amp; Legal Holds</h2>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" disabled={runningSweep} onClick={() => handleRunRetentionSweep(true)}>
                  <Play className="w-3.5 h-3.5 mr-1" />
                  Run Dry-Run Sweep
                </Button>
                <Button size="sm" variant="primary" disabled={runningSweep} onClick={() => handleRunRetentionSweep(false)}>
                  Execute Retention Sweep
                </Button>
              </div>
            </div>
            <div className="space-y-2">
              {policies.map((p) => (
                <div
                  key={p.id}
                  className="p-3 rounded-lg border border-border flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-sm text-text">{p.category}</span>
                      <Badge variant="outline">{p.legalBasis}</Badge>
                      {p.autoAnonymize && <Badge variant="info">Auto-Anonymize</Badge>}
                      {p.legalHold && <Badge variant="warning">LEGAL HOLD</Badge>}
                    </div>
                    <p className="text-xs text-text-muted mt-1">{p.purpose}</p>
                    {p.statutoryReference && <p className="text-xs text-text-muted">Basis: {p.statutoryReference}</p>}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-sm font-medium text-text">{p.retentionDays} days</span>
                    <Button size="sm" variant="outline" onClick={() => handleToggleLegalHold(p)}>
                      {p.legalHold ? 'Release Hold' : 'Apply Hold'}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-border bg-surface p-5 shadow-sm space-y-3">
            <h2 className="text-lg font-semibold text-text">Retention Worker Execution History</h2>
            {executions.length === 0 ? (
              <p className="text-sm text-text-muted">No retention sweeps executed yet.</p>
            ) : (
              executions.slice(0, 20).map((ex) => (
                <div key={ex.id} className="p-2.5 rounded border border-border bg-surface-subtle flex items-center justify-between text-xs">
                  <div>
                    <span className="font-semibold text-text">{ex.category}</span> ({ex.mode}) &mdash; Eligible:{' '}
                    {ex.eligibleCount}, Processed: {ex.processedCount}
                  </div>
                  <Badge
                    variant={
                      ex.status === 'COMPLETED'
                        ? 'stable'
                        : ex.status === 'SKIPPED_LEGAL_HOLD'
                        ? 'warning'
                        : 'critical'
                    }
                  >
                    {ex.status}
                  </Badge>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {activeTab === 'audit' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="rounded-xl border border-border bg-surface p-5 shadow-sm space-y-3">
            <h2 className="text-lg font-semibold text-text">Privacy Audit History</h2>
            {auditLogs.length === 0 ? (
              <p className="text-sm text-text-muted">No privacy audit events recorded yet.</p>
            ) : (
              auditLogs.slice(0, 25).map((log) => (
                <div key={log.id} className="p-2.5 rounded border border-border bg-surface-subtle text-xs flex justify-between gap-2">
                  <div>
                    <span className="font-semibold text-text">{log.action}</span>
                    <p className="text-text-muted">{log.entity}</p>
                  </div>
                  <span className="text-text-muted shrink-0">{formatDateTimeIN(log.createdAt)}</span>
                </div>
              ))
            )}
          </div>

          <div className="space-y-6">
            <div className="rounded-xl border border-border bg-surface p-5 shadow-sm space-y-3 text-sm">
              <h2 className="text-lg font-semibold text-text">Data Processing Agreement (DPA)</h2>
              {dpa ? (
                <>
                  <div className="flex justify-between">
                    <span className="text-text-muted">Status</span>
                    <Badge variant={dpa.status === 'ACTIVE' || dpa.status === 'EXECUTED' ? 'stable' : 'warning'}>
                      {dpa.status}
                    </Badge>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-text-muted">Version</span>
                    <span className="font-mono text-text">{dpa.dpaVersion}</span>
                  </div>
                  {dpa.agreementReference && (
                    <div className="flex justify-between">
                      <span className="text-text-muted">Reference</span>
                      <span className="font-mono text-text">{dpa.agreementReference}</span>
                    </div>
                  )}
                </>
              ) : (
                <p className="text-text-muted">No DPA recorded yet.</p>
              )}
              {(!dpa || (dpa.status !== 'ACTIVE' && dpa.status !== 'EXECUTED')) && (
                <div className="pt-3 border-t border-border space-y-2.5 text-xs">
                  <Input
                    label="Agreement Reference (Optional)"
                    placeholder="Auto-generated if left blank"
                    value={dpaRefInput}
                    onChange={(e) => setDpaRefInput(e.target.value)}
                  />
                  <label className="flex items-start gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={dpaConfirmed}
                      onChange={(e) => setDpaConfirmed(e.target.checked)}
                      className="mt-0.5"
                    />
                    <span className="text-text-muted">
                      As Data Fiduciary, we accept the DPDP Data Processing Agreement (v{dpa?.dpaVersion || '1.0'}) and approved subprocessors.
                    </span>
                  </label>
                  <Button
                    size="sm"
                    variant="primary"
                    isLoading={acceptingDpa}
                    disabled={!dpaConfirmed || acceptingDpa}
                    onClick={async () => {
                      setAcceptingDpa(true);
                      try {
                        await privacyApi.acceptDpa({
                          dpaVersion: dpa?.dpaVersion || '1.0',
                          agreementReference: dpaRefInput.trim() || undefined,
                        });
                        showToast('Data Processing Agreement accepted and activated.');
                        setDpaConfirmed(false);
                        await loadAll();
                      } catch (err: any) {
                        setError(err?.message || 'Failed to accept DPA');
                      } finally {
                        setAcceptingDpa(false);
                      }
                    }}
                  >
                    Accept &amp; Execute DPA
                  </Button>
                </div>
              )}
            </div>

            <div className="rounded-xl border border-border bg-surface p-5 shadow-sm space-y-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-semibold text-text">DPDP Breach Webhook Status</h2>
                <div className="flex items-center gap-2">
                  <Badge variant={webhookStatus?.configured ? 'stable' : 'warning'} size="sm">
                    {webhookStatus?.configured ? 'Configured' : 'Not Configured'}
                  </Badge>
                  <Button
                    size="sm"
                    variant="outline"
                    isLoading={testingPing}
                    disabled={!webhookStatus?.configured || testingPing}
                    onClick={async () => {
                      setTestingPing(true);
                      try {
                        const res = await privacyApi.testWebhookPing();
                        const entry = res?.data;
                        if (entry?.status === 'SENT') {
                          showToast(`DPDP webhook ping succeeded (HTTP ${entry.httpStatus || 200})`);
                        } else {
                          setError(entry?.error || 'Webhook ping failed');
                        }
                        await loadAll();
                      } catch (err: any) {
                        setError(err?.message || 'Webhook ping failed');
                      } finally {
                        setTestingPing(false);
                      }
                    }}
                  >
                    Send Test Ping
                  </Button>
                </div>
              </div>
              <div className="text-xs text-text-muted space-y-1">
                <div>Endpoint: <span className="font-mono text-text">{webhookStatus?.endpointMasked || 'Not configured'}</span></div>
                <div>Signature: <span className="font-semibold text-text">{webhookStatus?.signatureEnabled ? 'HMAC-SHA256 Signed' : 'Unsigned'}</span></div>
                <div>
                  Last Delivery:{' '}
                  <span className="font-semibold text-text">
                    {webhookStatus?.lastDeliveryStatus
                      ? `${webhookStatus.lastDeliveryStatus} (${formatDateTimeIN(webhookStatus.lastDeliveryAt)})`
                      : 'None recorded'}
                  </span>
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2 pt-2 border-t border-border">
                <Input
                  placeholder="https://your-siem.example.com/dpdp-webhook"
                  value={webhookUrlInput}
                  onChange={(e) => setWebhookUrlInput(e.target.value)}
                />
                <Input
                  type="password"
                  placeholder="HMAC Signing Secret (optional)"
                  value={webhookSecretInput}
                  onChange={(e) => setWebhookSecretInput(e.target.value)}
                />
                <Button
                  size="sm"
                  variant="outline"
                  isLoading={savingWebhook}
                  disabled={!webhookUrlInput.trim() || savingWebhook}
                  onClick={async () => {
                    setSavingWebhook(true);
                    try {
                      await privacyApi.saveWebhookConfig({
                        webhookUrl: webhookUrlInput.trim(),
                        ...(webhookSecretInput.trim() ? { secret: webhookSecretInput.trim() } : {}),
                      });
                      setWebhookSecretInput('');
                      showToast('DPDP webhook configuration saved');
                      await loadAll();
                    } catch (err: any) {
                      setError(err?.message || 'Failed to save webhook config');
                    } finally {
                      setSavingWebhook(false);
                    }
                  }}
                >
                  Save Webhook
                </Button>
              </div>
              {Array.isArray(webhookStatus?.recentDeliveries) && webhookStatus.recentDeliveries.length > 0 && (
                <div className="divide-y divide-border border border-border rounded-lg max-h-36 overflow-y-auto text-xs">
                  {webhookStatus.recentDeliveries.map((d: any) => (
                    <div key={d.id} className="px-3 py-1.5 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Badge variant={d.status === 'SENT' ? 'stable' : 'warning'} size="sm">{d.status}</Badge>
                        <span className="font-mono text-text">{d.event}</span>
                      </div>
                      <span className="text-text-muted">{formatDateTimeIN(d.deliveredAt)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-xl border border-border bg-surface p-5 shadow-sm space-y-3 text-sm">
              <h2 className="text-lg font-semibold text-text flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-warning" />
                Tenant Security Incidents
              </h2>
              <form onSubmit={handleLogIncident} className="space-y-2.5 p-3 rounded-lg border border-border bg-surface-subtle">
                <div className="text-xs font-semibold text-text">Log Security / Privacy Incident</div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <div className="sm:col-span-2">
                    <Input
                      placeholder="Incident title (e.g. Misdirected lab report)"
                      value={incidentForm.title}
                      onChange={(e) => setIncidentForm({ ...incidentForm, title: e.target.value })}
                      required
                    />
                  </div>
                  <select
                    aria-label="Incident severity"
                    value={incidentForm.severity}
                    onChange={(e) =>
                      setIncidentForm({
                        ...incidentForm,
                        severity: e.target.value as 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL',
                      })
                    }
                    className="rounded-lg border border-border bg-surface px-2.5 py-2 text-xs text-text"
                  >
                    <option value="LOW">LOW</option>
                    <option value="MEDIUM">MEDIUM</option>
                    <option value="HIGH">HIGH</option>
                    <option value="CRITICAL">CRITICAL</option>
                  </select>
                </div>
                <textarea
                  rows={2}
                  placeholder="Describe what happened and any affected records..."
                  value={incidentForm.description}
                  onChange={(e) => setIncidentForm({ ...incidentForm, description: e.target.value })}
                  required
                  className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-xs text-text"
                />
                <div className="flex justify-end">
                  <Button type="submit" size="sm" variant="primary" isLoading={loggingIncident}>
                    Log Incident
                  </Button>
                </div>
              </form>
              {incidents.length === 0 ? (
                <p className="text-text-muted">No security incidents reported for this hospital.</p>
              ) : (
                incidents.map((inc) => (
                  <div key={inc.id} className="p-3 rounded border border-border space-y-1 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-text">{inc.incidentNumber}</span>
                      <div className="flex items-center gap-1.5">
                        <Badge variant="info">{inc.status || 'OPEN'}</Badge>
                        <Badge variant="warning">{inc.severity}</Badge>
                      </div>
                    </div>
                    <p className="font-medium text-text">{inc.title}</p>
                    <p className="text-text-muted">{inc.description}</p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
