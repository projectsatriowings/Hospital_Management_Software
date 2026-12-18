'use client';

import { formatTimeIN, formatStatusLabel } from '@/lib/dateFormat';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import Link from 'next/link';
import { FlaskConical, AlertTriangle, CheckCircle2, Clock, Download, ArrowUpRight, MessageCircle } from 'lucide-react';
import { laboratoryApi, invalidateClientGetCache } from '@/lib/api';
import { usePermissions } from '@/lib/permissions';
import { loadHospitalProfile } from '@/lib/hospitalProfile';
import { whatsAppLink, reportWhatsAppMessage } from '@/lib/whatsapp';
import { useIntegrationChannels } from '@/lib/useIntegrationChannels';
import { AutoSyncBadge } from '@/components/AutoSyncBadge';
import { Button, Badge, Dialog, Input, Select, Skeleton } from '@enterprise-hms/ui';

export default function LaboratoryDashboard() {
  const { can, ready: permsReady } = usePermissions();
  const integrationChannels = useIntegrationChannels();
  const canReadSamples = can('laboratory.samples.read');
  const canReadWorklist = can('laboratory.worklist.read');
  const canReadResults =
    can('laboratory.results.read') || can('laboratory.results.enter') || can('laboratory.validate');
  const [samples, setSamples] = useState<any[]>([]);
  const [worklist, setWorklist] = useState<any[]>([]);
  const [stats, setStats] = useState<any>(null);
  const [criticalResults, setCriticalResults] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Critical Acknowledgment Modal
  const [isAckOpen, setIsAckOpen] = useState(false);
  const [activeCritical, setActiveCritical] = useState<any | null>(null);
  const [ackMethod, setAckMethod] = useState<'PHONE' | 'VERBAL' | 'IN_PERSON' | 'EMR_ALERT'>('PHONE');
  const [ackNotes, setAckNotes] = useState('');
  const [isSubmittingAck, setIsSubmittingAck] = useState(false);

  const loadData = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    else setRefreshing(true);
    setError(null);
    try {
      const [statsRes, sRes, wRes, cRes] = await Promise.all([
        canReadWorklist || canReadSamples || canReadResults
          ? laboratoryApi.getStats().catch(() => null)
          : Promise.resolve(null),
        canReadSamples ? laboratoryApi.getSamples() : Promise.resolve({ data: [] }),
        canReadWorklist ? laboratoryApi.getWorklist({ limit: 100 }).catch(() => ({ data: [] })) : Promise.resolve({ data: [] }),
        canReadResults ? laboratoryApi.getCriticalResults().catch(() => ({ data: [] })) : Promise.resolve({ data: [] }),
      ]);
      if (statsRes?.data) setStats(statsRes.data);
      if (sRes.data) setSamples(sRes.data);
      if (wRes.data) setWorklist(wRes.data);
      if (cRes.data) setCriticalResults(cRes.data);
      setLastUpdated(new Date());
    } catch (err: any) {
      if (!silent) setError(err.message || 'Failed to load laboratory data');
    } finally {
      if (!silent) setLoading(false);
      setRefreshing(false);
    }
  }, [canReadSamples, canReadWorklist, canReadResults]);

  useEffect(() => {
    if (!permsReady) return;
    void loadData();
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible' && !isAckOpen) {
        void loadData(true);
      }
    }, 10000);
    const onFocus = () => {
      if (!isAckOpen) void loadData(true);
    };
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', onFocus);
    };
  }, [permsReady, isAckOpen, loadData]);

  const handleOpenAck = (crit: any) => {
    setActiveCritical(crit);
    setAckNotes('');
    setIsAckOpen(true);
  };

  const handleAcknowledge = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeCritical) return;

    setIsSubmittingAck(true);
    try {
      await laboratoryApi.acknowledgeCritical(activeCritical.id, {
        method: ackMethod,
        notes: ackNotes || undefined,
      });
      setIsAckOpen(false);
      invalidateClientGetCache('/laboratory');
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('hms:refresh-badges'));
      }
      loadData();
    } catch (err: any) {
      alert(err.message || 'Acknowledgment failed');
    } finally {
      setIsSubmittingAck(false);
    }
  };

  const handleShareReport = async (s: any) => {
    let reportLink = `${window.location.origin}/report/${encodeURIComponent(s.sampleId)}`;
    try {
      const linkRes = await laboratoryApi.getPublicReportLink(s.id);
      if (linkRes?.data?.url) {
        reportLink = `${window.location.origin}${linkRes.data.url}`;
      }
    } catch {
      // fallback to basic report URL
    }
    const hospitalName = (await loadHospitalProfile())?.name || 'Hospital';
    const patientName = `${s.patient?.firstName || ''} ${s.patient?.lastName || ''}`.trim() || 'Patient';
    const testName = s.orderItem?.testName || 'Laboratory';
    const link = whatsAppLink(s.patient?.mobile, reportWhatsAppMessage(patientName, testName, reportLink, hospitalName));
    if (link) {
      window.open(link, '_blank');
    } else {
      try {
        await navigator.clipboard.writeText(reportLink);
        alert('Patient mobile not available. Report link copied: ' + reportLink);
      } catch {
        alert('Report link: ' + reportLink);
      }
    }
  };

  const pendingCollection =
    stats?.toCollect ??
    Math.max(
      samples.filter((s) => s.status === 'PENDING').length,
      worklist.filter((w) => ['PENDING', 'ORDERED'].includes(w.status)).length
    );
  const processing =
    stats != null
      ? Number(stats.inProcess || 0) + Number(stats.toValidate || 0)
      : samples.filter((s) => ['PROCESSING', 'COLLECTED', 'TESTED', 'CRITICAL'].includes(s.status)).length;
  const completed =
    stats?.completed ?? samples.filter((s) => s.status === 'VERIFIED' || s.status === 'COMPLETED').length;
  const pendingCritical = Math.max(
    stats?.criticalAlertsPending ?? 0,
    criticalResults.filter((c) => c.status === 'PENDING' || c.status === 'UNACKNOWLEDGED').length
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4">
        <div>
          <div className="flex items-center space-x-2">
            <FlaskConical className="w-6 h-6 text-info" />
            <h1 className="text-2xl font-bold text-text tracking-tight">Clinical Laboratory Hub</h1>
          </div>
          <p className="text-text-muted mt-1">Diagnostic sample accessioning, result authorization, critical alerts, and reports</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <AutoSyncBadge
            lastUpdated={lastUpdated}
            refreshing={loading || refreshing}
            onRefresh={() => void loadData()}
            intervalSeconds={10}
          />
          <Link href="/laboratory/catalog">
            <Button variant="secondary">
              Test Catalog
            </Button>
          </Link>
          <Link href="/laboratory/worklist">
            <Button>
              Worklist & Result Entry
              <ArrowUpRight className="w-4 h-4 ml-1.5" />
            </Button>
          </Link>
        </div>
      </div>

      {error && (
        <div role="alert" className="p-4 bg-critical-bg border border-critical-border rounded-xl text-critical-text text-sm flex items-center justify-between gap-3">
          <span>{error}</span>
          <Button variant="outline" size="sm" onClick={() => void loadData()}>Retry</Button>
        </div>
      )}

      {/* KPI Cards */}
      {!(error && samples.length === 0) && (
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-surface p-5 rounded-xl border border-border shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-text-muted uppercase">Pending Accession</span>
            <Clock className="w-4 h-4 text-text-muted" />
          </div>
          {loading ? (
            <Skeleton className="h-9 w-16 mt-2" />
          ) : (
            <p className="text-3xl font-bold text-text mt-2 tabular-nums">{pendingCollection}</p>
          )}
        </div>

        <div className="bg-surface p-5 rounded-xl border border-info-border shadow-sm bg-info-bg/20">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-info-text uppercase">Processing / Testing</span>
            <FlaskConical className="w-4 h-4 text-info" />
          </div>
          {loading ? (
            <Skeleton className="h-9 w-16 mt-2" />
          ) : (
            <p className="text-3xl font-bold text-info-text mt-2 tabular-nums">{processing}</p>
          )}
        </div>

        <div className="bg-surface p-5 rounded-xl border border-border shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-text-muted uppercase">Authorized & Reported</span>
            <CheckCircle2 className="w-4 h-4 text-stable" />
          </div>
          {loading ? (
            <Skeleton className="h-9 w-16 mt-2" />
          ) : (
            <p className="text-3xl font-bold text-stable mt-2 tabular-nums">{completed}</p>
          )}
        </div>

        <div className="bg-surface p-5 rounded-xl border border-critical-border shadow-sm bg-critical-bg/40">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-critical-text uppercase">Critical Value Alerts</span>
            <AlertTriangle className="w-4 h-4 text-critical" />
          </div>
          {loading ? (
            <Skeleton className="h-9 w-16 mt-2" />
          ) : (
            <p className="text-3xl font-bold text-critical-text mt-2 tabular-nums">{pendingCritical}</p>
          )}
        </div>
      </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Critical Alerts Banner Board */}
        <div className="bg-surface border border-critical-border rounded-xl shadow-sm overflow-hidden">
          <div className="p-4 border-b border-critical-border bg-critical-bg/60 flex items-center justify-between">
            <div className="flex items-center space-x-2">
              <AlertTriangle className="w-4 h-4 text-critical" />
              <h3 className="font-semibold text-critical-text text-sm">Urgent Panic / Critical Values</h3>
            </div>
            <span className="text-xs font-bold text-critical-text">
              {loading ? '...' : `${pendingCritical} Pending`}
            </span>
          </div>

          <div className="divide-y divide-border">
            {loading && criticalResults.length === 0 ? (
              <div className="p-4 space-y-3">
                <Skeleton className="h-14 w-full" />
                <Skeleton className="h-14 w-full" />
              </div>
            ) : (
              criticalResults.map((c) => (
              <div key={c.id} className="p-4 bg-critical-bg/20 hover:bg-critical-bg/50 transition-colors flex justify-between items-center">
                <div>
                  <div className="font-semibold text-text text-sm">
                    {c.patient?.firstName} {c.patient?.lastName} ({c.patient?.mrn || 'N/A'})
                  </div>
                  <div className="text-xs text-critical-text font-medium mt-0.5">{c.resultValue || c.criticalMessage}</div>
                  <div className="text-xs text-text-muted mt-1 font-mono">
                    {c.sampleBarcode ? `${c.sampleBarcode} • ` : ''}{formatTimeIN(c.createdAt)}
                  </div>
                </div>

                <div>
                  {c.status === 'PENDING' || c.status === 'UNACKNOWLEDGED' ? (
                    <Button size="sm" variant="destructive" onClick={() => handleOpenAck(c)}>
                      Acknowledge
                    </Button>
                  ) : (
                    <Badge variant="stable" size="sm">
                      Acknowledged
                    </Badge>
                  )}
                </div>
              </div>
              ))
            )}
            {criticalResults.length === 0 && !loading && (
              <div className="p-6 text-center text-sm text-text-muted">
                No active critical test alerts. Laboratory panic limits normal.
              </div>
            )}
          </div>
        </div>

        {/* Recent Diagnostic Samples */}
        <div className="bg-surface border border-border rounded-xl shadow-sm overflow-hidden">
          <div className="p-4 border-b border-border bg-surface-subtle/60 flex justify-between items-center">
            <div>
              <h3 className="font-semibold text-text text-sm">Recent Samples & Reports</h3>
              {samples.length > 0 && (
                <p className="text-[11px] text-text-muted">
                  Showing {Math.min(10, samples.length)} of {stats?.totalSamples ?? samples.length} samples ({completed} authorized)
                </p>
              )}
            </div>
            <Link href="/laboratory/worklist" className="text-xs font-semibold text-info hover:text-info-text">
              Worklist &rarr;
            </Link>
          </div>

          <div className="divide-y divide-border">
            {loading && samples.length === 0 ? (
              <div className="p-4 space-y-3">
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
              </div>
            ) : (
              samples.slice(0, 10).map((s) => (
              <div key={s.id} className="p-4 hover:bg-surface-subtle/60 transition-colors flex justify-between items-center">
                <div>
                  <div className="font-mono font-bold text-text text-sm">{s.sampleId}</div>
                  <div className="text-xs text-text-muted mt-0.5">
                    {s.patient?.firstName} {s.patient?.lastName} &bull; {s.specimenType?.name || 'Specimen'}
                  </div>
                </div>

                <div className="flex items-center space-x-3">
                  <Badge variant={s.status === 'VERIFIED' || s.status === 'COMPLETED' ? 'stable' : s.status === 'CRITICAL' ? 'critical' : s.status === 'PROCESSING' || s.status === 'TESTED' ? 'info' : 'warning'} size="sm">
                    {formatStatusLabel(s.status)}
                  </Badge>

                  {(s.status === 'COMPLETED' || s.status === 'VERIFIED') && (
                    <>
                      <button
                        type="button"
                        onClick={() => laboratoryApi.downloadReportPdf(s.id, `LabReport-${s.sampleId || s.id}.pdf`)}
                        className="inline-flex items-center text-xs font-semibold px-2 py-1 rounded border border-border text-text hover:bg-surface-subtle cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5 mr-1" />
                        PDF
                      </button>
                      {integrationChannels.whatsapp && (
                      <button
                        type="button"
                        onClick={() => handleShareReport(s)}
                        className="inline-flex items-center text-xs font-semibold px-2 py-1 rounded border border-border text-text hover:bg-surface-subtle cursor-pointer"
                      >
                        <MessageCircle className="w-3.5 h-3.5 mr-1" />
                        Share Report
                      </button>
                      )}
                    </>
                  )}
                </div>
              </div>
              ))
            )}
            {samples.length === 0 && !loading && (
              <div className="p-6 text-center text-sm text-text-muted">No diagnostic samples found.</div>
            )}
          </div>
        </div>
      </div>

      {/* Critical Alert Acknowledgment Modal */}
      <Dialog isOpen={isAckOpen} onClose={() => setIsAckOpen(false)} title="Clinical Acknowledgment of Critical Alert">
        <form onSubmit={handleAcknowledge} className="space-y-4">
          <div className="p-3 bg-critical-bg border border-critical-border rounded-lg text-xs space-y-1 text-critical-text">
            <div className="font-bold">CRITICAL PANIC VALUE:</div>
            <div>{activeCritical?.resultValue}</div>
            <div className="text-text-muted">
              Patient: {activeCritical?.patient?.firstName} {activeCritical?.patient?.lastName} ({activeCritical?.patient?.mrn})
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-text mb-1">Notification Method *</label>
            <Select
              className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-surface focus:outline-none focus:ring-2 focus:ring-brand"
              value={ackMethod}
              onChange={(e: any) => setAckMethod(e.target.value)}
            >
              <option value="PHONE">Direct Telephone Call to Clinician</option>
              <option value="VERBAL">Verbal Readback at Bedside</option>
              <option value="IN_PERSON">In-Person Handover to Charge Nurse</option>
              <option value="EMR_ALERT">Electronic Clinical Alert System</option>
            </Select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-text mb-1">Clinical Communication Notes</label>
            <Input
              value={ackNotes}
              onChange={(e) => setAckNotes(e.target.value)}
              placeholder="e.g. Read-back verified by Dr. Smith at 14:15"
            />
          </div>

          <div className="flex justify-end space-x-3 pt-3 border-t border-border">
            <Button variant="secondary" type="button" onClick={() => setIsAckOpen(false)}>
              Cancel
            </Button>
            <Button variant="destructive" type="submit" disabled={isSubmittingAck}>
              {isSubmittingAck ? 'Acknowledging...' : 'Confirm Acknowledgment'}
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
