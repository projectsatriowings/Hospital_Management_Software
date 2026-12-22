'use client';

import { formatDateTimeIN, formatStatusLabel } from '@/lib/dateFormat';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { FlaskConical, CheckCircle2, Download, Printer, AlertCircle, ChevronLeft, ChevronRight, Search, X, Loader2 } from 'lucide-react';
import { laboratoryApi, invalidateClientGetCache } from '@/lib/api';
import { useUserPermissions } from '@/lib/useUserPermissions';
import { useHospitalProfile } from '@/lib/hospitalProfile';
import { AutoSyncBadge } from '@/components/AutoSyncBadge';
import { Button, Badge, Dialog, Input, Select } from '@enterprise-hms/ui';

function openLabReportPrintWindow(item: any, hospitalName: string) {
  const pat = item?.order?.patient || {};
  const sample = item?.sample || {};
  const results = Array.isArray(sample?.results) ? sample.results : [];
  const esc = (v: any) =>
    String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  const rowsHtml = results.length
    ? results
        .map(
          (r: any) => `<tr>
            <td><strong>${esc(r.parameterName || 'Analyte')}</strong></td>
            <td>${esc(r.value)}</td>
            <td>${esc(r.unit || '—')}</td>
            <td>${esc(r.referenceRange || '—')}</td>
            <td><strong>${esc(r.flag || 'NORMAL')}</strong></td>
          </tr>`
        )
        .join('')
    : '<tr><td colspan="5" style="text-align:center">No parameter values recorded.</td></tr>';
  const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Lab Report - ${esc(sample.sampleId || sample.barcode || item.testName)}</title>
  <style>
    @page { size: A4; margin: 16mm; }
    body { font-family: Arial, sans-serif; color: black; font-size: 12px; line-height: 1.5; }
    .hdr { border-bottom: 2px solid black; padding-bottom: 8px; margin-bottom: 12px; }
    .hdr h1 { margin: 0; font-size: 16px; }
    .meta { display: grid; grid-template-columns: 1fr 1fr; gap: 6px 16px; background: whitesmoke; padding: 10px; border-radius: 6px; margin-bottom: 14px; }
    table { width: 100%; border-collapse: collapse; margin-top: 8px; }
    th, td { border: 1px solid silver; padding: 6px 8px; text-align: left; font-size: 11px; }
    th { background: whitesmoke; text-transform: uppercase; font-size: 10px; }
    .sig { margin-top: 28px; border-top: 1px solid silver; padding-top: 10px; display: flex; justify-content: space-between; font-size: 11px; }
  </style>
</head>
<body>
  <div class="hdr">
    <h1>${esc(hospitalName || 'Hospital')} — Laboratory Diagnostic Report</h1>
    <div>Test: ${esc(item.testName || item.testCode)} &bull; Sample: ${esc(sample.sampleId || sample.barcode || '—')}</div>
  </div>
  <div class="meta">
    <div><strong>Patient:</strong> ${esc(pat.firstName)} ${esc(pat.lastName)}</div>
    <div><strong>MRN:</strong> ${esc(pat.mrn || '—')}</div>
    <div><strong>Specimen:</strong> ${esc(sample.specimenType?.name || 'Specimen')}</div>
    <div><strong>Status:</strong> ${esc(sample.status || 'VERIFIED')}</div>
  </div>
  <table>
    <thead><tr><th>Parameter</th><th>Result</th><th>Unit</th><th>Reference Range</th><th>Flag</th></tr></thead>
    <tbody>${rowsHtml}</tbody>
  </table>
  <div class="sig">
    <span>Printed: ${esc(formatDateTimeIN(new Date()))}</span>
    <span>Authorized Signatory: Pathologist / Lab Director</span>
  </div>
  <script>window.onload = function () { window.print(); };</script>
</body>
</html>`;
  const w = window.open('', '_blank', 'width=850,height=900');
  if (w) {
    w.document.open();
    w.document.write(html);
    w.document.close();
    return true;
  }
  return false;
}

export default function LaboratoryWorklist() {
  const { can } = useUserPermissions();
  const hospitalName = useHospitalProfile()?.name || 'Hospital';
  const [items, setItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [downloadingReportId, setDownloadingReportId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const loadSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const lastStatsTabRef = useRef<string | null>(null);
  const isSearchPending = search.trim() !== debouncedSearch;

  useEffect(() => {
    const trimmed = search.trim();
    if (trimmed === debouncedSearch) return;
    const t = setTimeout(() => setDebouncedSearch(trimmed), 200);
    return () => clearTimeout(t);
  }, [search, debouncedSearch]);
  
  // Tabs and pagination (persist activeTab in URL ?tab= & sessionStorage so hard reload stays on the active stage)
  const [activeTab, setActiveTab] = useState<string>(() => {
    if (typeof window !== 'undefined') {
      const urlTab = new URLSearchParams(window.location.search).get('tab');
      if (urlTab && ['ALL', 'TO_COLLECT', 'IN_PROCESS', 'TO_VALIDATE', 'COMPLETED', 'CRITICAL'].includes(urlTab)) {
        return urlTab;
      }
      try {
        const storedTab = window.sessionStorage.getItem('hms_lab_worklist_tab');
        if (storedTab && ['ALL', 'TO_COLLECT', 'IN_PROCESS', 'TO_VALIDATE', 'COMPLETED', 'CRITICAL'].includes(storedTab)) {
          return storedTab;
        }
      } catch {
        // ignore storage errors
      }
    }
    return 'ALL';
  });
  const handleTabChange = useCallback((next: string) => {
    setActiveTab(next);
    setPage(1);
    setItems([]);
    setLoading(true);
    if (typeof window !== 'undefined') {
      try {
        window.sessionStorage.setItem('hms_lab_worklist_tab', next);
      } catch {
        // ignore
      }
      const params = new URLSearchParams(window.location.search);
      params.set('tab', next);
      window.history.replaceState(null, '', `${window.location.pathname}?${params.toString()}`);
    }
  }, []);
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(10);
  const [meta, setMeta] = useState<any>({ total: 0, totalPages: 1 });
  const [tabCounts, setTabCounts] = useState<Record<string, number>>({});
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string; nextTab?: string } | null>(null);
  
  const tabs = [
    { id: 'ALL', label: 'All Orders' },
    { id: 'TO_COLLECT', label: 'To Collect' },
    { id: 'IN_PROCESS', label: 'In Process' },
    { id: 'TO_VALIDATE', label: 'To Validate' },
    { id: 'COMPLETED', label: 'Completed' },
    { id: 'CRITICAL', label: 'Critical' },
  ];

  // Collect Sample Modal
  const [isCollectOpen, setIsCollectOpen] = useState(false);
  const [selectedItem, setSelectedItem] = useState<any | null>(null);
  const [viewingReportItem, setViewingReportItem] = useState<any | null>(null);
  const [specimenType, setSpecimenType] = useState('Whole Blood (EDTA)');
  const [isCollecting, setIsCollecting] = useState(false);

  // Result Entry Modal
  const [isResultOpen, setIsResultOpen] = useState(false);
  const [paramName, setParamName] = useState('');
  const [paramVal, setParamVal] = useState('');
  const [paramUnit, setParamUnit] = useState('g/dL');
  const [paramRange, setParamRange] = useState('13.0 - 17.0');
  const [paramFlag, setParamFlag] = useState<'NORMAL' | 'LOW' | 'HIGH' | 'CRITICAL'>('NORMAL');
  const [panelRows, setPanelRows] = useState<Array<{
    parameterId?: string;
    parameterName: string;
    value: string;
    unit: string;
    referenceRange: string;
    flag: 'NORMAL' | 'LOW' | 'HIGH' | 'CRITICAL';
  }>>([]);
  const [isSubmittingResult, setIsSubmittingResult] = useState(false);
  const [validatingId, setValidatingId] = useState<string | null>(null);
  const [ackTargetItem, setAckTargetItem] = useState<any | null>(null);
  const [ackMethod, setAckMethod] = useState<'PHONE' | 'IN_PERSON' | 'PORTAL'>('PHONE');
  const [ackNotes, setAckNotes] = useState('Notified treating clinician and documented panic value');
  const [isAcking, setIsAcking] = useState(false);

  const [priority, setPriority] = useState('');
  
  const modalOpenRef = useRef(false);
  modalOpenRef.current = Boolean(isCollectOpen || isResultOpen || viewingReportItem || ackTargetItem);

  const loadWorklist = useCallback(async (silent = false, forceStats = false) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++loadSeqRef.current;

    if (!silent) {
      setLoading(true);
    } else {
      setRefreshing(true);
    }

    // Avoid firing 8 stats COUNT queries on every interactive search keystroke or page change;
    // refresh counts on initial load, tab change, explicit refresh/mutation, and periodic sync.
    const shouldFetchStats =
      forceStats || silent || lastStatsTabRef.current !== activeTab;
    if (shouldFetchStats) {
      lastStatsTabRef.current = activeTab;
      laboratoryApi
        .getStats(controller.signal)
        .then((statsRes) => {
          if (seq !== loadSeqRef.current || !statsRes?.data) return;
          setTabCounts({
            ALL: statsRes.data.all ?? 0,
            TO_COLLECT: statsRes.data.toCollect ?? 0,
            IN_PROCESS: statsRes.data.inProcess ?? 0,
            TO_VALIDATE: statsRes.data.toValidate ?? 0,
            COMPLETED: statsRes.data.completed ?? 0,
            CRITICAL: statsRes.data.critical ?? 0,
          });
        })
        .catch(() => {});
    }

    try {
      const res = await laboratoryApi.getWorklist(
        {
          status: activeTab === 'ALL' ? undefined : activeTab,
          page,
          limit,
          search: debouncedSearch || undefined,
          priority: priority || undefined,
        },
        controller.signal
      );
      if (seq !== loadSeqRef.current) return;
      setFeedback((prev) => (prev?.type === 'error' ? null : prev));
      if (res.data) {
        setItems(res.data);
        setMeta(res.meta || { total: 0, totalPages: 1 });
      }
      setLastUpdated(new Date());
    } catch (err: any) {
      if (err?.name === 'AbortError' || err?.code === 'REQUEST_ABORTED' || seq !== loadSeqRef.current) return;
      if (!silent) {
        setFeedback({ type: 'error', text: err?.message || 'Failed to load laboratory worklist' });
      }
    } finally {
      if (seq === loadSeqRef.current) {
        if (!silent) setLoading(false);
      }
      setRefreshing(false);
    }
  }, [activeTab, page, limit, debouncedSearch, priority]);

  useEffect(() => {
    void loadWorklist();
    return () => {
      abortRef.current?.abort();
    };
  }, [loadWorklist]);

  // Auto-refresh every 10s (silent, paused while modal is open) + on window focus
  useEffect(() => {
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible' && !modalOpenRef.current) {
        void loadWorklist(true);
      }
    }, 10000);
    const onFocus = () => {
      if (!modalOpenRef.current) void loadWorklist(true);
    };
    const onRefreshLab = () => {
      void loadWorklist(true, true);
    };
    window.addEventListener('focus', onFocus);
    window.addEventListener('hms:refresh-lab', onRefreshLab);
    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('hms:refresh-lab', onRefreshLab);
    };
  }, [loadWorklist]);

  const handleOpenCollect = (item: any) => {
    setSelectedItem(item);
    setSpecimenType('Whole Blood (EDTA)');
    setIsCollectOpen(true);
  };

  const handleCollect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedItem || isCollecting) return;

    setIsCollecting(true);
    setFeedback(null);
    try {
      const res = await laboratoryApi.collectSample({
        orderItemId: selectedItem.id,
        specimenTypeName: specimenType,
      });
      const barcode = res?.data?.barcode || res?.data?.sampleNumber || res?.data?.sampleId;
      const targetId = selectedItem.id;
      const remainingCount = items.filter((w) => w.id !== targetId).length;
      const autoSwitchToProcess = activeTab === 'TO_COLLECT' && remainingCount === 0;
      if (autoSwitchToProcess) {
        handleTabChange('IN_PROCESS');
      } else {
        setItems((prev) =>
          activeTab === 'TO_COLLECT'
            ? prev.filter((w) => w.id !== targetId)
            : prev.map((w) =>
                w.id === targetId
                  ? { ...w, status: 'SAMPLE_COLLECTED', sample: res?.data || w.sample }
                  : w
              )
        );
      }
      setIsCollectOpen(false);
      setIsCollecting(false);
      setFeedback({
        type: 'success',
        text: barcode
          ? `Sample collected & accessioned! Assigned Barcode: ${barcode} (moved to In Process).`
          : 'Sample collected successfully (moved to In Process).',
        nextTab: !autoSwitchToProcess && activeTab === 'TO_COLLECT' ? 'IN_PROCESS' : undefined,
      });
      invalidateClientGetCache('/laboratory');
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('hms:refresh-badges'));
      }
      void loadWorklist(true);
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Sample collection failed' });
    } finally {
      setIsCollecting(false);
    }
  };

  const computeAutoFlag = (valStr: string, rangeStr: string): 'NORMAL' | 'LOW' | 'HIGH' | 'CRITICAL' => {
    const num = parseFloat(valStr);
    if (Number.isNaN(num) || !rangeStr.trim()) return 'NORMAL';
    const band = rangeStr.match(/(-?\d+(?:\.\d+)?)\s*(?:-|–|—|to)\s*(-?\d+(?:\.\d+)?)/i);
    if (band) {
      const minV = parseFloat(band[1]);
      const maxV = parseFloat(band[2]);
      if (num < minV) return 'LOW';
      if (num > maxV) return 'HIGH';
      return 'NORMAL';
    }
    const lt = rangeStr.match(/^(?:<|<=)\s*(-?\d+(?:\.\d+)?)/);
    if (lt && num > parseFloat(lt[1])) return 'HIGH';
    const gt = rangeStr.match(/^(?:>|>=)\s*(-?\d+(?:\.\d+)?)/);
    if (gt && num < parseFloat(gt[1])) return 'LOW';
    return 'NORMAL';
  };

  const handleOpenResult = (item: any) => {
    setSelectedItem(item);
    const panels: any[] = item.service?.panels || [];
    const existingResults: any[] = item.sample?.results || [];
    const gender = String(item.order?.patient?.gender || '').toUpperCase();
    if (panels.length > 0) {
      setPanelRows(
        panels.map((p: any) => {
          const param = p.parameter || {};
          const ranges: any[] = param.ranges || [];
          const matchedRange =
            ranges.find((r: any) => String(r.gender || '').toUpperCase() === gender) ||
            ranges.find((r: any) => ['ALL', 'ANY'].includes(String(r.gender || '').toUpperCase())) ||
            ranges[0];
          const minNormal = matchedRange?.minRange ?? matchedRange?.normalMin;
          const maxNormal = matchedRange?.maxRange ?? matchedRange?.normalMax;
          const refRange =
            matchedRange && minNormal != null && maxNormal != null
              ? `${minNormal} - ${maxNormal}`
              : '';
          const existing = existingResults.find(
            (r: any) =>
              (param.id && r.parameterId === param.id) ||
              String(r.parameterName || '').trim().toLowerCase() === String(param.name || '').trim().toLowerCase()
          );
          return {
            parameterId: param.id,
            parameterName: param.name || item.testName,
            value: existing?.value != null ? String(existing.value) : existing?.resultValue != null ? String(existing.resultValue) : '',
            unit: existing?.unit || param.unit || '',
            referenceRange: existing?.referenceRange || refRange,
            flag: (String(existing?.flag || '').startsWith('CRITICAL') ? 'CRITICAL' : existing?.flag || 'NORMAL') as 'NORMAL' | 'LOW' | 'HIGH' | 'CRITICAL',
          };
        })
      );
    } else {
      const existing = existingResults[0];
      setPanelRows([]);
      setParamName(existing?.parameterName || item.testName || 'Complete Blood Count');
      setParamVal(existing?.value != null ? String(existing.value) : existing?.resultValue != null ? String(existing.resultValue) : '');
      setParamUnit(existing?.unit || 'g/dL');
      setParamRange(existing?.referenceRange || '13.0 - 17.0');
      setParamFlag((String(existing?.flag || '').startsWith('CRITICAL') ? 'CRITICAL' : existing?.flag || 'NORMAL') as 'NORMAL' | 'LOW' | 'HIGH' | 'CRITICAL');
    }
    setIsResultOpen(true);
  };

  const handleEnterResult = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedItem?.sample || isSubmittingResult) return;

    const payload =
      panelRows.length > 0
        ? panelRows.filter((r) => r.value.trim() !== '')
        : [
            {
              parameterName: paramName,
              value: paramVal,
              unit: paramUnit,
              referenceRange: paramRange,
              flag: paramFlag,
            },
          ];
    if (payload.length === 0) return;

    setIsSubmittingResult(true);
    setFeedback(null);
    try {
      await laboratoryApi.enterResults(selectedItem.sample.id, payload);
      const targetId = selectedItem.id;
      const sampleId = selectedItem.sample.id;
      const hasCriticalRow = payload.some((row) => String(row.flag || '').startsWith('CRITICAL'));
      setItems((prev) =>
        activeTab === 'IN_PROCESS'
          ? prev.filter((w) => w.id !== targetId)
          : prev.map((w) =>
              w.id === targetId
                ? {
                    ...w,
                    sample: {
                      ...w.sample,
                      id: sampleId,
                      status: hasCriticalRow ? 'CRITICAL' : 'TESTED',
                    },
                  }
                : w
            )
      );
      setIsResultOpen(false);
      setIsSubmittingResult(false);
      setFeedback({
        type: 'success',
        text: `Result saved for ${selectedItem.testName} (${selectedItem.sample.sampleId}). Ready for validation.`,
        nextTab: activeTab === 'IN_PROCESS' ? 'TO_VALIDATE' : undefined,
      });
      invalidateClientGetCache('/laboratory');
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('hms:refresh-badges'));
      }
      void loadWorklist(true);
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Result entry failed' });
    } finally {
      setIsSubmittingResult(false);
    }
  };

  const handleAckCritical = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ackTargetItem || isAcking) return;
    const pending = (ackTargetItem.criticalResults || []).filter((c: any) => c.status === 'PENDING');
    if (pending.length === 0) return;

    setIsAcking(true);
    setFeedback(null);
    try {
      for (const cr of pending) {
        await laboratoryApi.acknowledgeCritical(cr.id, {
          method: ackMethod,
          actionTaken: ackNotes.trim() || 'Notified treating clinician',
          notes: ackNotes.trim() || 'Notified treating clinician',
        });
      }
      const ackedOrderItemId = ackTargetItem.id;
      setItems((prev) =>
        prev.map((w) =>
          w.id === ackedOrderItemId
            ? {
                ...w,
                criticalResults: (w.criticalResults || []).map((c: any) => ({ ...c, status: 'ACKNOWLEDGED' })),
              }
            : w
        )
      );
      if (selectedItem?.id === ackedOrderItemId) {
        setSelectedItem((prev: any) =>
          prev
            ? {
                ...prev,
                criticalResults: (prev.criticalResults || []).map((c: any) => ({ ...c, status: 'ACKNOWLEDGED' })),
              }
            : prev
        );
      }
      setAckTargetItem(null);
      setFeedback({
        type: 'success',
        text: `Critical panic result acknowledged for ${ackTargetItem.testName}. Ready for validation.`,
      });
      invalidateClientGetCache('/laboratory');
      invalidateClientGetCache('/platform/sidebar-badges');
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('hms:refresh-badges'));
      }
      await loadWorklist(true, true);
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Failed to acknowledge critical alert' });
    } finally {
      setIsAcking(false);
    }
  };

  const handleValidate = async (sampleId: string) => {
    if (validatingId === sampleId) return;
    setValidatingId(sampleId);
    setFeedback(null);
    try {
      const res: any = await laboratoryApi.validateSample(sampleId);
      setItems((prev) =>
        activeTab === 'TO_VALIDATE' || activeTab === 'CRITICAL'
          ? prev.filter((w) => w.sample?.id !== sampleId)
          : prev.map((w) =>
              w.sample?.id === sampleId
                ? { ...w, status: 'COMPLETED', sample: { ...w.sample, status: 'VERIFIED' } }
                : w
            )
      );
      setFeedback({
        type: 'success',
        text: res?.alreadyVerified
          ? 'Laboratory report was already validated.'
          : 'Laboratory report validated & authorized.',
        nextTab: activeTab === 'TO_VALIDATE' || activeTab === 'CRITICAL' ? 'COMPLETED' : undefined,
      });
      invalidateClientGetCache('/laboratory');
      invalidateClientGetCache('/platform/sidebar-badges');
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('hms:refresh-badges'));
      }
      await loadWorklist(true, true);
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Validation failed' });
    } finally {
      setValidatingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4">
        <div>
          <div className="flex items-center space-x-2">
            <FlaskConical className="w-6 h-6 text-info" />
            <h1 className="text-2xl font-bold text-text tracking-tight">Laboratory Worklist</h1>
          </div>
          <p className="text-text-muted mt-1">Unified view of lab orders, specimen collection, results, and validation.</p>
        </div>
        <AutoSyncBadge
          lastUpdated={lastUpdated}
          refreshing={loading || refreshing || isSearchPending}
          onRefresh={() => void loadWorklist(false, true)}
          intervalSeconds={10}
        />
      </div>

      {feedback && (
        <div
          role="status"
          className={`p-3 rounded-xl border text-sm flex items-center justify-between gap-3 ${
            feedback.type === 'error'
              ? 'bg-critical-bg border-critical-border text-critical-text'
              : 'bg-stable-bg border-stable-border text-stable-text'
          }`}
        >
          <span>{feedback.text}</span>
          <div className="flex items-center gap-3 shrink-0">
            {feedback.nextTab && (
              <button
                type="button"
                onClick={() => handleTabChange(feedback.nextTab!)}
                className="text-xs font-semibold underline cursor-pointer"
              >
                View Tab &rarr;
              </button>
            )}
            <button
              type="button"
              onClick={() => setFeedback(null)}
              className="text-xs font-semibold underline cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      <div className="flex space-x-1 border-b border-border">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            onClick={() => handleTabChange(tab.id)}
            className={`px-4 py-2.5 text-sm font-semibold transition-colors border-b-2 ${
              activeTab === tab.id
                ? 'border-brand text-brand bg-surface'
                : 'border-transparent text-text-muted hover:text-text hover:bg-surface-subtle'
            }`}
          >
            {tab.label}
            {typeof tabCounts[tab.id] === 'number' && (
              <span className="ml-1.5 text-[11px] font-mono px-1.5 py-0.5 rounded bg-surface-subtle text-text-muted">
                {tabCounts[tab.id]}
              </span>
            )}
          </button>
        ))}
      </div>

      <div className="bg-surface border border-border rounded-xl shadow-sm overflow-hidden flex flex-col">
        <div className="p-4 border-b border-border bg-surface-subtle/60 flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="flex flex-col sm:flex-row items-center gap-3 w-full sm:w-auto">
            <div className="relative w-full sm:w-80">
              <Input
                placeholder="Search by Test, Patient, or MRN..."
                leftAdornment={<Search className="w-4 h-4" />}
                value={search}
                onChange={(e) => {
                  const val = e.target.value;
                  setSearch(val);
                  setPage(1);
                  if (val.trim() === '') {
                    setDebouncedSearch('');
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    setPage(1);
                    setDebouncedSearch(search.trim());
                  }
                }}
                className="w-full bg-surface pr-8"
              />
              {search && (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => {
                    setSearch('');
                    setDebouncedSearch('');
                    setPage(1);
                  }}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-text-muted hover:text-text cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
            <Select 
              value={priority}
              onChange={(e) => {
                setPriority(e.target.value);
                setPage(1);
              }}
              className="w-full sm:w-32 bg-surface px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand"
            >
              <option value="">All Priorities</option>
              <option value="ROUTINE">Routine</option>
              <option value="URGENT">Urgent</option>
              <option value="STAT">STAT</option>
            </Select>
          </div>
          <div className="flex items-center gap-2 text-sm text-text-muted">
            {(loading || isSearchPending) && (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-brand">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                {debouncedSearch || search.trim() ? 'Searching...' : 'Loading...'}
              </span>
            )}
            <span>
              Showing {meta.total > 0 ? (page - 1) * limit + 1 : 0} - {Math.min(page * limit, meta.total || 0)} of {meta.total || 0}
            </span>
          </div>
        </div>

        <div className="overflow-x-auto min-h-[400px]">
          <table className="w-full text-left text-sm text-text-muted">
            <thead className="bg-surface-subtle border-b border-border text-text-muted uppercase text-xs font-semibold">
              <tr>
                <th className="px-5 py-3.5">Ordered At / Priority</th>
                <th className="px-5 py-3.5">Patient Details</th>
                <th className="px-5 py-3.5">Investigation Test</th>
                <th className="px-5 py-3.5">Sample ID / Status</th>
                <th className="px-5 py-3.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {loading || isSearchPending ? (
                <tr>
                  <td colSpan={5} className="px-5 py-8 text-center text-sm text-text-muted">
                    <span className="inline-flex items-center justify-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin text-brand" />
                      {search.trim() ? `Searching for "${search.trim()}"...` : 'Loading laboratory orders...'}
                    </span>
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-5 py-8 text-center text-sm text-text-muted">No items found for this tab.</td>
                </tr>
              ) : (
                items.map((item) => {
                  const sample = item.sample;
                  const isStat = item.order?.priority === 'STAT';
                  const status = sample ? sample.status : 'ORDERED';
                  
                  return (
                    <tr key={item.id} className="hover:bg-surface-subtle/60 transition-colors">
                      <td className="px-5 py-3.5 align-top">
                        <div className="text-text font-medium">
                          {formatDateTimeIN(item.orderedAt || item.order?.createdAt)}
                        </div>
                        {isStat && (
                          <div className="mt-1 inline-flex items-center text-[10px] font-bold px-1.5 py-0.5 rounded bg-critical-bg text-critical border border-critical-border">
                            <AlertCircle className="w-3 h-3 mr-1" /> STAT
                          </div>
                        )}
                      </td>
                      <td className="px-5 py-3.5 align-top">
                        <div className="font-semibold text-text">
                          {item.order?.patient?.firstName} {item.order?.patient?.lastName}
                        </div>
                        <div className="text-xs text-text-muted font-mono mt-0.5">
                          MRN: {item.order?.patient?.mrn}
                        </div>
                        <div className="text-[10px] text-text-muted mt-0.5">
                          Dept: {item.order?.department?.name || 'General'}
                        </div>
                      </td>
                      <td className="px-5 py-3.5 align-top">
                        <div className="font-bold text-text">{item.testName}</div>
                        <div className="text-xs text-text-muted font-mono">{item.testCode}</div>
                      </td>
                      <td className="px-5 py-3.5 align-top">
                        {sample ? (
                          <div className="mb-1">
                            <span className="font-mono font-bold text-text text-xs bg-surface-subtle border border-border px-1.5 py-0.5 rounded flex items-center w-max gap-1">
                              {sample.barcode || sample.sampleId}
                            </span>
                          </div>
                        ) : (
                          <span className="text-xs text-text-muted italic block mb-1">Not yet collected</span>
                        )}
                        <Badge
                          variant={
                            status === 'VERIFIED'
                              ? 'stable'
                              : status === 'CRITICAL'
                              ? 'critical'
                              : 'info'
                          }
                          size="sm"
                        >
                          {formatStatusLabel(status)}
                        </Badge>
                      </td>
                      <td className="px-5 py-3.5 align-top text-right space-x-2 space-y-2">
                        {(!sample || status === 'REJECTED') && can('laboratory.samples.collect') && (
                          <Button size="sm" onClick={() => handleOpenCollect(item)}>
                            {status === 'REJECTED' ? 'Re-collect Sample' : 'Collect Sample'}
                          </Button>
                        )}
                        {sample && status !== 'VERIFIED' && status !== 'REJECTED' && (() => {
                          const pendingCriticals = (item.criticalResults || []).filter((c: any) => c.status === 'PENDING');
                          return (
                            <>
                              {pendingCriticals.length > 0 && (can('laboratory.results.enter') || can('laboratory.validate')) && (
                                <Button
                                  size="sm"
                                  variant="destructive"
                                  onClick={() => {
                                    setAckMethod('PHONE');
                                    setAckNotes('Notified treating clinician and documented panic value');
                                    setAckTargetItem(item);
                                  }}
                                >
                                  Ack Critical
                                </Button>
                              )}
                              {can('laboratory.results.enter') && (
                                <Button size="sm" variant="secondary" onClick={() => handleOpenResult(item)}>
                                  Enter Result
                                </Button>
                              )}
                              {sample.results?.length > 0 && can('laboratory.validate') && (
                                <Button
                                  size="sm"
                                  isLoading={validatingId === sample.id}
                                  disabled={validatingId !== null || pendingCriticals.length > 0}
                                  title={pendingCriticals.length > 0 ? 'Acknowledge critical panic alert before validating' : undefined}
                                  onClick={() => handleValidate(sample.id)}
                                >
                                  {validatingId === sample.id ? 'Validating...' : 'Validate'}
                                </Button>
                              )}
                            </>
                          );
                        })()}
                        {sample && (status === 'VERIFIED' || status === 'CRITICAL' || status === 'TESTED') && (
                          <button
                            type="button"
                            onClick={() => setViewingReportItem(item)}
                            className="inline-flex justify-center items-center text-xs font-semibold px-3 py-1.5 rounded-lg border border-border text-text hover:bg-surface-subtle transition-colors shadow-sm bg-surface cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5 mr-1" />
                            View Report
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Controls */}
        <div className="p-3 border-t border-border bg-surface flex justify-between items-center">
          <Button 
            variant="outline" 
            size="sm" 
            disabled={page <= 1} 
            onClick={() => setPage(p => Math.max(1, p - 1))}
          >
            <ChevronLeft className="w-4 h-4 mr-1" /> Prev
          </Button>
          <span className="text-sm text-text-muted font-medium">Page {page} of {meta.totalPages || 1}</span>
          <Button 
            variant="outline" 
            size="sm" 
            disabled={page >= (meta.totalPages || 1)} 
            onClick={() => setPage(p => Math.min(meta.totalPages || 1, p + 1))}
          >
            Next <ChevronRight className="w-4 h-4 ml-1" />
          </Button>
        </div>
      </div>

      {/* Collect Sample Modal */}
      <Dialog isOpen={isCollectOpen} onClose={() => setIsCollectOpen(false)} title="Collect Specimen Sample">
        <form onSubmit={handleCollect} className="space-y-4">
          <div className="p-3 bg-surface-subtle border border-border rounded-lg text-sm space-y-1">
            <div className="font-semibold text-text">{selectedItem?.testName}</div>
            <div className="text-text-muted">
              Patient: {selectedItem?.order?.patient?.firstName} {selectedItem?.order?.patient?.lastName}
            </div>
          </div>

          <div>
            <label className="block text-sm font-semibold text-text mb-1.5">Specimen Tube / Type *</label>
            <Select
              className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-surface focus:outline-none focus:ring-2 focus:ring-brand"
              value={specimenType}
              onChange={(e) => setSpecimenType(e.target.value)}
            >
              <option value="Whole Blood (EDTA)">Whole Blood (EDTA - Purple Top)</option>
              <option value="Serum (SST)">Serum (SST - Gold Top)</option>
              <option value="Plasma (Sodium Citrate)">Plasma (Sodium Citrate - Blue Top)</option>
              <option value="Midstream Urine">Midstream Urine (Sterile Cup)</option>
              <option value="Swab Specimen">Viral / Bacterial Swab</option>
            </Select>
          </div>

          <div className="flex justify-end space-x-3 pt-3 border-t border-border">
            <Button variant="secondary" type="button" onClick={() => setIsCollectOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={isCollecting}>
              {isCollecting ? 'Accessioning...' : 'Assign Barcode & Collect'}
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Enter Result Modal */}
      <Dialog isOpen={isResultOpen} onClose={() => setIsResultOpen(false)} title="Enter Test Parameter Result">
        <form onSubmit={handleEnterResult} className="space-y-4">
          {selectedItem && (selectedItem.criticalResults || []).some((c: any) => c.status === 'PENDING') && (
            <div className="p-3 rounded-lg border border-danger/30 bg-danger/10 flex items-center justify-between gap-3">
              <div className="text-xs text-danger font-semibold">
                Pending critical panic alert must be acknowledged before validation.
              </div>
              <Button
                type="button"
                size="sm"
                variant="destructive"
                onClick={() => {
                  setAckMethod('PHONE');
                  setAckNotes('Notified treating clinician and documented panic value');
                  setAckTargetItem(selectedItem);
                }}
              >
                Ack Critical
              </Button>
            </div>
          )}
          {panelRows.length > 0 ? (
            <div className="space-y-3 max-h-[60vh] overflow-y-auto pr-1">
              {panelRows.map((row, idx) => (
                <div key={row.parameterId || idx} className="grid grid-cols-12 gap-2 items-end p-2.5 rounded-lg border border-border bg-surface-subtle/40">
                  <div className="col-span-4">
                    <label className="block text-[11px] font-semibold text-text mb-1">{row.parameterName}</label>
                    <Input
                      value={row.value}
                      placeholder="Value"
                      onChange={(e) => {
                        const nextVal = e.target.value;
                        setPanelRows((prev) =>
                          prev.map((r, i) =>
                            i === idx
                              ? { ...r, value: nextVal, flag: computeAutoFlag(nextVal, r.referenceRange) }
                              : r
                          )
                        );
                      }}
                    />
                  </div>
                  <div className="col-span-2">
                    <label className="block text-[11px] text-text-muted mb-1">Unit</label>
                    <Input
                      value={row.unit}
                      onChange={(e) =>
                        setPanelRows((prev) => prev.map((r, i) => (i === idx ? { ...r, unit: e.target.value } : r)))
                      }
                    />
                  </div>
                  <div className="col-span-3">
                    <label className="block text-[11px] text-text-muted mb-1">Range</label>
                    <Input
                      value={row.referenceRange}
                      onChange={(e) => {
                        const nextRange = e.target.value;
                        setPanelRows((prev) =>
                          prev.map((r, i) =>
                            i === idx
                              ? { ...r, referenceRange: nextRange, flag: computeAutoFlag(r.value, nextRange) }
                              : r
                          )
                        );
                      }}
                    />
                  </div>
                  <div className="col-span-3">
                    <label className="block text-[11px] text-text-muted mb-1">Flag</label>
                    <Select
                      className="w-full px-2 py-2 border border-border rounded-lg text-xs bg-surface"
                      value={row.flag}
                      onChange={(e: any) =>
                        setPanelRows((prev) => prev.map((r, i) => (i === idx ? { ...r, flag: e.target.value } : r)))
                      }
                    >
                      <option value="NORMAL">Normal</option>
                      <option value="LOW">Low</option>
                      <option value="HIGH">High</option>
                      <option value="CRITICAL">Critical</option>
                    </Select>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <>
              <div>
                <label className="block text-sm font-semibold text-text mb-1.5">Parameter Name *</label>
                <Input value={paramName} onChange={(e) => setParamName(e.target.value)} required />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-semibold text-text mb-1.5">Observed Value *</label>
                  <Input
                    value={paramVal}
                    onChange={(e) => {
                      const nextVal = e.target.value;
                      setParamVal(nextVal);
                      setParamFlag(computeAutoFlag(nextVal, paramRange));
                    }}
                    required
                  />
                </div>
                <div>
                  <label className="block text-sm font-semibold text-text mb-1.5">Unit</label>
                  <Input value={paramUnit} onChange={(e) => setParamUnit(e.target.value)} />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-semibold text-text mb-1.5">Reference Range</label>
                  <Input
                    value={paramRange}
                    onChange={(e) => {
                      const nextRange = e.target.value;
                      setParamRange(nextRange);
                      setParamFlag(computeAutoFlag(paramVal, nextRange));
                    }}
                  />
                </div>
                <div>
                  <label className="block text-sm font-semibold text-text mb-1.5">Flag</label>
                  <Select
                    className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-surface focus:outline-none focus:ring-2 focus:ring-brand"
                    value={paramFlag}
                    onChange={(e: any) => setParamFlag(e.target.value)}
                  >
                    <option value="NORMAL">Normal</option>
                    <option value="LOW">Low</option>
                    <option value="HIGH">High</option>
                    <option value="CRITICAL">Critical / Panic Value</option>
                  </Select>
                </div>
              </div>
            </>
          )}

          <div className="flex justify-end space-x-3 pt-4 border-t border-border mt-2">
            <Button variant="secondary" type="button" onClick={() => setIsResultOpen(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={isSubmittingResult || (panelRows.length > 0 ? !panelRows.some((r) => r.value.trim()) : !paramVal)}
            >
              {isSubmittingResult ? 'Saving...' : 'Save Result'}
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Visible Lab Report Modal */}
      <Dialog
        isOpen={Boolean(viewingReportItem)}
        onClose={() => setViewingReportItem(null)}
        maxWidth="2xl"
        title="Laboratory Diagnostic Report"
        description={
          viewingReportItem
            ? `${viewingReportItem.testName || viewingReportItem.testCode} · Sample ${viewingReportItem.sample?.sampleId || viewingReportItem.sample?.barcode || ''}`
            : ''
        }
      >
        {viewingReportItem && (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-2 gap-2 p-3 rounded-lg bg-surface-subtle border border-border">
              <div>
                <span className="text-text-muted">Patient:</span>{' '}
                <strong className="text-text">
                  {viewingReportItem.order?.patient?.firstName} {viewingReportItem.order?.patient?.lastName}
                </strong>
              </div>
              <div>
                <span className="text-text-muted">MRN:</span>{' '}
                <strong className="text-text font-mono">{viewingReportItem.order?.patient?.mrn || '-'}</strong>
              </div>
              <div>
                <span className="text-text-muted">Sample ID:</span>{' '}
                <strong className="text-text font-mono">
                  {viewingReportItem.sample?.sampleId || viewingReportItem.sample?.barcode || '-'}
                </strong>
              </div>
              <div>
                <span className="text-text-muted">Status:</span>{' '}
                <Badge variant="stable">{viewingReportItem.sample?.status || 'VERIFIED'}</Badge>
              </div>
            </div>

            <div className="border border-border rounded-lg overflow-hidden">
              <table className="w-full text-left border-collapse">
                <thead className="bg-surface-subtle text-text-muted uppercase text-[11px]">
                  <tr>
                    <th className="px-3 py-2">Parameter</th>
                    <th className="px-3 py-2">Result</th>
                    <th className="px-3 py-2">Unit</th>
                    <th className="px-3 py-2">Reference Range</th>
                    <th className="px-3 py-2">Flag</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {(viewingReportItem.sample?.results || []).length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-3 py-4 text-center text-text-muted">
                        No parameter values recorded.
                      </td>
                    </tr>
                  ) : (
                    (viewingReportItem.sample?.results || []).map((r: any, idx: number) => (
                      <tr key={r.id || idx}>
                        <td className="px-3 py-2 font-medium text-text">{r.parameterName}</td>
                        <td className="px-3 py-2 font-semibold text-text tabular-nums">{r.value}</td>
                        <td className="px-3 py-2 text-text-muted">{r.unit || '-'}</td>
                        <td className="px-3 py-2 text-text-muted">{r.referenceRange || '-'}</td>
                        <td className="px-3 py-2">
                          <Badge variant={r.flag === 'CRITICAL' ? 'critical' : r.flag === 'NORMAL' ? 'stable' : 'warning'}>
                            {r.flag || 'NORMAL'}
                          </Badge>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-border">
              {viewingReportItem.sample?.status !== 'VERIFIED' && (
                <p className="text-xs font-medium text-warning-text bg-warning-bg border border-warning-border px-2.5 py-1.5 rounded">
                  Pending Pathologist Verification — Final print &amp; PDF download are locked until status is VERIFIED.
                </p>
              )}
              <div className="flex justify-end gap-2 ml-auto">
                <Button variant="secondary" type="button" onClick={() => setViewingReportItem(null)}>
                  Close
                </Button>
                <Button
                  variant="outline"
                  type="button"
                  disabled={viewingReportItem.sample?.status !== 'VERIFIED'}
                  onClick={() => {
                    const opened = openLabReportPrintWindow(viewingReportItem, hospitalName);
                    if (!opened) {
                      setFeedback({
                        type: 'error',
                        text: 'Popup blocked. Please allow popups to open the print preview.',
                      });
                    }
                  }}
                >
                  <Printer className="w-3.5 h-3.5 mr-1.5" />
                  Print Report
                </Button>
                <Button
                  type="button"
                  disabled={viewingReportItem.sample?.status !== 'VERIFIED' || downloadingReportId === viewingReportItem.sample?.id}
                  onClick={async () => {
                  const sampleId = viewingReportItem.sample?.id;
                  if (!sampleId) return;
                  setDownloadingReportId(sampleId);
                  try {
                    const out = await laboratoryApi.downloadReportPdf(
                      sampleId,
                      `LabReport-${viewingReportItem.sample.sampleId || sampleId}.pdf`
                    );
                    if (out) {
                      const kb = (out.sizeBytes / 1024).toFixed(1);
                      setFeedback({
                        type: 'success',
                        text: out.previewOpened
                          ? `Opened lab report preview: ${out.filename} (${kb} KB).`
                          : `Downloaded lab report: ${out.filename} (${kb} KB).`,
                      });
                    }
                  } catch (err: any) {
                    setFeedback({
                      type: 'error',
                      text: err?.message || 'Failed to download laboratory report PDF',
                    });
                  } finally {
                    setDownloadingReportId(null);
                  }
                }}
              >
                <Download className="w-3.5 h-3.5 mr-1.5" />
                {downloadingReportId === viewingReportItem.sample?.id ? 'Generating PDF...' : 'Download PDF'}
              </Button>
              </div>
            </div>
          </div>
        )}
      </Dialog>

      {/* Acknowledge Critical Panic Value Modal */}
      <Dialog
        isOpen={Boolean(ackTargetItem)}
        onClose={() => setAckTargetItem(null)}
        title="Acknowledge Critical Panic Result"
      >
        {ackTargetItem && (
          <form onSubmit={handleAckCritical} className="space-y-4">
            <div className="p-3 rounded-lg border border-danger/30 bg-danger/10 text-xs text-text space-y-1">
              <div className="font-semibold text-danger">
                {ackTargetItem.order?.patient?.firstName} {ackTargetItem.order?.patient?.lastName} ({ackTargetItem.order?.patient?.mrn})
              </div>
              <div>Test: <strong>{ackTargetItem.testName}</strong> · Sample: {ackTargetItem.sample?.sampleId}</div>
              {(ackTargetItem.criticalResults || [])
                .filter((c: any) => c.status === 'PENDING')
                .map((c: any) => (
                  <div key={c.id} className="text-danger font-medium">
                    • {c.resultValue}
                  </div>
                ))}
            </div>
            <div>
              <label className="block text-sm font-semibold text-text mb-1.5">Communication Method *</label>
              <Select
                value={ackMethod}
                onChange={(e: any) => setAckMethod(e.target.value)}
                className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-surface"
              >
                <option value="PHONE">Phone Call to Treating Clinician</option>
                <option value="IN_PERSON">In-Person Handover</option>
                <option value="PORTAL">Electronic / Portal Alert</option>
              </Select>
            </div>
            <div>
              <label className="block text-sm font-semibold text-text mb-1.5">Clinical Action Taken *</label>
              <Input
                value={ackNotes}
                onChange={(e) => setAckNotes(e.target.value)}
                placeholder="e.g. Informed Dr. Sharma immediately; repeat sample advised"
                required
              />
            </div>
            <div className="flex justify-end gap-2 pt-3 border-t border-border">
              <Button type="button" variant="secondary" onClick={() => setAckTargetItem(null)}>
                Cancel
              </Button>
              <Button type="submit" variant="destructive" disabled={isAcking}>
                {isAcking ? 'Acknowledging...' : 'Confirm Acknowledgement'}
              </Button>
            </div>
          </form>
        )}
      </Dialog>
    </div>
  );
}
