'use client';

import React, { useState, useEffect, Suspense } from 'react';
import { useParams, useSearchParams } from 'next/navigation';
import { FlaskConical, Printer, Clock, AlertCircle, CheckCircle2 } from 'lucide-react';
import { publicReportApi } from '@/lib/api';
import { formatDateTimeIN } from '@/lib/dateFormat';
import { Button } from '@enterprise-hms/ui';

function flagStyle(flag: string): { label: string; className: string } {
  switch (flag) {
    case 'CRITICAL_LOW':
    case 'CRITICAL_HIGH':
    case 'CRITICAL':
      return { label: 'Critical', className: 'bg-critical-bg text-critical-text border-critical-border' };
    case 'LOW':
      return { label: 'Low', className: 'bg-warning-bg text-warning-text border-warning-border' };
    case 'HIGH':
      return { label: 'High', className: 'bg-warning-bg text-warning-text border-warning-border' };
    case 'ABNORMAL':
      return { label: 'Abnormal', className: 'bg-warning-bg text-warning-text border-warning-border' };
    default:
      return { label: 'Normal', className: 'bg-stable-bg text-stable-text border-stable-border' };
  }
}

function PublicReportContent() {
  const params = useParams();
  const searchParams = useSearchParams();
  const sampleId = String(params?.sampleId || '');
  const token = searchParams?.get('token') || '';
  const [report, setReport] = useState<any | null>(null);
  const [uploadedUrl, setUploadedUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!sampleId) return;
    (async () => {
      try {
        const res = await publicReportApi.getReport(sampleId, token);
        setReport(res.data);
        if (res.data?.uploadedReport?.fileUrl) {
          const apiOrigin = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1').replace(/\/api\/v1\/?$/, '');
          const fullUrl = `${apiOrigin}${res.data.uploadedReport.fileUrl}`;
          const authToken =
            (typeof window !== 'undefined' &&
              (localStorage.getItem('hms_access_token') || sessionStorage.getItem('hms_access_token'))) ||
            '';
          fetch(fullUrl, {
            credentials: 'include',
            headers: authToken ? { Authorization: `Bearer ${authToken}` } : {},
          })
            .then((r) => (r.ok ? r.blob() : null))
            .then((blob) => {
              if (blob) setUploadedUrl(URL.createObjectURL(blob));
            })
            .catch(() => {});
        }
      } catch (err: any) {
        setError(err.message || 'Report not found');
      } finally {
        setLoading(false);
      }
    })();
  }, [sampleId, token]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <p className="text-text-muted text-sm">Loading your report...</p>
      </div>
    );
  }

  if (error || !report) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background p-4">
        <div className="bg-surface rounded-2xl shadow-lg p-8 max-w-md w-full text-center space-y-3">
          <AlertCircle className="w-10 h-10 text-critical mx-auto" />
          <h1 className="text-lg font-bold text-text">Report Not Found</h1>
          <p className="text-sm text-text-muted">
            We could not find a report for this link. Please check the link or contact the hospital laboratory.
          </p>
        </div>
      </div>
    );
  }

  if (!report.ready) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background p-4">
        <div className="bg-surface rounded-2xl shadow-lg p-8 max-w-md w-full text-center space-y-3">
          <Clock className="w-10 h-10 text-warning mx-auto" />
          <h1 className="text-lg font-bold text-text">Report In Progress</h1>
          <p className="text-sm text-text-muted">
            Your sample <span className="font-mono font-semibold">{report.sampleId}</span> is being processed
            (status: {report.status}). Please check this link again later.
          </p>
        </div>
      </div>
    );
  }

  if (report.uploadedReport?.mimeType === 'application/pdf' && uploadedUrl) {
    return (
      <iframe
        src={`${uploadedUrl}#navpanes=0`}
        title={report.uploadedReport.fileName}
        className="w-screen h-screen border-0 block"
      />
    );
  }

  const patientName = `${report.patient?.firstName || ''} ${report.patient?.lastName || ''}`.trim();
  const collected = report.collectionTime ? formatDateTimeIN(report.collectionTime) : '-';
  const verified = report.verifiedAt ? formatDateTimeIN(report.verifiedAt) : '-';

  return (
    <div className="min-h-screen bg-background py-8 px-4">
      <div className="max-w-2xl mx-auto bg-surface rounded-2xl shadow-lg overflow-hidden">
        <div className="bg-brand text-brand-foreground p-6">
          <div className="flex items-center space-x-2">
            <FlaskConical className="w-6 h-6" />
            <h1 className="text-xl font-bold">{report.hospitalName}</h1>
          </div>
          <p className="text-brand-foreground/80 text-sm mt-1">Laboratory Report</p>
        </div>

        <div className="p-6 space-y-5">
          <div className="grid grid-cols-2 gap-3 text-sm">
            <div>
              <div className="text-text-subtle text-xs uppercase font-semibold">Patient</div>
              <div className="font-semibold text-text">{patientName || '-'}</div>
              <div className="text-text-muted text-xs">
                {report.patient?.mrn || report.patient?.mrnMasked || ''} {report.patient?.gender ? `· ${report.patient.gender}` : ''}
              </div>
            </div>
            <div>
              <div className="text-text-subtle text-xs uppercase font-semibold">Sample ID</div>
              <div className="font-mono font-semibold text-text">{report.sampleId}</div>
              <div className="text-text-muted text-xs">Collected: {collected}</div>
            </div>
            <div>
              <div className="text-text-subtle text-xs uppercase font-semibold">Test</div>
              <div className="font-semibold text-text">{report.testName}</div>
            </div>
            <div>
              <div className="text-text-subtle text-xs uppercase font-semibold">Verified</div>
              <div className="text-text flex items-center">
                <CheckCircle2 className="w-4 h-4 text-stable mr-1" /> {verified}
              </div>
            </div>
          </div>

          {(report.results?.length > 0 || !report.uploadedReport) && (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-left text-xs uppercase text-text-subtle">
                  <th className="py-2 pr-2">Parameter</th>
                  <th className="py-2 pr-2">Result</th>
                  <th className="py-2 pr-2">Reference Range</th>
                  <th className="py-2">Status</th>
                </tr>
              </thead>
              <tbody>
                {(report.results || []).map((r: any, i: number) => {
                  const f = flagStyle(r.flag);
                  return (
                    <tr key={i} className="border-b border-border-subtle">
                      <td className="py-2.5 pr-2 font-medium text-text">{r.parameter}</td>
                      <td className="py-2.5 pr-2 text-text">
                        <span className="font-bold">{r.value}</span> {r.unit}
                      </td>
                      <td className="py-2.5 pr-2 text-text-muted">{r.referenceRange || '-'}</td>
                      <td className="py-2.5">
                        <span className={`inline-block px-2 py-0.5 rounded-full border text-xs font-semibold ${f.className}`}>
                          {f.label}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              </table>
            </div>
          )}

          {report.uploadedReport && (
            <div className="border border-border rounded-lg p-4 space-y-3 bg-surface-subtle">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-text">
                  Uploaded Lab Report: {report.uploadedReport.fileName}
                </span>
                {uploadedUrl && (
                  <a
                    href={uploadedUrl}
                    download={report.uploadedReport.fileName}
                    className="text-xs font-semibold text-brand hover:underline"
                  >
                    Download File
                  </a>
                )}
              </div>
              {uploadedUrl && report.uploadedReport.mimeType?.startsWith('image/') && (
                <img
                  src={uploadedUrl}
                  alt={report.uploadedReport.fileName}
                  className="max-h-[600px] w-auto mx-auto rounded border border-border object-contain"
                />
              )}
              {uploadedUrl && report.uploadedReport.mimeType === 'application/pdf' && (
                <iframe
                  src={uploadedUrl}
                  title={report.uploadedReport.fileName}
                  className="w-full h-[650px] rounded border border-border"
                />
              )}
            </div>
          )}

          <p className="text-xs text-text-subtle">
            This is an electronically verified report. Please consult your doctor for interpretation of results.
          </p>

          <div className="flex justify-end print:hidden">
            <Button onClick={() => window.print()}>
              <Printer className="w-4 h-4 mr-1.5" /> Print Report
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function PublicReportPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-background">
          <p className="text-text-muted text-sm">Loading your report...</p>
        </div>
      }
    >
      <PublicReportContent />
    </Suspense>
  );
}
