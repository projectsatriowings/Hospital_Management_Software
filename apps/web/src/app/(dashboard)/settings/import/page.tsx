'use client';

import React, { useState } from 'react';
import {
  Button,
  Badge,
  ErrorState,
} from '@enterprise-hms/ui';
import {
  FileSpreadsheet,
  Upload,
  CheckCircle2,
  AlertTriangle,
  FileText,
  RotateCcw,
  Download,
} from 'lucide-react';
import { platformApi } from '@/lib/api';

const HEADER_TEMPLATES: Record<string, string> = {
  patients: `mrn,firstName,lastName,gender,dateOfBirth,mobile,email,bloodGroup`,
  items: `itemCode,name,category,unit,unitPrice,reorderLevel`,
  tariffs: `code,name,department,standardRate,taxPercent`,
  staff: `employeeCode,firstName,lastName,email,role,department,designation`,
};

export default function CsvImportPage() {
  const [domain, setDomain] = useState<'patients' | 'items' | 'tariffs' | 'staff'>('patients');
  const [csvContent, setCsvContent] = useState('');
  const [report, setReport] = useState<any>(null);
  const [confirmCommit, setConfirmCommit] = useState(false);
  const [loading, setLoading] = useState(false);
  const [commitMessage, setCommitMessage] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleDomainChange = (newDomain: 'patients' | 'items' | 'tariffs' | 'staff') => {
    setDomain(newDomain);
    setCsvContent('');
    setReport(null);
    setConfirmCommit(false);
    setCommitMessage(null);
    setErrorMsg(null);
  };

  const handleValidate = async () => {
    try {
      setLoading(true);
      setCommitMessage(null);
      setErrorMsg(null);
      const res = await platformApi.validateCsv(domain, csvContent);
      setReport(res.data);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Validation failed');
    } finally {
      setLoading(false);
    }
  };

  const canCommit =
    Boolean(report) &&
    Number(report?.validRows || 0) > 0 &&
    Number(report?.invalidRows || 0) === 0 &&
    confirmCommit;

  const handleCommit = async () => {
    if (!canCommit) return;
    try {
      setLoading(true);
      setErrorMsg(null);
      const res = await platformApi.commitCsv(domain, csvContent);
      setCommitMessage(res.message || 'CSV records successfully committed to hospital database');
      setReport(null);
      setConfirmCommit(false);
      setCsvContent('');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Commit failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-2xl font-bold text-text tracking-tight flex items-center gap-2">
          <FileSpreadsheet className="w-7 h-7 text-brand" />
          Hospital Onboarding Data Import
        </h1>
        <p className="text-text-muted text-sm mt-1">
          Bulk import master records for fast hospital onboarding with schema validation and discrepancy reports.
        </p>
      </div>

      {/* Domain Selector Tabs */}
      <div className="flex border-b border-border">
        {[
          { id: 'patients', label: '1. Master Patients' },
          { id: 'items', label: '2. Items & Medications' },
          { id: 'tariffs', label: '3. Charge Master & Tariffs' },
          { id: 'staff', label: '4. Staff & Roster' },
        ].map((tab) => (
          <button
            key={tab.id}
            onClick={() => handleDomainChange(tab.id as any)}
            className={`px-4 py-2 text-sm font-medium border-b-2 -mb-px ${ domain === tab.id ?'border-brand text-brand font-semibold'
                : 'border-transparent text-text-muted hover:text-text'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {errorMsg && (
        <div role="alert" className="p-4 bg-critical-bg border border-critical-border text-critical-text text-sm rounded-xl flex items-center gap-2">
          <AlertTriangle className="w-5 h-5 text-critical shrink-0" />
          <span className="font-medium">{errorMsg}</span>
        </div>
      )}

      {commitMessage && (
        <div className="p-4 bg-stable-bg border border-stable-border text-stable-text text-sm rounded-xl flex items-center gap-2">
          <CheckCircle2 className="w-5 h-5 text-stable shrink-0" />
          <span className="font-medium">{commitMessage}</span>
        </div>
      )}

      {/* CSV Input Area */}
      <div className="bg-surface border border-border rounded-xl p-5 shadow-sm space-y-4">
        <div className="flex justify-between items-center">
          <label className="text-xs font-semibold text-text uppercase flex items-center gap-2">
            <FileText className="w-4 h-4 text-text-muted" />
            CSV Data Content (Comma-Separated Values)
          </label>
          <button
            type="button"
            onClick={() => {
              setCsvContent(HEADER_TEMPLATES[domain] + '\n');
              setReport(null);
              setConfirmCommit(false);
            }}
            className="text-xs text-brand hover:text-brand font-medium flex items-center gap-1"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Insert Header Template
          </button>
        </div>

        <textarea
          rows={8}
          value={csvContent}
          onChange={(e) => {
            setCsvContent(e.target.value);
            setReport(null);
            setConfirmCommit(false);
          }}
          className="w-full font-mono text-xs p-3 border border-border rounded-lg bg-surface-subtle/50 focus:bg-surface focus:outline-none focus:ring-2 focus:ring-brand"
        />
        {domain === 'patients' && (
          <p className="text-xs text-text-muted">
            Valid values — <span className="font-medium text-text">gender</span>: MALE, FEMALE, OTHER ·{' '}
            <span className="font-medium text-text">dateOfBirth</span>: YYYY-MM-DD ·{' '}
            <span className="font-medium text-text">bloodGroup</span>: A+, A-, B+, B-, AB+, AB-, O+, O- (also accepts A_POSITIVE, B_POSITIVE, etc.)
          </p>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-border bg-surface-subtle hover:bg-surface-raised text-xs font-medium text-text cursor-pointer">
            <span>Upload .csv file</span>
            <input
              type="file"
              accept=".csv,text/csv"
              className="sr-only"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                const text = await file.text();
                setCsvContent(text);
                setReport(null);
                setConfirmCommit(false);
              }}
            />
          </label>
          <span className="text-xs text-text-muted">or paste CSV rows below</span>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2">
          <div className="space-y-2">
            <p className="text-xs text-text-muted">
              Upload or paste CSV data, then click Dry-Run Validate. Commit stays disabled until 0 errors are found and confirmed.
            </p>
            {report && Number(report?.validRows || 0) > 0 && Number(report?.invalidRows || 0) === 0 && (
              <label className="flex items-center gap-2 text-xs text-text cursor-pointer">
                <input
                  type="checkbox"
                  checked={confirmCommit}
                  onChange={(e) => setConfirmCommit(e.target.checked)}
                />
                <span>I confirm importing {report.validRows} validated {domain} row(s) into this hospital database.</span>
              </label>
            )}
          </div>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setCsvContent(HEADER_TEMPLATES[domain] + '\n');
                setReport(null);
                setConfirmCommit(false);
              }}
              disabled={loading}
            >
              Insert Headers
            </Button>
            <Button variant="outline" size="sm" onClick={handleValidate} disabled={loading || !csvContent.trim()}>
              Dry-Run Validate
            </Button>
            <Button
              size="sm"
              onClick={handleCommit}
              disabled={loading || !canCommit}
              className={
                loading || !canCommit
                  ? 'opacity-50 cursor-not-allowed bg-surface-subtle text-text-muted border border-border'
                  : 'bg-brand hover:bg-brand-hover text-brand-foreground'
              }
            >
              <Upload className="w-4 h-4 mr-1.5" />
              Commit Import
            </Button>
          </div>
        </div>
      </div>

      {/* Validation Report */}
      {report && (
        <div className="bg-surface border border-border rounded-xl shadow-sm overflow-hidden space-y-4">
          <div className="p-4 bg-surface-subtle border-b border-border flex justify-between items-center">
            <h3 className="font-semibold text-text text-sm">Validation Report Summary</h3>
            <div className="flex gap-2">
              <Badge variant="neutral">{report.totalRows} Total Rows</Badge>
              <Badge variant="stable">{report.validRows} Valid Rows</Badge>
              {report.invalidRows > 0 && <Badge variant="critical">{report.invalidRows} Errors</Badge>}
            </div>
          </div>

          <div className="p-4 space-y-4">
            {report.errors.length > 0 ? (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-xs font-semibold text-critical-text uppercase flex items-center gap-1">
                    <AlertTriangle className="w-4 h-4" />
                    Validation Discrepancies ({report.errors.length})
                  </h4>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      const header = 'row,field,value,message';
                      const lines = report.errors.map((err: any) =>
                        [err.row, err.field, err.value ?? '', err.message]
                          .map((v) => `"${String(v).replace(/"/g, '""')}"`)
                          .join(',')
                      );
                      const blob = new Blob([[header, ...lines].join('\n')], { type: 'text/csv;charset=utf-8;' });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = `import-errors-${domain}.csv`;
                      a.click();
                      URL.revokeObjectURL(url);
                    }}
                  >
                    <Download className="w-3.5 h-3.5 mr-1" />
                    Download Error Report
                  </Button>
                </div>
                <div className="border border-critical-border rounded-lg overflow-hidden">
                  <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs text-text-muted">
                    <thead className="bg-critical-bg text-critical-text font-semibold border-b border-critical-border">
                      <tr>
                        <th className="px-3 py-2">Row</th>
                        <th className="px-3 py-2">Field</th>
                        <th className="px-3 py-2">Input Value</th>
                        <th className="px-3 py-2">Error Description</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {report.errors.map((err: any, idx: number) => (
                        <tr key={idx} className="hover:bg-critical-bg/50">
                          <td className="px-3 py-2 font-bold text-text">{err.row}</td>
                          <td className="px-3 py-2 font-mono text-brand">{err.field}</td>
                          <td className="px-3 py-2 text-text-muted font-mono">{err.value || '<empty>'}</td>
                          <td className="px-3 py-2 text-critical-text">{err.message}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  </div>
                </div>
              </div>
            ) : report.totalRows === 0 || report.validRows === 0 ? (
              <div className="p-3 bg-warning-bg border border-warning-border text-warning-text text-xs rounded-lg flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-warning shrink-0" />
                No data rows found in CSV (header-only or empty). Add at least 1 data row and run Dry-Run Validate before committing.
              </div>
            ) : (
              <div className="p-3 bg-stable-bg text-stable-text text-xs rounded-lg flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-stable" />
                All {report.validRows} rows passed schema validation and are ready for database commit.
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
