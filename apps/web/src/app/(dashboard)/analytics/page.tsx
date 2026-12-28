'use client';

import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import {
  Button,
  Badge,
  Skeleton,
  DateInput,
  ErrorState,
  Select,
} from '@enterprise-hms/ui';
import {
  BarChart3,
  TrendingUp,
  Download,
  Calendar,
  Users,
  Bed,
  Clock,
  IndianRupee,
  AlertTriangle,
  FileSpreadsheet,
  CheckCircle2,
  RefreshCw,
  Printer,
  SlidersHorizontal,
  Play,
  Trash2,
  Plus,
  Activity,
  Package,
  Building2,
} from 'lucide-react';
import { analyticsApi, branchesApi, departmentsApi } from '@/lib/api';

type AnalyticsTab =
  | 'executive'
  | 'financial'
  | 'clinical'
  | 'diagnostics'
  | 'operations'
  | 'forecasts'
  | 'builder'
  | 'schedules';

import { formatDateIN } from '@/lib/dateFormat';

function toIstDateStr(d: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

export default function AnalyticsDashboardPage() {
  const fmtInr = (val: unknown) =>
    Number(val || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const [activeTab, setActiveTab] = useState<AnalyticsTab>('executive');
  const [fromDate, setFromDate] = useState<string>('');
  const [toDate, setToDate] = useState<string>('');
  const [branchId, setBranchId] = useState<string>('');
  const [branches, setBranches] = useState<Array<{ id: string; name: string }>>([]);
  const [departmentId, setDepartmentId] = useState<string>('');
  const [granularity, setGranularity] = useState<string>('daily');
  const [departments, setDepartments] = useState<Array<{ id: string; name: string }>>([]);

  const [executive, setExecutive] = useState<any>(null);
  const [financial, setFinancial] = useState<any>(null);
  const [patientData, setPatientData] = useState<any>(null);
  const [opdData, setOpdData] = useState<any>(null);
  const [ipdData, setIpdData] = useState<any>(null);
  const [clinicalQuality, setClinicalQuality] = useState<any>(null);
  const [diagnostics, setDiagnostics] = useState<any>(null);
  const [specialized, setSpecialized] = useState<any>(null);
  const [invProc, setInvProc] = useState<any>(null);
  const [hrAssets, setHrAssets] = useState<any>(null);
  const [trends, setTrends] = useState<any[]>([]);
  const [forecasts, setForecasts] = useState<any>(null);

  // Custom Report Builder state
  const [registry, setRegistry] = useState<Record<string, Array<{ key: string; label: string; type: string }>>>({});
  const [savedReports, setSavedReports] = useState<any[]>([]);
  const [builderCategory, setBuilderCategory] = useState<string>('BILLING');
  const [builderFields, setBuilderFields] = useState<string[]>(['billNumber', 'billType', 'status', 'grossTotal', 'paidAmount']);
  const [builderName, setBuilderName] = useState<string>('');
  const [builderResult, setBuilderResult] = useState<any>(null);
  const [builderError, setBuilderError] = useState<string | null>(null);
  const [builderRunning, setBuilderRunning] = useState(false);

  // Scheduled Reports state
  const [schedules, setSchedules] = useState<any[]>([]);
  const [schedName, setSchedName] = useState<string>('');
  const [schedType, setSchedType] = useState<string>('EXECUTIVE_SUMMARY');
  const [schedFreq, setSchedFreq] = useState<string>('WEEKLY');
  const [schedFormat, setSchedFormat] = useState<string>('pdf');
  const [schedEmail, setSchedEmail] = useState<string>('');
  const [schedError, setSchedError] = useState<string | null>(null);
  const [schedMessage, setSchedMessage] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filterWarning, setFilterWarning] = useState<string | null>(null);

  // Export Modal State
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [exportReportType, setExportReportType] = useState('EXECUTIVE_SUMMARY');
  const [exportFormat, setExportFormat] = useState('pdf');
  const [exportAsync, setExportAsync] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportSuccess, setExportSuccess] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  useEffect(() => {
    branchesApi
      .getAllowedBranches()
      .then((r) => {
        if (Array.isArray(r?.data)) setBranches(r.data);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    departmentsApi
      .getDepartments({ ...(branchId ? { branchId } : {}) })
      .then((r) => {
        if (Array.isArray(r?.data)) {
          setDepartments(r.data.map((d: any) => ({ id: d.id, name: d.name })));
        }
      })
      .catch(() => {});
  }, [branchId]);

  const loadData = useCallback(async () => {
    if (fromDate && toDate && /^\d{4}-\d{2}-\d{2}$/.test(fromDate) && /^\d{4}-\d{2}-\d{2}$/.test(toDate) && fromDate > toDate) {
      setFilterWarning('Start date ("From Date") cannot be after end date ("To Date"). Please adjust the date range.');
      setLoading(false);
      return;
    }
    setFilterWarning(null);
    try {
      setLoading(true);
      setError(null);
      const filterParams = {
        ...(fromDate ? { from: fromDate } : {}),
        ...(toDate ? { to: toDate } : {}),
        ...(branchId ? { branchId } : {}),
        ...(departmentId ? { departmentId } : {}),
      };

      const tasks: Promise<any>[] = [];
      const tabErrors: string[] = [];
      const captureTabError = (label: string) => (err: any) => {
        tabErrors.push(`${label}: ${err?.message || 'failed to load'}`);
      };

      if (activeTab === 'executive') {
        tasks.push(
          analyticsApi.getExecutive(filterParams).then((r) => {
            setExecutive(r.data);
          }),
          analyticsApi
            .getTrends(14, {
              ...(branchId ? { branchId } : {}),
              ...(departmentId ? { departmentId } : {}),
            })
            .then((r) => setTrends(r.data || []))
            .catch(captureTabError('Trends'))
        );
      } else if (activeTab === 'financial') {
        tasks.push(
          analyticsApi.getFinancial({ ...filterParams, granularity }).then((r) => setFinancial(r.data))
        );
      } else if (activeTab === 'clinical') {
        tasks.push(
          analyticsApi.getPatients(filterParams).then((r) => setPatientData(r.data)).catch(captureTabError('Patients')),
          analyticsApi.getOpd(filterParams).then((r) => setOpdData(r.data)).catch(captureTabError('OPD')),
          analyticsApi.getIpd(filterParams).then((r) => setIpdData(r.data)).catch(captureTabError('IPD')),
          analyticsApi.getClinicalQuality(filterParams).then((r) => setClinicalQuality(r.data)).catch(captureTabError('Clinical Quality'))
        );
      } else if (activeTab === 'diagnostics') {
        tasks.push(
          analyticsApi.getDiagnosticsDetailed(filterParams).then((r) => setDiagnostics(r.data)),
          analyticsApi.getClinicalQuality(filterParams).then((r) => setClinicalQuality(r.data)).catch(captureTabError('Clinical Quality')),
          analyticsApi.getSpecializedDepartments(filterParams).then((r) => setSpecialized(r.data)).catch(captureTabError('Specialized Depts'))
        );
      } else if (activeTab === 'operations') {
        tasks.push(
          analyticsApi.getSpecializedDepartments(filterParams).then((r) => setSpecialized(r.data)).catch(captureTabError('Specialized Depts')),
          analyticsApi.getInventoryProcurement(filterParams).then((r) => setInvProc(r.data)).catch(captureTabError('Inventory')),
          analyticsApi.getHrAssets(filterParams).then((r) => setHrAssets(r.data)).catch(captureTabError('HR & Assets'))
        );
      } else if (activeTab === 'forecasts') {
        tasks.push(
          analyticsApi.getForecasts(14, 7).then((r) => setForecasts(r.data)),
          analyticsApi
            .getTrends(14, {
              ...(branchId ? { branchId } : {}),
              ...(departmentId ? { departmentId } : {}),
            })
            .then((r) => setTrends(r.data || []))
            .catch(captureTabError('Trends'))
        );
      } else if (activeTab === 'builder') {
        tasks.push(
          analyticsApi.getCustomReportRegistry().then((r) => setRegistry(r.data || {})).catch(captureTabError('Report Registry')),
          analyticsApi.listCustomReports().then((r) => setSavedReports(r.data || [])).catch(captureTabError('Saved Reports'))
        );
      } else if (activeTab === 'schedules') {
        tasks.push(
          analyticsApi.listSchedules().then((r) => setSchedules(r.data || []))
        );
      }

      await Promise.all(tasks);
      if (tabErrors.length > 0) {
        setError(tabErrors.join(' · '));
      }
    } catch (err: any) {
      setError(err.message || 'Failed to load hospital analytics');
    } finally {
      setLoading(false);
    }
  }, [activeTab, fromDate, toDate, branchId, departmentId, granularity]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleCategoryChange = (cat: string) => {
    setBuilderCategory(cat);
    const available = registry[cat] || [];
    setBuilderFields(available.slice(0, 4).map((f) => f.key));
    setBuilderResult(null);
  };

  const toggleBuilderField = (key: string) => {
    setBuilderFields((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  };

  const handleRunAdhocReport = async () => {
    try {
      setBuilderRunning(true);
      setBuilderError(null);
      const res = await analyticsApi.runAdhocCustomReport({
        category: builderCategory,
        fields: builderFields,
        filters: {
          ...(fromDate ? { from: fromDate } : {}),
          ...(toDate ? { to: toDate } : {}),
          ...(branchId ? { branchId } : {}),
          ...(departmentId ? { departmentId } : {}),
        },
        page: 1,
        limit: 50,
      });
      setBuilderResult(res.data);
    } catch (err: any) {
      setBuilderError(err.message || 'Failed to run custom report');
    } finally {
      setBuilderRunning(false);
    }
  };

  const handleSaveReport = async () => {
    if (!builderName.trim()) {
      setBuilderError('Enter a report name to save');
      return;
    }
    try {
      setBuilderError(null);
      await analyticsApi.createCustomReport({
        name: builderName.trim(),
        category: builderCategory,
        fields: builderFields,
        filters: {
          ...(fromDate ? { from: fromDate } : {}),
          ...(toDate ? { to: toDate } : {}),
        },
        isShared: true,
      });
      setBuilderName('');
      const savedRes = await analyticsApi.listCustomReports();
      setSavedReports(savedRes.data || []);
    } catch (err: any) {
      setBuilderError(err.message || 'Failed to save custom report');
    }
  };

  const handleRunSavedReport = async (id: string) => {
    try {
      setBuilderRunning(true);
      setBuilderError(null);
      const res = await analyticsApi.runSavedReport(id, { page: 1, limit: 50 });
      setBuilderResult(res.data);
    } catch (err: any) {
      setBuilderError(err.message || 'Failed to execute saved report');
    } finally {
      setBuilderRunning(false);
    }
  };

  const handleDeleteSavedReport = async (id: string) => {
    try {
      await analyticsApi.deleteCustomReport(id);
      setSavedReports((prev) => prev.filter((r) => r.id !== id));
    } catch (err: any) {
      setBuilderError(err.message || 'Failed to delete saved report');
    }
  };

  const handleCreateSchedule = async () => {
    try {
      setSchedError(null);
      setSchedMessage(null);
      if (!schedName.trim() || !schedEmail.trim()) {
        setSchedError('Schedule name and authorized recipient email are required');
        return;
      }
      await analyticsApi.createSchedule({
        name: schedName.trim(),
        reportType: schedType,
        frequency: schedFreq,
        format: schedFormat,
        recipientEmails: [schedEmail.trim()],
      });
      setSchedName('');
      setSchedEmail('');
      setSchedMessage('Scheduled report created');
      const res = await analyticsApi.listSchedules();
      setSchedules(res.data || []);
    } catch (err: any) {
      setSchedError(err.message || 'Failed to create scheduled report');
    }
  };

  const handleRunScheduleNow = async (id: string) => {
    try {
      setSchedError(null);
      const res = await analyticsApi.runSchedule(id);
      setSchedMessage(`Run ${res.data?.status} (Delivery: ${res.data?.deliveryStatus})`);
      const listRes = await analyticsApi.listSchedules();
      setSchedules(listRes.data || []);
    } catch (err: any) {
      setSchedError(err.message || 'Failed to run scheduled report');
    }
  };

  const handleExport = async () => {
    try {
      setExporting(true);
      setExportSuccess(null);
      setExportError(null);

      const res = await analyticsApi.exportReport({
        reportType: exportReportType,
        format: exportFormat,
        async: exportAsync,
        ...(fromDate ? { from: fromDate } : {}),
        ...(toDate ? { to: toDate } : {}),
        ...(branchId ? { branchId } : {}),
        ...(departmentId ? { departmentId } : {}),
      });

      if (exportAsync) {
        setExportSuccess(`Report queued in background worker (Job ID: ${res.data?.id})`);
      } else if (res.data?.blob) {
        const url = URL.createObjectURL(res.data.blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = res.data.filename || `${exportReportType.toLowerCase()}.${exportFormat}`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        setExportSuccess(`Exported ${exportReportType} (${exportFormat.toUpperCase()})`);
      } else if (res.data) {
        const blob = new Blob([JSON.stringify(res.data, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${exportReportType.toLowerCase()}-${Date.now()}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        setExportSuccess(`Exported ${exportReportType} (JSON)`);
      }
    } catch (err: any) {
      setExportError(err.message || 'Export failed');
    } finally {
      setExporting(false);
    }
  };

  if (loading && !executive) {
    return (
      <div className="p-6 space-y-6">
        <Skeleton className="h-10 w-64" />
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <Skeleton className="h-28" />
          <Skeleton className="h-28" />
          <Skeleton className="h-28" />
          <Skeleton className="h-28" />
        </div>
        <Skeleton className="h-96" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="p-6">
        <ErrorState message={error} onRetry={loadData} />
      </div>
    );
  }

  const hosp = executive?.hospitalOverview || {};
  const finOv = executive?.financialOverview || {};
  const opOv = executive?.operationalOverview || {};
  const invOv = executive?.inventoryOverview || {};
  const wfOv = executive?.workforceOverview || {};

  const scopeBadgeLabel = fromDate || toDate
    ? `${fromDate ? formatDateIN(fromDate) : 'Start'} – ${toDate ? formatDateIN(toDate) : 'Today'}${branchId ? ' · Branch' : ' · All Branches'}`
    : `All Time${branchId ? ' · Selected Branch' : ' · All Branches'}`;

  return (
    <div className="p-6 space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
              <BarChart3 className="w-6 h-6 text-primary" />
              Hospital Analytics, Reporting & Intelligence
            </h1>
            <Badge variant="info" size="sm">Scope: {scopeBadgeLabel}</Badge>
          </div>
          <p className="text-sm text-muted-foreground mt-1">
            Verified hospital-wide operational, clinical, financial, diagnostic, inventory, and workforce intelligence.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => window.print()}>
            <Printer className="w-4 h-4 mr-1.5" />
            Print
          </Button>
          <Button variant="outline" size="sm" onClick={loadData}>
            <RefreshCw className="w-4 h-4 mr-1.5" />
            Refresh
          </Button>
          <Button size="sm" onClick={() => setExportModalOpen(true)}>
            <Download className="w-4 h-4 mr-1.5" />
            Export Report
          </Button>
        </div>
      </div>

      {/* Filters Bar */}
      <div className="bg-card border border-border rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-medium text-muted-foreground mr-1">Quick Range:</span>
            {[
              { id: 'today', label: 'Today', days: 0 },
              { id: '7d', label: 'Last 7 Days', days: 6 },
              { id: '30d', label: 'Last 30 Days', days: 29 },
              { id: 'all', label: 'All Time', days: -1 },
            ].map((preset) => {
              const todayStr = toIstDateStr(new Date());
              const targetFrom =
                preset.days < 0
                  ? ''
                  : toIstDateStr(new Date(Date.now() - preset.days * 86400_000));
              const targetTo = preset.days < 0 ? '' : todayStr;
              const isSelected = fromDate === targetFrom && toDate === targetTo;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => {
                    setFromDate(targetFrom);
                    setToDate(targetTo);
                  }}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium border transition-colors ${
                    isSelected
                      ? 'bg-brand text-brand-foreground border-brand'
                      : 'bg-surface border-border text-text hover:bg-surface-subtle'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
          {filterWarning && (
            <span className="text-xs font-medium text-critical-text bg-critical-bg border border-critical-border px-2.5 py-1 rounded-md">
              {filterWarning}
            </span>
          )}
        </div>
        <div className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
        <div>
          <label className="text-xs font-medium text-muted-foreground block mb-1">From Date</label>
          <DateInput
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
          />
        </div>
        <div>
          <label className="text-xs font-medium text-muted-foreground block mb-1">To Date</label>
          <DateInput
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
          />
        </div>
        <div>
          <label className="text-xs font-medium text-muted-foreground block mb-1">Branch</label>
          <select
            value={branchId}
            onChange={(e) => {
              setBranchId(e.target.value);
              setDepartmentId('');
            }}
            aria-label="Filter analytics by branch"
            className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
          >
            <option value="">All Branches</option>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>{b.name}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="text-xs font-medium text-muted-foreground block mb-1">Department</label>
          <select
            value={departmentId}
            onChange={(e) => setDepartmentId(e.target.value)}
            className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
          >
            <option value="">All Departments</option>
            {departments.map((d) => (
              <option key={d.id} value={d.id}>{d.name}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="text-xs font-medium text-muted-foreground block mb-1">Revenue Granularity</label>
          <Select
            value={granularity}
            onChange={(e: any) => setGranularity(e.target.value)}
            options={[
              { value: 'daily', label: 'Daily' },
              { value: 'weekly', label: 'Weekly' },
              { value: 'monthly', label: 'Monthly' },
              { value: 'quarterly', label: 'Quarterly' },
              { value: 'annual', label: 'Annual' },
            ]}
          />
        </div>
        </div>
      </div>

      {(fromDate || toDate || branchId || departmentId) && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 rounded-xl border border-brand/30 bg-brand/5 text-xs text-text">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-brand">Active Filter:</span>
            {(fromDate || toDate) && (
              <Badge variant="outline">
                Dates: {fromDate ? formatDateIN(fromDate) : '...'} – {toDate ? formatDateIN(toDate) : '...'}
              </Badge>
            )}
            {branchId && (
              <Badge variant="outline">
                Branch: {branches.find((b) => b.id === branchId)?.name || branchId}
              </Badge>
            )}
            {departmentId && (
              <Badge variant="outline">
                Department: {departments.find((d) => d.id === departmentId)?.name || departmentId}
              </Badge>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              setFromDate('');
              setToDate('');
              setBranchId('');
              setDepartmentId('');
              setFilterWarning(null);
            }}
            className="text-brand font-semibold hover:underline"
          >
            Clear Filters
          </button>
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-border pb-3">
        {[
          { id: 'executive', label: 'Executive Overview' },
          { id: 'financial', label: 'Financial & Billing' },
          { id: 'clinical', label: 'Patient, OPD & IPD' },
          { id: 'diagnostics', label: 'Clinical & Diagnostics' },
          { id: 'operations', label: 'Inventory, Procurement & HR' },
          { id: 'forecasts', label: 'Trends & Forecasts' },
          { id: 'builder', label: 'Custom Report Builder' },
          { id: 'schedules', label: 'Scheduled Reports' },
        ].map((t) => (
          <button
            key={t.id}
            onClick={() => setActiveTab(t.id as AnalyticsTab)}
            className={`px-3.5 py-2 rounded-lg text-sm font-medium transition-colors ${
              activeTab === t.id
                ? 'bg-primary text-primary-foreground'
                : 'bg-muted/50 text-muted-foreground hover:text-foreground'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {loading && (
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
        </div>
      )}

      {/* TAB 1: EXECUTIVE OVERVIEW */}
      {!loading && activeTab === 'executive' && (
        <div className="space-y-6">
          <div className="p-3 rounded-xl border border-border bg-surface-subtle text-[11px] text-text-muted flex flex-wrap gap-x-4 gap-y-1">
            <span><strong className="text-text">Scope:</strong> {branchId ? (branches.find((b) => b.id === branchId)?.name || 'Selected Branch') : 'All Branches'} &bull; {departmentId ? (departments.find((d) => d.id === departmentId)?.name || 'Selected Dept') : 'All Departments'}</span>
            <span><strong className="text-text">Patients:</strong> non-merged by registration date</span>
            <span><strong className="text-text">Appointments:</strong> by appointment date (excl. cancelled)</span>
            <span><strong className="text-text">Consultations:</strong> completed OPD/telemedicine encounters</span>
            <span><strong className="text-text">Revenue:</strong> payments &amp; non-cancelled bills in period</span>
          </div>
          {departmentId &&
            (hosp.totalRegisteredPatients ?? 0) === 0 &&
            (hosp.appointmentsCount ?? 0) === 0 &&
            (hosp.completedConsultations ?? 0) === 0 &&
            (hosp.currentAdmissions ?? 0) === 0 &&
            (finOv.totalBilledRevenue ?? 0) === 0 &&
            (finOv.totalCollectedRevenue ?? 0) === 0 && (
              <div className="p-3 rounded-xl border border-border bg-surface-subtle text-xs text-text-muted">
                No activity recorded for{' '}
                <strong className="text-text">
                  {departments.find((d) => d.id === departmentId)?.name || 'selected department'}
                </strong>{' '}
                in the selected date range. Showing 0 across department KPIs.
              </div>
            )}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            <Link href="/patients" className="block bg-card border border-border rounded-xl p-4 hover:border-brand/50 transition-colors">
              <div className="flex items-center justify-between text-muted-foreground text-xs font-medium">
                <span>Registered Patients</span>
                <Users className="w-4 h-4 text-primary" />
              </div>
              <div className="text-2xl font-bold text-foreground mt-2">{hosp.totalRegisteredPatients ?? 0}</div>
              <div className="text-xs text-muted-foreground mt-1">
                New in period: {hosp.newPatientRegistrations ?? 0} ({hosp.newRegistrationsDeltaPercent ?? 0}% vs prior)
              </div>
            </Link>
            <Link href="/ipd" className="block bg-card border border-border rounded-xl p-4 hover:border-brand/50 transition-colors">
              <div className="flex items-center justify-between text-muted-foreground text-xs font-medium">
                <span>IPD Census & Bed Occupancy</span>
                <Bed className="w-4 h-4 text-primary" />
              </div>
              <div className="text-2xl font-bold text-foreground mt-2">
                {hosp.currentAdmissions ?? 0} ({hosp.occupancyRatePercent ?? 0}%)
              </div>
              <div className="text-xs text-muted-foreground mt-1">
                {hosp.occupiedBeds ?? 0} / {hosp.totalBeds ?? 0} beds occupied | ALOS {opOv.averageLengthOfStayDays ?? 0}d
              </div>
            </Link>
            <Link href="/billing/invoices" className="block bg-card border border-border rounded-xl p-4 hover:border-brand/50 transition-colors">
              <div className="flex items-center justify-between text-muted-foreground text-xs font-medium">
                <span>Billed vs Collected ({fromDate || toDate ? 'Period' : 'All Time'})</span>
                <IndianRupee className="w-4 h-4 text-primary" />
              </div>
              <div className="text-2xl font-bold text-foreground mt-2">
                ₹{Number(finOv.totalCollectedRevenue ?? 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </div>
              <div className="text-xs text-muted-foreground mt-1">
                Billed: ₹{Number(finOv.totalBilledRevenue ?? 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} | Net: ₹{Number(finOv.netCollections ?? 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </div>
            </Link>
            <Link href="/inventory" className="block bg-card border border-border rounded-xl p-4 hover:border-brand/50 transition-colors">
              <div className="flex items-center justify-between text-muted-foreground text-xs font-medium">
                <span>Inventory Valuation</span>
                <Package className="w-4 h-4 text-primary" />
              </div>
              <div className="text-2xl font-bold text-foreground mt-2">
                ₹{(invOv.currentInventoryValuation ?? 0).toLocaleString()}
              </div>
              <div className="text-xs text-muted-foreground mt-1">
                Low Stock: {invOv.lowStockItems ?? 0} | Expiring: {invOv.expiringBatches ?? 0}
              </div>
            </Link>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-card border border-border rounded-xl p-5 space-y-3">
              <h2 className="text-base font-semibold text-foreground">Operational & Workforce Snapshot</h2>
              <div className="grid grid-cols-2 gap-3 text-sm">
                <Link href="/appointments" className="block p-3 bg-muted/40 rounded-lg hover:bg-muted/60 transition-colors">
                  <div className="text-xs text-muted-foreground">Appointments</div>
                  <div className="font-semibold text-foreground">{hosp.appointmentsCount ?? 0}</div>
                </Link>
                <Link href="/opd" className="block p-3 bg-muted/40 rounded-lg hover:bg-muted/60 transition-colors">
                  <div className="text-xs text-muted-foreground">Completed Consultations</div>
                  <div className="font-semibold text-foreground">{hosp.completedConsultations ?? 0}</div>
                </Link>
                <div className="p-3 bg-muted/40 rounded-lg">
                  <div className="text-xs text-muted-foreground">Avg Queue Wait</div>
                  <div className="font-semibold text-foreground">
                    {opOv.averageWaitingTimeMinutes !== null && opOv.averageWaitingTimeMinutes !== undefined
                      ? `${opOv.averageWaitingTimeMinutes} min`
                      : 'Insufficient timestamps'}
                  </div>
                </div>
                <div className="p-3 bg-muted/40 rounded-lg">
                  <div className="text-xs text-muted-foreground">Active Staff / On-Duty Today</div>
                  <div className="font-semibold text-foreground">
                    {wfOv.activeEmployees ?? 0} / {wfOv.attendancePresentCount ?? 0}
                  </div>
                </div>
              </div>
            </div>

            <div className="bg-card border border-border rounded-xl p-5 space-y-3">
              <h2 className="text-base font-semibold text-foreground">KPI Definitions & Integration Extension Points</h2>
              <div className="space-y-1.5 text-xs text-muted-foreground">
                {Object.entries(executive?.definitions || {}).map(([k, v]) => {
                  const humanKey = k
                    .replace(/([a-z])([A-Z])/g, '$1 $2')
                    .replace(/_/g, ' ')
                    .replace(/\b\w/g, (c) => c.toUpperCase());
                  return (
                  <div key={k}>
                    <span className="font-medium text-foreground">{humanKey}:</span> {String(v)}
                  </div>
                  );
                })}
              </div>
              <div className="pt-2 border-t border-border">
                <div className="text-xs font-medium text-foreground mb-1">Optional Integration Modules:</div>
                <div className="flex flex-wrap gap-1.5">
                  {(executive?.extensionPoints?.futureIntegrations || []).map((ep: any) => (
                    <Badge key={ep.source} variant="outline">{ep.source.replace(/_/g, ' ').toUpperCase()}</Badge>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: FINANCIAL & BILLING */}
      {!loading && activeTab === 'financial' && !financial && (
        <div className="bg-card border border-border rounded-xl p-8 text-center text-sm text-muted-foreground">
          No financial analytics data available for the selected filters.
        </div>
      )}
      {!loading && activeTab === 'financial' && financial && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div className="bg-card border border-border rounded-xl p-4">
              <div className="text-xs text-muted-foreground">Total Billed Revenue ({fromDate || toDate ? 'Period' : 'All Time'})</div>
              <div className="text-xl font-bold text-foreground mt-1">₹{Number(financial.summary.billedRevenue || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
            </div>
            <div className="bg-card border border-border rounded-xl p-4">
              <div className="text-xs text-muted-foreground">Collected Revenue</div>
              <div className="text-xl font-bold text-primary mt-1">₹{Number(financial.summary.collectedRevenue || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
            </div>
            <div className="bg-card border border-border rounded-xl p-4">
              <div className="text-xs text-muted-foreground">Net Collections (Less Refunds)</div>
              <div className="text-xl font-bold text-foreground mt-1">₹{fmtInr(financial.summary.netCollections)}</div>
            </div>
            <div className="bg-card border border-border rounded-xl p-4">
              <div className="text-xs text-muted-foreground">Outstanding Receivables</div>
              <div className="text-xl font-bold text-destructive mt-1">₹{fmtInr(financial.summary.outstandingBalance)}</div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-card border border-border rounded-xl p-5">
              <h3 className="text-sm font-semibold text-foreground mb-3">Receivables Ageing Analysis</h3>
              <div className="grid grid-cols-2 gap-3 text-sm">
                <div className="p-3 bg-muted/40 rounded-lg">0–30 Days: <strong>₹{fmtInr(financial.ageing.current_0_30)}</strong></div>
                <div className="p-3 bg-muted/40 rounded-lg">31–60 Days: <strong>₹{fmtInr(financial.ageing.days_31_60)}</strong></div>
                <div className="p-3 bg-muted/40 rounded-lg">61–90 Days: <strong>₹{fmtInr(financial.ageing.days_61_90)}</strong></div>
                <div className="p-3 bg-muted/40 rounded-lg">90+ Days: <strong>₹{fmtInr(financial.ageing.over_90)}</strong></div>
              </div>
              <div className="mt-4 text-xs text-muted-foreground">
                Discounts: ₹{fmtInr(financial.summary.totalDiscounts)} | Refunds: ₹{fmtInr(financial.summary.totalRefunded)} | Credit Notes: {financial.summary.creditNoteCount} (₹{fmtInr(financial.summary.creditNoteTotal)}) | Advances: ₹{fmtInr(financial.summary.advancePaymentsTotal)}
              </div>
            </div>

            <div className="bg-card border border-border rounded-xl p-5">
              <h3 className="text-sm font-semibold text-foreground mb-3">Collections by Payment Method & GL</h3>
              <div className="space-y-2 text-sm">
                {Object.entries(financial.byPaymentMethod || {}).map(([method, amt]) => (
                  <div key={method} className="flex justify-between border-b border-border/50 pb-1">
                    <span className="text-muted-foreground">{method}</span>
                    <span className="font-medium text-foreground">₹{fmtInr(amt)}</span>
                  </div>
                ))}
                {Object.keys(financial.byPaymentMethod || {}).length === 0 && (
                  <div className="text-xs text-muted-foreground">No payment collections in selected range.</div>
                )}
              </div>
              <div className="mt-4 pt-3 border-t border-border text-xs text-muted-foreground">
                GL Posted Revenue: ₹{fmtInr(financial.generalLedger.postedRevenue)} | GL Posted Expense: ₹{fmtInr(financial.generalLedger.postedExpense)}
                {financial.generalLedger.note && <div className="mt-1 text-destructive">{financial.generalLedger.note}</div>}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="bg-card border border-border rounded-xl p-5">
              <h3 className="text-sm font-semibold text-foreground mb-3">Revenue by Bill Type</h3>
              <div className="space-y-2 text-xs">
                {Object.entries(financial.byBillType || {}).map(([type, info]: [string, any]) => (
                  <div key={type} className="flex justify-between border-b border-border/50 pb-1">
                    <span className="text-muted-foreground">{type} ({info.count})</span>
                    <span className="font-medium text-foreground">₹{fmtInr(info.billed)} (Paid ₹{fmtInr(info.collected)})</span>
                  </div>
                ))}
                {Object.keys(financial.byBillType || {}).length === 0 && (
                  <div className="text-muted-foreground">No bill breakdown in range.</div>
                )}
              </div>
            </div>
            <div className="bg-card border border-border rounded-xl p-5">
              <h3 className="text-sm font-semibold text-foreground mb-3">Department Revenue</h3>
              <div className="space-y-2 text-xs">
                {(financial.byDepartment || []).slice(0, 8).map((d: any) => (
                  <div key={d.department} className="flex justify-between border-b border-border/50 pb-1">
                    <span className="text-muted-foreground truncate pr-2">{d.department}</span>
                    <span className="font-medium text-foreground shrink-0">₹{fmtInr(d.billed)}</span>
                  </div>
                ))}
                {(!financial.byDepartment || financial.byDepartment.length === 0) && (
                  <div className="text-muted-foreground">No department revenue in range.</div>
                )}
              </div>
            </div>
            <div className="bg-card border border-border rounded-xl p-5">
              <h3 className="text-sm font-semibold text-foreground mb-3">Revenue by Service Module</h3>
              <div className="space-y-2 text-xs">
                {Object.entries(financial.byService || {}).map(([mod, amt]) => (
                  <div key={mod} className="flex justify-between border-b border-border/50 pb-1">
                    <span className="text-muted-foreground">{mod}</span>
                    <span className="font-medium text-foreground">₹{fmtInr(amt)}</span>
                  </div>
                ))}
                {Object.keys(financial.byService || {}).length === 0 && (
                  <div className="text-muted-foreground">No service module breakdown in range.</div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: PATIENT, OPD & IPD */}
      {activeTab === 'clinical' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="bg-card border border-border rounded-xl p-5 space-y-2">
            <h3 className="text-base font-semibold text-foreground">Patient Analytics</h3>
            <div className="text-sm space-y-1 text-muted-foreground">
              <div>Total Patients: <strong className="text-foreground">{patientData?.totalPatients ?? 0}</strong></div>
              <div>Returning Patients: <strong className="text-foreground">{patientData?.returningPatients ?? 0}</strong></div>
              <div>Follow-up Completion: <strong className="text-foreground">{patientData?.followUpCompletionRatePercent ?? 0}%</strong></div>
              <div>Avg Wait Time: <strong className="text-foreground">{patientData?.averageWaitingTimeMinutes ?? 'N/A'} min</strong></div>
            </div>
          </div>

          <div className="bg-card border border-border rounded-xl p-5 space-y-2">
            <h3 className="text-base font-semibold text-foreground">OPD Analytics</h3>
            <div className="text-sm space-y-1 text-muted-foreground">
              <div>OPD Visits: <strong className="text-foreground">{opdData?.totalOpdVisits ?? 0}</strong></div>
              <div>Appointment Utilization: <strong className="text-foreground">{opdData?.appointmentUtilizationPercent ?? 0}%</strong></div>
              <div>Cancellation Rate: <strong className="text-foreground">{opdData?.cancellationRatePercent ?? 0}%</strong></div>
              <div>No-Show Rate: <strong className="text-foreground">{opdData?.noShowRatePercent ?? 0}%</strong></div>
              <div>Walk-in vs Scheduled: <strong className="text-foreground">{opdData?.walkInVisits ?? 0} / {opdData?.scheduledVisits ?? 0}</strong></div>
              <div>Avg Consult Duration: <strong className="text-foreground">{opdData?.averageConsultationDurationMinutes ?? 'N/A'} min</strong></div>
            </div>
          </div>

          <div className="bg-card border border-border rounded-xl p-5 space-y-2">
            <h3 className="text-base font-semibold text-foreground">IPD & Bed Analytics</h3>
            <div className="text-sm space-y-1 text-muted-foreground">
              <div>Current Admissions: <strong className="text-foreground">{ipdData?.currentAdmissions ?? 0}</strong></div>
              <div>Bed Occupancy: <strong className="text-foreground">{ipdData?.bedOccupancyPercent ?? 0}%</strong></div>
              <div>ICU Occupancy: <strong className="text-foreground">{ipdData?.icuOccupancyPercent ?? 0}%</strong></div>
              <div>ALOS: <strong className="text-foreground">{ipdData?.averageLengthOfStayDays ?? 0} days</strong></div>
              <div>30d Readmission Rate: <strong className="text-foreground">{ipdData?.readmissionRatePercent ?? 0}%</strong></div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: CLINICAL & DIAGNOSTICS */}
      {activeTab === 'diagnostics' && (
        <div className="space-y-6">
          {clinicalQuality && (
            <div className="bg-card border border-border rounded-xl p-5">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-base font-semibold text-foreground flex items-center gap-2">
                  <Activity className="w-4 h-4 text-primary" />
                  Clinical & Quality Operational Indicators
                </h3>
                <Badge variant="outline">{clinicalQuality.clinicalDisclaimer}</Badge>
              </div>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
                <div className="p-3 bg-muted/40 rounded-lg">Encounters: <strong>{clinicalQuality.encounterVolume}</strong></div>
                <div className="p-3 bg-muted/40 rounded-lg">Emergency: <strong>{clinicalQuality.emergencyWorkload}</strong></div>
                <div className="p-3 bg-muted/40 rounded-lg">OT Surgeries: <strong>{clinicalQuality.surgeryVolume}</strong></div>
                <div className="p-3 bg-muted/40 rounded-lg">Discharge Summaries: <strong>{clinicalQuality.dischargeSummaryCompletionPercent}%</strong></div>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-card border border-border rounded-xl p-5 space-y-2 text-sm">
              <h3 className="text-base font-semibold text-foreground">Laboratory & Radiology</h3>
              <div>Lab Ordered Tests: <strong>{diagnostics?.laboratory?.totalOrderedTests ?? 0}</strong> | Rejected: <strong>{diagnostics?.laboratory?.rejectedSamples ?? 0}</strong></div>
              <div>Lab Avg TAT: <strong>{diagnostics?.laboratory?.averageTurnaroundMinutes ?? 0} min</strong> | QC Pass/Fail: <strong>{diagnostics?.laboratory?.qcPassCount ?? 0}/{diagnostics?.laboratory?.qcFailCount ?? 0}</strong></div>
              <div>Radiology Studies: <strong>{diagnostics?.radiology?.totalStudies ?? 0}</strong> | Verified: <strong>{diagnostics?.radiology?.verifiedStudies ?? 0}</strong> | Amendments: <strong>{diagnostics?.radiology?.amendmentCount ?? 0}</strong></div>
            </div>

            <div className="bg-card border border-border rounded-xl p-5 space-y-2 text-sm">
              <h3 className="text-base font-semibold text-foreground">Blood Bank &amp; CSSD</h3>
              <div>Blood Components: <strong>{specialized?.bloodBank?.totalComponents ?? 0}</strong> | Issues: <strong>{specialized?.bloodBank?.issuesCount ?? 0}</strong> | Quarantined: <strong>{specialized?.bloodBank?.quarantinedComponents ?? 0}</strong></div>
              <div>CSSD Cycles: <strong>{specialized?.cssd?.totalCycles ?? 0}</strong> | Passed/Released: <strong>{specialized?.cssd?.passedOrReleasedCycles ?? 0}</strong> | Failed: <strong>{specialized?.cssd?.failedCycles ?? 0}</strong></div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: INVENTORY, PROCUREMENT, HR & ASSETS */}
      {activeTab === 'operations' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-card border border-border rounded-xl p-5 space-y-2 text-sm">
            <h3 className="text-base font-semibold text-foreground flex items-center gap-2">
              <Package className="w-4 h-4 text-primary" />
              Inventory & Procurement
            </h3>
            <div>Cost Valuation: <strong>₹{(invProc?.inventory?.totalCostValuation ?? 0).toLocaleString()}</strong></div>
            <div>Low Stock Items: <strong>{invProc?.inventory?.lowStockCount ?? 0}</strong> | Near Expiry: <strong>{invProc?.inventory?.nearExpiryBatches ?? 0}</strong> | Expired: <strong>{invProc?.inventory?.expiredBatches ?? 0}</strong></div>
            <div>Purchase Requests: <strong>{invProc?.procurement?.purchaseRequestsTotal ?? 0}</strong> | POs: <strong>{invProc?.procurement?.purchaseOrdersTotal ?? 0}</strong></div>
            <div>Actual Receipt Expenditure: <strong>₹{(invProc?.procurement?.actualReceiptExpenditure ?? 0).toLocaleString()}</strong></div>
          </div>

          <div className="bg-card border border-border rounded-xl p-5 space-y-2 text-sm">
            <h3 className="text-base font-semibold text-foreground flex items-center gap-2">
              <Building2 className="w-4 h-4 text-primary" />
              HR, Payroll & Biomedical Assets
            </h3>
            <div>Employees: <strong>{hrAssets?.hr?.activeEmployees ?? 0}</strong> active / {hrAssets?.hr?.totalEmployees ?? 0} total</div>
            <div>Overtime Hours: <strong>{hrAssets?.hr?.totalOvertimeHours ?? 0} hrs</strong></div>
            <div>
              Payroll Net Expenditure:{' '}
              <strong>
                {hrAssets?.hr?.payroll?.restricted
                  ? 'Restricted (requires HR/Finance permission)'
                  : `₹${(hrAssets?.hr?.payroll?.totalNetSalary ?? 0).toLocaleString()}`}
              </strong>
            </div>
            <div>Assets: <strong>{hrAssets?.assets?.totalAssets ?? 0}</strong> | Acquisition Value: <strong>₹{(hrAssets?.assets?.totalAcquisitionValue ?? 0).toLocaleString()}</strong></div>
          </div>
        </div>
      )}

      {/* TAB 6: TRENDS & FORECASTS */}
      {activeTab === 'forecasts' && (
        <div className="space-y-6">
          <div className="bg-card border border-border rounded-xl p-5">
            <h3 className="text-base font-semibold text-foreground mb-3 flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-primary" />
              14-Day Historical Volume & Revenue Trend
            </h3>
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="text-xs text-muted-foreground border-b border-border">
                  <tr>
                    <th className="py-2 pr-4">Date</th>
                    <th className="py-2 pr-4">Encounters</th>
                    <th className="py-2 pr-4">Billed (₹)</th>
                    <th className="py-2">Collected (₹)</th>
                  </tr>
                </thead>
                <tbody>
                  {trends.map((t) => (
                    <tr key={t.date} className="border-b border-border/40">
                      <td className="py-2 pr-4">{t.date}</td>
                      <td className="py-2 pr-4">{t.encounters}</td>
                      <td className="py-2 pr-4">₹{Number(t.billed).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                      <td className="py-2">₹{Number(t.collected).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {forecasts && (
            <div className="bg-card border border-border rounded-xl p-5 space-y-2">
              <h3 className="text-base font-semibold text-foreground">Operational Volume Forecast (Estimate Only)</h3>
              <p className="text-xs text-muted-foreground">{forecasts.method} — {forecasts.limitations}</p>
              <div className="grid grid-cols-2 md:grid-cols-7 gap-2 pt-2">
                {(forecasts.forecasts || []).map((f: any) => (
                  <div key={f.date} className="p-2.5 rounded-lg bg-muted/40 text-xs">
                    <div className="font-medium text-foreground">{f.date}</div>
                    <div className="text-muted-foreground">Est. Enc: {f.estimatedEncounters}</div>
                    <div className="text-muted-foreground">Est. Adm: {f.estimatedAdmissions}</div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 7: CUSTOM REPORT BUILDER */}
      {activeTab === 'builder' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="bg-card border border-border rounded-xl p-5 space-y-4">
            <h3 className="text-base font-semibold text-foreground flex items-center gap-2">
              <SlidersHorizontal className="w-4 h-4 text-primary" />
              Allowlisted Report Builder
            </h3>
            <div>
              <label className="text-xs font-medium text-muted-foreground block mb-1">Category</label>
              <select
                value={builderCategory}
                onChange={(e) => handleCategoryChange(e.target.value)}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
              >
                {Object.keys(registry).map((cat) => (
                  <option key={cat} value={cat}>{cat}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground block mb-1">Permitted Fields</label>
              <div className="space-y-1.5 max-h-48 overflow-y-auto border border-border rounded-lg p-2">
                {(registry[builderCategory] || []).map((f) => (
                  <label key={f.key} className="flex items-center gap-2 text-sm text-foreground cursor-pointer">
                    <input
                      type="checkbox"
                      checked={builderFields.includes(f.key)}
                      onChange={() => toggleBuilderField(f.key)}
                    />
                    <span>{f.label}</span>
                  </label>
                ))}
              </div>
            </div>
            <div className="flex gap-2">
              <Button size="sm" onClick={handleRunAdhocReport} disabled={builderRunning || builderFields.length === 0}>
                <Play className="w-4 h-4 mr-1" />
                Run Query
              </Button>
            </div>
            <div className="pt-3 border-t border-border space-y-2">
              <input
                type="text"
                placeholder="Save report as..."
                value={builderName}
                onChange={(e) => setBuilderName(e.target.value)}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
              />
              <Button variant="outline" size="sm" onClick={handleSaveReport}>
                <Plus className="w-4 h-4 mr-1" />
                Save Definition
              </Button>
            </div>
            {builderError && <div className="text-xs text-destructive">{builderError}</div>}

            {savedReports.length > 0 && (
              <div className="pt-3 border-t border-border space-y-2">
                <div className="text-xs font-semibold text-foreground">Saved Reports</div>
                {savedReports.map((sr) => (
                  <div key={sr.id} className="flex items-center justify-between text-xs bg-muted/40 p-2 rounded-lg">
                    <button onClick={() => handleRunSavedReport(sr.id)} className="text-left font-medium text-primary hover:underline">
                      {sr.name} ({sr.category})
                    </button>
                    <button onClick={() => handleDeleteSavedReport(sr.id)} className="text-destructive">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="lg:col-span-2 bg-card border border-border rounded-xl p-5">
            <h3 className="text-base font-semibold text-foreground mb-3">Report Results</h3>
            {!builderResult ? (
              <div className="text-sm text-muted-foreground">Select allowlisted fields and click Run Query to inspect results.</div>
            ) : (
              <div className="overflow-x-auto">
                <div className="text-xs text-muted-foreground mb-2">
                  Showing {builderResult.rows?.length || 0} of {builderResult.pagination?.totalCount || 0} records
                </div>
                <table className="w-full text-sm text-left">
                  <thead className="text-xs text-muted-foreground border-b border-border">
                    <tr>
                      {(builderResult.columns || []).map((c: any) => (
                        <th key={c.key} className="py-2 pr-4">{c.label}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {(builderResult.rows || []).map((r: any, idx: number) => (
                      <tr key={idx} className="border-b border-border/40">
                        {(builderResult.columns || []).map((c: any) => (
                          <td key={c.key} className="py-2 pr-4">{String(r[c.key] ?? '')}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 8: SCHEDULED REPORTS */}
      {activeTab === 'schedules' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="bg-card border border-border rounded-xl p-5 space-y-3">
            <h3 className="text-base font-semibold text-foreground">Create Scheduled Report</h3>
            <input
              type="text"
              placeholder="Schedule name"
              value={schedName}
              onChange={(e) => setSchedName(e.target.value)}
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
            />
            <select
              value={schedType}
              onChange={(e) => setSchedType(e.target.value)}
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
            >
              <option value="EXECUTIVE_SUMMARY">Executive Summary</option>
              <option value="BILLING_SUMMARY">Billing Summary</option>
              <option value="PATIENT_ANALYTICS">Patient Analytics</option>
              <option value="OPD_ANALYTICS">OPD Analytics</option>
              <option value="IPD_ANALYTICS">IPD Analytics</option>
              <option value="INVENTORY_SUMMARY">Inventory Summary</option>
            </select>
            <div className="grid grid-cols-2 gap-2">
              <select
                value={schedFreq}
                onChange={(e) => setSchedFreq(e.target.value)}
                className="rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
              >
                <option value="DAILY">DAILY</option>
                <option value="WEEKLY">WEEKLY</option>
                <option value="MONTHLY">MONTHLY</option>
              </select>
              <select
                value={schedFormat}
                onChange={(e) => setSchedFormat(e.target.value)}
                className="rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
              >
                <option value="pdf">PDF</option>
                <option value="xlsx">XLSX</option>
                <option value="csv">CSV</option>
                <option value="json">JSON</option>
              </select>
            </div>
            <input
              type="email"
              placeholder="Authorized tenant user email"
              value={schedEmail}
              onChange={(e) => setSchedEmail(e.target.value)}
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
            />
            <Button size="sm" onClick={handleCreateSchedule}>Create Schedule</Button>
            {schedError && <div className="text-xs text-destructive">{schedError}</div>}
            {schedMessage && <div className="text-xs text-primary">{schedMessage}</div>}
          </div>

          <div className="lg:col-span-2 bg-card border border-border rounded-xl p-5 space-y-3">
            <h3 className="text-base font-semibold text-foreground">Active Schedules & Execution History</h3>
            {schedules.length === 0 ? (
              <div className="text-sm text-muted-foreground">No scheduled reports configured yet.</div>
            ) : (
              <div className="space-y-3">
                {schedules.map((s) => (
                  <div key={s.id} className="border border-border rounded-lg p-3 flex items-center justify-between">
                    <div>
                      <div className="font-medium text-foreground text-sm">{s.name}</div>
                      <div className="text-xs text-muted-foreground">
                        {s.reportType} • {s.frequency} • {s.format.toUpperCase()} • Recipients: {(s.recipientEmails || []).join(', ')}
                      </div>
                    </div>
                    <Button variant="outline" size="sm" onClick={() => handleRunScheduleNow(s.id)}>
                      <Play className="w-3.5 h-3.5 mr-1" />
                      Run Now
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* EXPORT MODAL */}
      {exportModalOpen && (
        <div className="fixed inset-0 z-50 bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-xl max-w-md w-full p-6 space-y-4">
            <h3 className="text-lg font-semibold text-foreground">Export Authorized Report</h3>
            <div>
              <label className="text-xs font-medium text-muted-foreground block mb-1">Report Type</label>
              <select
                value={exportReportType}
                onChange={(e) => setExportReportType(e.target.value)}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
              >
                <option value="EXECUTIVE_SUMMARY">Executive Summary</option>
                <option value="MIS_PACK">MIS Pack</option>
                <option value="FINANCIAL_SUMMARY">Financial Summary</option>
                <option value="PATIENT_ANALYTICS">Patient Analytics</option>
                <option value="OPD_ANALYTICS">OPD Analytics</option>
                <option value="IPD_ANALYTICS">IPD Analytics</option>
                <option value="CLINICAL_QUALITY">Clinical Quality</option>
                <option value="DIAGNOSTICS_SUMMARY">Diagnostics Summary</option>
                <option value="INVENTORY_SUMMARY">Inventory Summary</option>
                <option value="PHARMACY_SUMMARY">Pharmacy Summary</option>
                <option value="HR_ASSETS_SUMMARY">HR & Assets Summary</option>
              </select>
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground block mb-1">Format</label>
              <select
                value={exportFormat}
                onChange={(e) => setExportFormat(e.target.value)}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
              >
                <option value="pdf">PDF (Branded A4 Report)</option>
                <option value="xlsx">Excel (XLSX)</option>
                <option value="csv">CSV</option>
                <option value="json">JSON</option>
              </select>
            </div>
            <label className="flex items-center gap-2 text-sm text-foreground">
              <input
                type="checkbox"
                checked={exportAsync}
                onChange={(e) => setExportAsync(e.target.checked)}
              />
              <span>Queue in background worker</span>
            </label>
            {exportError && <div className="text-xs text-destructive">{exportError}</div>}
            {exportSuccess && <div className="text-xs text-primary">{exportSuccess}</div>}
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" size="sm" onClick={() => setExportModalOpen(false)}>Close</Button>
              <Button size="sm" onClick={handleExport} disabled={exporting}>
                {exporting ? 'Exporting...' : 'Download / Export'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
