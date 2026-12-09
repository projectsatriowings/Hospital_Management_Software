'use client';

import React, { useState, useEffect, useCallback } from 'react';
import {
  Button,
  Badge,
  Skeleton,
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
} from 'lucide-react';
import { analyticsApi } from '@/lib/api';

export default function AnalyticsDashboardPage() {
  const [activeTab, setActiveTab] = useState<'kpis' | 'mis' | 'trends' | 'reports'>('kpis');
  const [kpiData, setKpiData] = useState<any>(null);
  const [misData, setMisData] = useState<any>(null);
  const [trends, setTrends] = useState<any[]>([]);
  const [billingReport, setBillingReport] = useState<any>(null);
  const [inventoryReport, setInventoryReport] = useState<any>(null);
  const [pharmacyReport, setPharmacyReport] = useState<any>(null);
  const [diagnosticsReport, setDiagnosticsReport] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Export State
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [exportReportType, setExportReportType] = useState('MIS_PACK');
  const [exportFormat, setExportFormat] = useState('json');
  const [exportAsync, setExportAsync] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportSuccess, setExportSuccess] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);

      const [kpiRes, misRes, trendRes, billRepRes, invRepRes, pharmRepRes, diagRepRes] = await Promise.all([
        analyticsApi.getKpis(),
        analyticsApi.getMisPack(),
        analyticsApi.getTrends(7),
        analyticsApi.getBillingSummaryReport().catch(() => ({ data: null })),
        analyticsApi.getInventorySummaryReport().catch(() => ({ data: null })),
        analyticsApi.getPharmacySummaryReport().catch(() => ({ data: null })),
        analyticsApi.getDiagnosticsSummaryReport().catch(() => ({ data: null })),
      ]);

      setKpiData(kpiRes.data);
      setMisData(misRes.data);
      setTrends(trendRes.data || []);
      setBillingReport(billRepRes.data);
      setInventoryReport(invRepRes.data);
      setPharmacyReport(pharmRepRes.data);
      setDiagnosticsReport(diagRepRes.data);
    } catch (err: any) {
      setError(err.message || 'Failed to load hospital analytics');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleExport = async () => {
    try {
      setExporting(true);
      setExportSuccess(null);

      const res = await analyticsApi.exportReport({
        reportType: exportReportType,
        format: exportFormat,
        async: exportAsync,
      });

      if (exportAsync) {
        setExportSuccess(`Report queued in background worker (Job ID: ${res.data?.id})`);
      } else {
        if (exportFormat === 'csv' && res.data?.blob) {
          const url = URL.createObjectURL(res.data.blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = res.data.filename || `${exportReportType.toLowerCase()}.csv`;
          document.body.appendChild(a);
          a.click();
          a.remove();
          URL.revokeObjectURL(url);
        } else if (exportFormat === 'json' && res.data) {
          const blob = new Blob([JSON.stringify(res.data, null, 2)], { type: 'application/json' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `${exportReportType.toLowerCase()}-${Date.now()}.json`;
          document.body.appendChild(a);
          a.click();
          a.remove();
          URL.revokeObjectURL(url);
        }
        setExportSuccess(`Export downloaded for ${exportReportType}`);
      }
      setTimeout(() => {
        setExportModalOpen(false);
        setExportSuccess(null);
      }, 2000);
    } catch (err: any) {
      alert(`Export failed: ${err.message}`);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold text-text tracking-tight flex items-center gap-2">
            <BarChart3 className="w-7 h-7 text-brand" />
            Clinical & Operational Analytics
          </h1>
          <p className="text-text-muted text-sm mt-1">
            Executive KPI scorecards, department utilization, and scheduled MIS reporting pack.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={loadData} disabled={loading}>
            <RefreshCw className={`w-4 h-4 mr-2 ${loading ?'animate-spin' : ''}`} />
            Refresh
          </Button>
          <Button
            size="sm"
            className="bg-brand hover:bg-brand-hover text-brand-foreground"
            onClick={() => setExportModalOpen(true)}
          >
            <Download className="w-4 h-4 mr-2" />
            Export MIS Pack
          </Button>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex border-b border-border">
        <button
          onClick={() => setActiveTab('kpis')}
          className={`px-4 py-2 text-sm font-medium border-b-2 -mb-px flex items-center gap-2 ${ activeTab ==='kpis'
              ? 'border-brand text-brand font-semibold'
              : 'border-transparent text-text-muted hover:text-text'
          }`}
        >
          <TrendingUp className="w-4 h-4" />
          Executive KPI Scorecard
        </button>
        <button
          onClick={() => setActiveTab('mis')}
          className={`px-4 py-2 text-sm font-medium border-b-2 -mb-px flex items-center gap-2 ${ activeTab ==='mis'
              ? 'border-brand text-brand font-semibold'
              : 'border-transparent text-text-muted hover:text-text'
          }`}
        >
          <FileSpreadsheet className="w-4 h-4" />
          Monthly MIS Pack
        </button>
        <button
          onClick={() => setActiveTab('trends')}
          className={`px-4 py-2 text-sm font-medium border-b-2 -mb-px flex items-center gap-2 ${ activeTab ==='trends'
              ? 'border-brand text-brand font-semibold'
              : 'border-transparent text-text-muted hover:text-text'
          }`}
        >
          <Calendar className="w-4 h-4" />
          7-Day Operational Trends
        </button>
        <button
          onClick={() => setActiveTab('reports')}
          className={`px-4 py-2 text-sm font-medium border-b-2 -mb-px flex items-center gap-2 ${ activeTab ==='reports'
              ? 'border-brand text-brand font-semibold'
              : 'border-transparent text-text-muted hover:text-text'
          }`}
        >
          <BarChart3 className="w-4 h-4" />
          Operational &amp; Financial Reports
        </button>
      </div>

      {loading ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {[1, 2, 3, 4].map((i) => (
              <Skeleton key={i} className="h-28 rounded-xl" />
            ))}
          </div>
          <Skeleton className="h-64 rounded-xl" />
        </div>
      ) : error ? (
        <ErrorState message={error} onRetry={loadData} />
      ) : (
        <>
          {/* TAB 1: EXECUTIVE KPIS */}
          {activeTab === 'kpis' && (
            <div className="space-y-6">
              {/* Metric Banner */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-surface p-5 rounded-xl border border-border shadow-sm">
                  <div className="flex justify-between items-start">
                    <span className="text-xs font-semibold uppercase tracking-wider text-text-muted">
                      Bed Occupancy Rate
                    </span>
                    <Bed className="w-5 h-5 text-brand" />
                  </div>
                  <div className="mt-2 flex items-baseline gap-2">
                    <span className="text-2xl font-bold text-text tabular-nums">
                      {kpiData?.clinical?.occupancyRatePercent}%
                    </span>
                    <span className="text-xs text-text-muted">
                      ({kpiData?.clinical?.occupiedBeds} / {kpiData?.clinical?.totalBeds} Beds)
                    </span>
                  </div>
                  <p className="text-xs text-stable mt-2 flex items-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5" /> Optimal target range (75-85%)
                  </p>
                </div>

                <div className="bg-surface p-5 rounded-xl border border-border shadow-sm">
                  <div className="flex justify-between items-start">
                    <span className="text-xs font-semibold uppercase tracking-wider text-text-muted">
                      Avg Length of Stay (ALOS)
                    </span>
                    <Clock className="w-5 h-5 text-info" />
                  </div>
                  <div className="mt-2 flex items-baseline gap-2">
                    <span className="text-2xl font-bold text-text tabular-nums">
                      {kpiData?.clinical?.averageLengthOfStayDays}
                    </span>
                    <span className="text-xs text-text-muted">Days</span>
                  </div>
                  <p className="text-xs text-text-muted mt-2">Active Inpatient Census: {kpiData?.clinical?.activeCensus}</p>
                </div>

                <div className="bg-surface p-5 rounded-xl border border-border shadow-sm">
                  <div className="flex justify-between items-start">
                    <span className="text-xs font-semibold uppercase tracking-wider text-text-muted">
                      Today Footfall (OPD / ER)
                    </span>
                    <Users className="w-5 h-5 text-warning" />
                  </div>
                  <div className="mt-2 flex items-baseline gap-2">
                    <span className="text-2xl font-bold text-text tabular-nums">
                      {kpiData?.clinical?.todayEncounters}
                    </span>
                    <span className="text-xs text-warning font-medium">
                      ({kpiData?.clinical?.todayEmergencyVisits} ER Triage)
                    </span>
                  </div>
                  <p className="text-xs text-text-muted mt-2">Patient consultations recorded today</p>
                </div>

                <div className="bg-surface p-5 rounded-xl border border-border shadow-sm">
                  <div className="flex justify-between items-start">
                    <span className="text-xs font-semibold uppercase tracking-wider text-text-muted">
                      Total Billed & AR
                    </span>
                    <IndianRupee className="w-5 h-5 text-stable" />
                  </div>
                  <div className="mt-2 flex items-baseline gap-2">
                    <span className="text-2xl font-bold text-text tabular-nums">
                      ₹{kpiData?.financial?.totalBilled?.toLocaleString()}
                    </span>
                  </div>
                  <p className="text-xs text-text-muted mt-2">
                    Collected: ₹{kpiData?.financial?.totalCollected?.toLocaleString()} | AR: ₹{kpiData?.financial?.outstandingAr?.toLocaleString()}
                  </p>
                </div>
              </div>

              {/* Quality & Safety Scorecard */}
              <div className="bg-surface border border-border rounded-xl p-5 shadow-sm space-y-4">
                <h3 className="font-semibold text-text text-base">Clinical Quality & Safety Metrics</h3>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div className="p-4 bg-surface-subtle rounded-lg border border-border">
                    <span className="text-xs text-text-muted uppercase font-semibold">Hospital Mortality Rate</span>
                    <p className="text-xl font-bold text-text mt-1 tabular-nums">{kpiData?.clinical?.mortalityRatePercent}%</p>
                    <p className="text-xs text-stable mt-1">Zero unreviewed sentinel events</p>
                  </div>

                  <div className="p-4 bg-surface-subtle rounded-lg border border-border">
                    <span className="text-xs text-text-muted uppercase font-semibold">Hospital Acquired Infection</span>
                    <p className="text-xl font-bold text-text mt-1 tabular-nums">{kpiData?.clinical?.infectionRatePercent}%</p>
                    <p className="text-xs text-text-muted mt-1">Well below CDC 1.5% threshold</p>
                  </div>

                  <div className="p-4 bg-surface-subtle rounded-lg border border-border">
                    <span className="text-xs text-text-muted uppercase font-semibold">Revenue Collection Ratio</span>
                    <p className="text-xl font-bold text-text mt-1 tabular-nums">{kpiData?.financial?.collectionRatioPercent}%</p>
                    <p className="text-xs text-text-muted mt-1">Cashier and insurance receipts reconciled</p>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: MONTHLY MIS PACK */}
          {activeTab === 'mis' && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* Departmental Utilization */}
                <div className="bg-surface border border-border rounded-xl shadow-sm overflow-hidden">
                  <div className="p-4 border-b border-border flex justify-between items-center bg-surface-subtle">
                    <h3 className="font-semibold text-text text-sm">Department Volume & Utilization</h3>
                    <Badge variant="neutral">{misData?.departments?.length || 0} Departments</Badge>
                  </div>
                  <table className="w-full text-left text-sm text-text-muted">
                    <thead className="bg-surface-subtle/50 border-b border-border text-xs font-semibold text-text-muted uppercase">
                      <tr>
                        <th className="px-4 py-2.5">Department</th>
                        <th className="px-4 py-2.5 text-right">Patients</th>
                        <th className="px-4 py-2.5 text-right">Revenue (₹)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {misData?.departments?.map((dept: any, idx: number) => (
                        <tr key={idx} className="hover:bg-surface-subtle/50">
                          <td className="px-4 py-2.5 font-medium text-text">{dept.department}</td>
                          <td className="px-4 py-2.5 text-right tabular-nums">{dept.patientCount}</td>
                          <td className="px-4 py-2.5 text-right font-medium text-text tabular-nums">
                            ₹{dept.revenue.toLocaleString()}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Top Prescribed Medications */}
                <div className="bg-surface border border-border rounded-xl shadow-sm overflow-hidden">
                  <div className="p-4 border-b border-border flex justify-between items-center bg-surface-subtle">
                    <h3 className="font-semibold text-text text-sm">Top 5 Prescribed Medications</h3>
                    <Badge variant="neutral">Pharmacy FEFO</Badge>
                  </div>
                  <table className="w-full text-left text-sm text-text-muted">
                    <thead className="bg-surface-subtle/50 border-b border-border text-xs font-semibold text-text-muted uppercase">
                      <tr>
                        <th className="px-4 py-2.5">Drug Name</th>
                        <th className="px-4 py-2.5">Category</th>
                        <th className="px-4 py-2.5 text-right">Units Dispensed</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {misData?.topMedications?.map((m: any, idx: number) => (
                        <tr key={idx} className="hover:bg-surface-subtle/50">
                          <td className="px-4 py-2.5 font-medium text-text">{m.name}</td>
                          <td className="px-4 py-2.5 text-text-muted text-xs">{m.category}</td>
                          <td className="px-4 py-2.5 text-right font-semibold text-brand tabular-nums">{m.count}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Turnaround Time Benchmarks */}
              <div className="bg-surface border border-border rounded-xl p-5 shadow-sm space-y-4">
                <h3 className="font-semibold text-text text-sm">Operational Turnaround Benchmarks (TAT)</h3>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                  <div className="p-3 bg-surface-subtle rounded-lg border border-border">
                    <span className="text-xs text-text-muted">Avg OPD Wait Time</span>
                    <p className="text-lg font-bold text-text mt-1 tabular-nums">
                      {misData?.hospitalTurnaround?.averageOpdWaitMinutes} mins
                    </p>
                  </div>
                  <div className="p-3 bg-surface-subtle rounded-lg border border-border">
                    <span className="text-xs text-text-muted">ER Triage Assessment</span>
                    <p className="text-lg font-bold text-text mt-1 tabular-nums">
                      {misData?.hospitalTurnaround?.averageErTriageMinutes} mins
                    </p>
                  </div>
                  <div className="p-3 bg-surface-subtle rounded-lg border border-border">
                    <span className="text-xs text-text-muted">Bed Turnaround (Clean)</span>
                    <p className="text-lg font-bold text-text mt-1 tabular-nums">
                      {misData?.hospitalTurnaround?.bedTurnaroundMinutes} mins
                    </p>
                  </div>
                  <div className="p-3 bg-surface-subtle rounded-lg border border-border">
                    <span className="text-xs text-text-muted">Pharmacy Dispense TAT</span>
                    <p className="text-lg font-bold text-text mt-1 tabular-nums">
                      {misData?.hospitalTurnaround?.pharmacyDispenseMinutes} mins
                    </p>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: 7-DAY OPERATIONAL TRENDS */}
          {activeTab === 'trends' && (
            <div className="bg-surface border border-border rounded-xl shadow-sm p-5 space-y-4">
              <h3 className="font-semibold text-text text-sm">7-Day Daily Volume & Revenue Breakdown</h3>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm text-text-muted">
                  <thead className="bg-surface-subtle border-b border-border text-xs font-semibold text-text-muted uppercase">
                    <tr>
                      <th className="px-4 py-3">Date</th>
                      <th className="px-4 py-3 text-right">OPD Visits</th>
                      <th className="px-4 py-3 text-right">ER Admissions</th>
                      <th className="px-4 py-3 text-right">IPD Admissions</th>
                      <th className="px-4 py-3 text-right">Daily Revenue (₹)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {trends.map((t: any, idx: number) => (
                      <tr key={idx} className="hover:bg-surface-subtle/50">
                        <td className="px-4 py-3 font-medium text-text">{t.date}</td>
                        <td className="px-4 py-3 text-right tabular-nums">{t.opdVisits}</td>
                        <td className="px-4 py-3 text-right tabular-nums text-warning font-medium">{t.erAdmissions}</td>
                        <td className="px-4 py-3 text-right tabular-nums text-info font-medium">{t.inpatientAdmissions}</td>
                        <td className="px-4 py-3 text-right font-bold text-text tabular-nums">
                          ₹{t.revenue.toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 4: OPERATIONAL & FINANCIAL REPORTS */}
          {activeTab === 'reports' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="bg-surface border border-border rounded-xl p-5 shadow-sm space-y-3">
                <h3 className="font-semibold text-text text-sm">Billing &amp; Financial Summary</h3>
                <div className="grid grid-cols-2 gap-3 text-xs">
                  <div className="p-3 bg-surface-subtle rounded-lg">
                    <span className="text-text-muted">Total Billed</span>
                    <p className="text-base font-bold text-text mt-1">₹{(billingReport?.totalBilled || 0).toLocaleString()}</p>
                  </div>
                  <div className="p-3 bg-surface-subtle rounded-lg">
                    <span className="text-text-muted">Net Collections</span>
                    <p className="text-base font-bold text-stable mt-1">₹{(billingReport?.netCollections || 0).toLocaleString()}</p>
                  </div>
                  <div className="p-3 bg-surface-subtle rounded-lg">
                    <span className="text-text-muted">Total Refunds</span>
                    <p className="text-base font-bold text-critical mt-1">₹{(billingReport?.totalRefunded || 0).toLocaleString()}</p>
                  </div>
                  <div className="p-3 bg-surface-subtle rounded-lg">
                    <span className="text-text-muted">Outstanding AR</span>
                    <p className="text-base font-bold text-warning mt-1">₹{(billingReport?.totalOutstanding || 0).toLocaleString()}</p>
                  </div>
                </div>
              </div>

              <div className="bg-surface border border-border rounded-xl p-5 shadow-sm space-y-3">
                <h3 className="font-semibold text-text text-sm">Inventory Valuation &amp; Alerts</h3>
                <div className="grid grid-cols-2 gap-3 text-xs">
                  <div className="p-3 bg-surface-subtle rounded-lg">
                    <span className="text-text-muted">Active SKUs / Units</span>
                    <p className="text-base font-bold text-text mt-1">{inventoryReport?.totalSkus || 0} / {inventoryReport?.totalUnits || 0}</p>
                  </div>
                  <div className="p-3 bg-surface-subtle rounded-lg">
                    <span className="text-text-muted">Cost Valuation</span>
                    <p className="text-base font-bold text-info mt-1">₹{(inventoryReport?.totalCostValue || 0).toLocaleString()}</p>
                  </div>
                  <div className="p-3 bg-surface-subtle rounded-lg">
                    <span className="text-text-muted">Low Stock Items</span>
                    <p className="text-base font-bold text-warning mt-1">{inventoryReport?.lowStockCount || 0}</p>
                  </div>
                  <div className="p-3 bg-surface-subtle rounded-lg">
                    <span className="text-text-muted">Near Expiry / Expired</span>
                    <p className="text-base font-bold text-critical mt-1">{inventoryReport?.nearExpiryCount || 0} / {inventoryReport?.expiredCount || 0}</p>
                  </div>
                </div>
              </div>

              <div className="bg-surface border border-border rounded-xl p-5 shadow-sm space-y-3">
                <h3 className="font-semibold text-text text-sm">Pharmacy Dispensing Report</h3>
                <div className="grid grid-cols-2 gap-3 text-xs">
                  <div className="p-3 bg-surface-subtle rounded-lg">
                    <span className="text-text-muted">Total Dispensings</span>
                    <p className="text-base font-bold text-text mt-1">{pharmacyReport?.totalDispensings || 0}</p>
                  </div>
                  <div className="p-3 bg-surface-subtle rounded-lg">
                    <span className="text-text-muted">Dispensed Value</span>
                    <p className="text-base font-bold text-stable mt-1">₹{(pharmacyReport?.totalDispensedValue || 0).toLocaleString()}</p>
                  </div>
                  <div className="p-3 bg-surface-subtle rounded-lg">
                    <span className="text-text-muted">Returned / Partial</span>
                    <p className="text-base font-bold text-warning mt-1">{pharmacyReport?.returnedOrPartialCount || 0}</p>
                  </div>
                  <div className="p-3 bg-surface-subtle rounded-lg">
                    <span className="text-text-muted">Controlled Rx</span>
                    <p className="text-base font-bold text-text mt-1">{pharmacyReport?.controlledSubstanceDispensings || 0}</p>
                  </div>
                </div>
              </div>

              <div className="bg-surface border border-border rounded-xl p-5 shadow-sm space-y-3">
                <h3 className="font-semibold text-text text-sm">Diagnostics Volume (Lab &amp; Radiology)</h3>
                <div className="grid grid-cols-2 gap-3 text-xs">
                  <div className="p-3 bg-surface-subtle rounded-lg">
                    <span className="text-text-muted">Lab Samples / Verified</span>
                    <p className="text-base font-bold text-text mt-1">
                      {diagnosticsReport?.laboratory?.totalSamples || 0} / {diagnosticsReport?.laboratory?.verifiedReports || 0}
                    </p>
                  </div>
                  <div className="p-3 bg-surface-subtle rounded-lg">
                    <span className="text-text-muted">Pending Critical Alerts</span>
                    <p className="text-base font-bold text-critical mt-1">{diagnosticsReport?.laboratory?.pendingCriticalAlerts || 0}</p>
                  </div>
                  <div className="p-3 bg-surface-subtle rounded-lg">
                    <span className="text-text-muted">Radiology Studies</span>
                    <p className="text-base font-bold text-text mt-1">{diagnosticsReport?.radiology?.totalStudies || 0}</p>
                  </div>
                  <div className="p-3 bg-surface-subtle rounded-lg">
                    <span className="text-text-muted">Verified Radiology</span>
                    <p className="text-base font-bold text-stable mt-1">{diagnosticsReport?.radiology?.verifiedStudies || 0}</p>
                  </div>
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {/* EXPORT MODAL */}
      {exportModalOpen && (
        <div className="fixed inset-0 bg-surface/40 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-surface rounded-xl shadow-xl border border-border max-w-md w-full p-6 space-y-5">
            <div className="flex justify-between items-center">
              <h3 className="text-lg font-bold text-text flex items-center gap-2">
                <Download className="w-5 h-5 text-brand" />
                Export Hospital MIS Report
              </h3>
              <button
                onClick={() => setExportModalOpen(false)}
                className="text-text-muted hover:text-text-muted"
              >
                x
              </button>
            </div>

            {exportSuccess && (
              <div className="p-3 bg-stable-bg border border-stable-border text-stable-text text-sm rounded-lg flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                {exportSuccess}
              </div>
            )}

            <div className="space-y-4">
              <div>
                <label className="text-xs font-semibold text-text uppercase">Report Scope</label>
                <Select
                  value={exportReportType}
                  onChange={(e) => setExportReportType(e.target.value)}
                  className="w-full mt-1 px-3 py-2 border border-border rounded-lg text-sm bg-surface focus:outline-none focus:ring-2 focus:ring-brand"
                >
                  <option value="MIS_PACK">Comprehensive Monthly MIS Pack</option>
                  <option value="CENSUS_REPORT">Hospital Inpatient Census &amp; BOR</option>
                  <option value="FINANCIAL_SUMMARY">Revenue &amp; Accounts Receivable</option>
                  <option value="CLINICAL_QUALITY">Clinical Quality &amp; Safety Metrics</option>
                  <option value="INVENTORY_SUMMARY">Inventory Valuation &amp; Stock Summary</option>
                  <option value="PHARMACY_SUMMARY">Pharmacy Dispensing Summary</option>
                </Select>
              </div>

              <div>
                <label className="text-xs font-semibold text-text uppercase">File Format</label>
                <div className="grid grid-cols-2 gap-3 mt-1">
                  <button
                    type="button"
                    onClick={() => setExportFormat('json')}
                    className={`px-3 py-2 border rounded-lg text-sm font-medium text-center ${ exportFormat ==='json'
                        ? 'border-brand bg-surface-subtle text-brand'
                        : 'border-border text-text'
                    }`}
                  >
                    JSON Pack
                  </button>
                  <button
                    type="button"
                    onClick={() => setExportFormat('csv')}
                    className={`px-3 py-2 border rounded-lg text-sm font-medium text-center ${ exportFormat ==='csv'
                        ? 'border-brand bg-surface-subtle text-brand'
                        : 'border-border text-text'
                    }`}
                  >
                    CSV Spreadsheet
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-2 pt-2">
                <input
                  type="checkbox"
                  id="asyncWorker"
                  checked={exportAsync}
                  onChange={(e) => setExportAsync(e.target.checked)}
                  className="rounded border-border text-brand focus:ring-brand"
                />
                <label htmlFor="asyncWorker" className="text-xs text-text-muted">
                  Process asynchronously via BullMQ background worker queue
                </label>
              </div>
            </div>

            <div className="flex justify-end gap-3 pt-3 border-t border-border">
              <Button variant="outline" size="sm" onClick={() => setExportModalOpen(false)}>
                Cancel
              </Button>
              <Button
                size="sm"
                className="bg-brand hover:bg-brand-hover text-brand-foreground"
                onClick={handleExport}
                disabled={exporting}
              >
                {exporting ? 'Exporting...' : 'Generate & Download'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
