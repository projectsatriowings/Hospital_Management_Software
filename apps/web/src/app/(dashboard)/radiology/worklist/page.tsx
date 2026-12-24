'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { radiologyApi, patientsApi, invalidateClientGetCache } from '@/lib/api';
import { formatDateIN, formatDateTimeIN, formatStatusLabel } from '@/lib/dateFormat';
import { useUserPermissions } from '@/lib/useUserPermissions';
import { useHospitalProfile } from '@/lib/hospitalProfile';
import { AutoSyncBadge } from '@/components/AutoSyncBadge';
import { Badge, Button, Input, Select, TableSkeletonRows } from '@enterprise-hms/ui';

function openRadiologyPrintWindow(study: any, hospitalName: string) {
  const pat = study?.orderItem?.order?.patient || study?.patient || {};
  const rep = study?.report || {};
  const esc = (v: any) =>
    String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  const fmtDt = (d: any) =>
    d ? formatDateTimeIN(d) : '—';
  const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Radiology Report - ${esc(study.studyNumber)}</title>
  <style>
    @page { size: A4; margin: 16mm; }
    body { font-family: Arial, sans-serif; color: black; font-size: 12px; line-height: 1.5; }
    .hdr { border-bottom: 2px solid black; padding-bottom: 8px; margin-bottom: 12px; }
    .hdr h1 { margin: 0; font-size: 16px; }
    .meta { display: grid; grid-template-columns: 1fr 1fr; gap: 6px 16px; background: whitesmoke; padding: 10px; border-radius: 6px; margin-bottom: 14px; }
    .sec { margin-bottom: 12px; }
    .sec h3 { margin: 0 0 4px; font-size: 11px; text-transform: uppercase; color: dimgray; }
    .sig { margin-top: 28px; border-top: 1px solid silver; padding-top: 10px; display: flex; justify-content: space-between; font-size: 11px; }
  </style>
</head>
<body>
  <div class="hdr">
    <h1>${esc(hospitalName || 'Hospital')} — Diagnostic Radiology Report</h1>
    <div>Study: ${esc(study.studyNumber)} &bull; Modality: ${esc(study.modality)}</div>
  </div>
  <div class="meta">
    <div><strong>Patient:</strong> ${esc(pat.firstName)} ${esc(pat.lastName)}</div>
    <div><strong>MRN:</strong> ${esc(pat.mrn)}</div>
    <div><strong>Procedure:</strong> ${esc(study.orderItem?.testName || `${study.modality} ${study.bodyPart || ''}`.trim())}</div>
    <div><strong>Status:</strong> ${esc(study.status)}</div>
    <div><strong>Reported:</strong> ${esc(fmtDt(rep.reportedAt))}</div>
    <div><strong>Verified:</strong> ${esc(fmtDt(rep.verifiedAt))}</div>
  </div>
  <div class="sec"><h3>Indication</h3><div>${esc(rep.clinicalIndication || rep.indication || 'None provided')}</div></div>
  <div class="sec"><h3>Technique</h3><div>${esc(rep.technique || 'Standard imaging protocol')}</div></div>
  <div class="sec"><h3>Findings</h3><div style="white-space:pre-line">${esc(rep.findings || 'No findings recorded')}</div></div>
  <div class="sec"><h3>Impression</h3><div style="white-space:pre-line;font-weight:bold">${esc(rep.impression || 'No impression recorded')}</div></div>
  <div class="sig">
    <span>Generated: ${esc(fmtDt(new Date()))}</span>
    <span>Authorized Signatory: ${esc(rep.verifiedByName || 'Radiologist')}</span>
  </div>
  <script>window.onload = function () { window.print(); };</script>
</body>
</html>`;
  const w = window.open('', '_blank', 'width=850,height=900');
  if (w) {
    w.document.open();
    w.document.write(html);
    w.document.close();
  }
}

function AuthenticatedRadiologyImage({
  fileUrl,
  fileName,
  mimeType,
}: {
  fileUrl: string;
  fileName: string;
  mimeType?: string;
}) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let url: string | null = null;
    const apiOrigin = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1').replace(/\/api\/v1\/?$/, '');
    const fullUrl = fileUrl.startsWith('http') ? fileUrl : `${apiOrigin}${fileUrl}`;
    const token =
      (typeof window !== 'undefined' &&
        (localStorage.getItem('hms_access_token') || sessionStorage.getItem('hms_access_token'))) ||
      '';

    fetch(fullUrl, {
      credentials: 'include',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
      .then((res) => {
        if (!res.ok) throw new Error('Failed to load image');
        return res.blob();
      })
      .then((blob) => {
        if (!active) return;
        url = URL.createObjectURL(blob);
        setObjectUrl(url);
      })
      .catch(() => {
        if (active) setFailed(true);
      });

    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [fileUrl]);

  if (failed) {
    return <span className="text-[11px] text-text-muted">Unable to load {fileName}</span>;
  }
  if (!objectUrl) {
    return <span className="text-[11px] text-text-muted">Loading {fileName}...</span>;
  }

  if (mimeType?.startsWith('image/')) {
    return (
      <img
        src={objectUrl}
        alt={fileName}
        onClick={() => window.open(objectUrl, '_blank')}
        className="max-h-56 rounded-lg border border-border object-contain bg-surface-subtle cursor-pointer hover:opacity-95"
        title="Click to open full size"
      />
    );
  }

  return (
    <a
      href={objectUrl}
      target="_blank"
      rel="noreferrer"
      download={fileName}
      className="inline-flex items-center gap-1.5 text-xs font-medium text-brand hover:underline"
    >
      {fileName}
    </a>
  );
}

export default function RadiologyWorklist() {
  const { can } = useUserPermissions();
  const hospitalName = useHospitalProfile()?.name || 'Hospital';
  const [studies, setStudies] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [pacsConfigured, setPacsConfigured] = useState(true);
  const [search, setSearch] = useState('');
  const [modalityFilter, setModalityFilter] = useState('ALL');

  // Order & Schedule modal state
  const [isOrderOpen, setIsOrderOpen] = useState(false);
  const [isSubmittingOrder, setIsSubmittingOrder] = useState(false);
  const [orderBanner, setOrderBanner] = useState<string | null>(null);
  const [orderModalError, setOrderModalError] = useState<string | null>(null);
  const [orderRepeatPrompt, setOrderRepeatPrompt] = useState<{ warning: string; reason: string } | null>(null);
  const [patients, setPatients] = useState<any[]>([]);
  const [orderForm, setOrderForm] = useState({
    patientId: '',
    modality: 'X-RAY',
    bodyPart: 'Chest',
    priority: 'ROUTINE' as 'ROUTINE' | 'URGENT' | 'STAT',
    clinicalIndication: '',
    price: '120',
  });
  const [schedulingStudy, setSchedulingStudy] = useState<any | null>(null);
  const [scheduleTime, setScheduleTime] = useState('');

  // Report modal state
  const [reportingStudy, setReportingStudy] = useState<any | null>(null);
  const [reportError, setReportError] = useState<string | null>(null);
  const [isSubmittingReport, setIsSubmittingReport] = useState(false);
  const [reportForm, setReportForm] = useState({
    indication: '',
    technique: '',
    findings: '',
    impression: '',
  });

  // View modal state
  const [viewingStudy, setViewingStudy] = useState<any | null>(null);

  // Images modal state (PACS-lite)
  const [imagesStudy, setImagesStudy] = useState<any | null>(null);
  const [studyImages, setStudyImages] = useState<any[]>([]);
  const [viewingImages, setViewingImages] = useState<any[]>([]);
  const [imageUrls, setImageUrls] = useState<Record<string, string>>({});
  const [uploadingImage, setUploadingImage] = useState(false);
  const [selectedImage, setSelectedImage] = useState<any | null>(null);

  useEffect(() => {
    if (!viewingStudy?.id) {
      setViewingImages([]);
      return;
    }
    let cancelled = false;
    radiologyApi
      .getStudyImages(viewingStudy.id)
      .then((res: any) => {
        if (!cancelled) setViewingImages(res.data || []);
      })
      .catch(() => {
        if (!cancelled) setViewingImages([]);
      });
    return () => {
      cancelled = true;
    };
  }, [viewingStudy?.id]);

  useEffect(() => {
    loadWorklist();
  }, []);

  useEffect(() => {
    if (error) return;
    const timer = setInterval(() => {
      if (
        typeof document !== 'undefined' &&
        document.visibilityState === 'visible' &&
        !reportingStudy &&
        !schedulingStudy &&
        !isOrderOpen &&
        !imagesStudy &&
        !viewingStudy
      ) {
        void loadWorklist(true);
      }
    }, 4000);
    return () => clearInterval(timer);
  }, [error, reportingStudy, schedulingStudy, isOrderOpen, imagesStudy, viewingStudy]);

  const formatIst = (value?: string | null) => {
    if (!value) return '—';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return '—';
    return formatDateTimeIN(d);
  };

  const loadWorklist = async (silent = false) => {
    try {
      if (!silent) setLoading(true);
      else setRefreshing(true);
      setError(null);
      const res: any = await radiologyApi.getWorklist({ limit: 50 });
      const list = res.data?.studies || res.data || [];
      setStudies(Array.isArray(list) ? list : []);
      if (res.pacsConfigured !== undefined) setPacsConfigured(res.pacsConfigured);
      setLastUpdated(new Date());
    } catch (err: any) {
      if (!silent) {
        setStudies((prev) => {
          if (prev.length === 0) {
            setError(err?.message || 'Failed to load radiology worklist.');
          } else {
            setActionError(err?.message || 'Failed to refresh radiology worklist.');
          }
          return prev;
        });
      }
    } finally {
      if (!silent) setLoading(false);
      setRefreshing(false);
    }
  };

  const handlePerform = async (studyId: string) => {
    try {
      setError(null);
      await radiologyApi.performStudy(studyId);
      setStudies((prev) =>
        prev.map((s) => (s.id === studyId ? { ...s, status: 'IN_PROGRESS' } : s))
      );
      setOrderBanner('Study marked In Progress — ready for image capture and reporting.');
      invalidateClientGetCache('/radiology');
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('hms:refresh-badges'));
      void loadWorklist(true);
    } catch (err: any) {
      setError(err.message || 'Failed to update study status.');
    }
  };

  const handleOpenReportModal = (study: any) => {
    setReportError(null);
    setReportingStudy(study);
    setReportForm({
      indication:
        study.report?.clinicalIndication ||
        study.report?.indication ||
        study.orderItem?.order?.notes ||
        '',
      technique: study.report?.technique || `${study.modality} standard multi-planar imaging`,
      findings: study.report?.findings || '',
      impression: study.report?.impression || '',
    });
  };

  const handleOpenOrderModal = async () => {
    setOrderModalError(null);
    setOrderRepeatPrompt(null);
    setIsOrderOpen(true);
    try {
      const res: any = await patientsApi.list({ limit: 50 });
      const list = res.data || [];
      setPatients(list);
      if (list.length > 0 && !orderForm.patientId) {
        setOrderForm((p) => ({ ...p, patientId: list[0].id }));
      }
    } catch {
      // ignore
    }
  };

  const submitRadiologyOrder = async (allowRepeat = false, repeatReason?: string) => {
    if (!orderForm.patientId || isSubmittingOrder) return;
    try {
      setIsSubmittingOrder(true);
      setOrderModalError(null);
      setError(null);
      const windowBucket = Math.floor(Date.now() / 30_000);
      const baseKey = `rad-worklist:${orderForm.patientId}:${orderForm.modality}:${orderForm.bodyPart}:${windowBucket}`;
      const idempotencyKey = repeatReason ? `${baseKey}:repeat:${repeatReason.trim().slice(0, 40)}` : baseKey;
      const res: any = await radiologyApi.createOrder({
        patientId: orderForm.patientId,
        modality: orderForm.modality,
        bodyPart: orderForm.bodyPart,
        priority: orderForm.priority,
        clinicalIndication: orderForm.clinicalIndication || undefined,
        price: parseFloat(orderForm.price) || 120,
        idempotencyKey,
        ...(allowRepeat ? { allowRepeat: true, repeatReason } : {}),
      });
      const orderId = res?.data?.id || 'Created';
      const studyNum = res?.data?.studies?.[0]?.studyNumber;
      const replayNote = res?.data?.idempotentReplay ? ' (duplicate click prevented)' : '';
      setOrderBanner(
        `Imaging order placed (Order ID: ${orderId}${studyNum ? `, Study: ${studyNum}` : ''})${replayNote}.`
      );
      setIsOrderOpen(false);
      setOrderRepeatPrompt(null);
      invalidateClientGetCache('/radiology');
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('hms:refresh-badges'));
      void loadWorklist(true);
    } catch (err: any) {
      if (err?.code === 'DUPLICATE_PENDING_ORDER' || err?.status === 409) {
        setOrderRepeatPrompt({
          warning: err?.message || 'A pending imaging order already exists for this encounter.',
          reason: '',
        });
      } else {
        setOrderModalError(err.message || 'Failed to place radiology order.');
      }
    } finally {
      setIsSubmittingOrder(false);
    }
  };

  const handleCreateOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitRadiologyOrder(false);
  };

  const handleScheduleStudy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!schedulingStudy || !scheduleTime) return;
    try {
      setError(null);
      await radiologyApi.scheduleStudy(schedulingStudy.id, { scheduledTime: new Date(scheduleTime).toISOString() });
      setSchedulingStudy(null);
      invalidateClientGetCache('/radiology');
      await loadWorklist(true);
    } catch (err: any) {
      setError(err.message || 'Failed to schedule study.');
    }
  };

  const handleSubmitReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reportingStudy || isSubmittingReport) return;
    const studyId = reportingStudy.id;
    try {
      setReportError(null);
      setIsSubmittingReport(true);
      const res: any = await radiologyApi.reportStudy(studyId, reportForm);
      setStudies((prev) =>
        prev.map((s) =>
          s.id === studyId
            ? { ...s, status: 'REPORTED', report: res?.data?.report || { ...s.report, ...reportForm, status: 'DRAFT' } }
            : s
        )
      );
      setReportingStudy(null);
      setOrderBanner('Diagnostic report saved.');
      invalidateClientGetCache('/radiology');
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('hms:refresh-badges'));
      void loadWorklist(true);
    } catch (err: any) {
      setReportError(
        err?.code === 'IMAGES_OR_ATTESTATION_REQUIRED'
          ? 'Upload at least one scan image first. Close this window, click Images, add the image, then write the report.'
          : err?.message || 'Failed to save diagnostic report.'
      );
    } finally {
      setIsSubmittingReport(false);
    }
  };

  const openImages = async (study: any) => {
    setImagesStudy(study);
    setSelectedImage(null);
    try {
      const res: any = await radiologyApi.getStudyImages(study.id);
      const imgs = res.data || [];
      setStudyImages(imgs);
      const urls: Record<string, string> = {};
      for (const img of imgs) {
        try {
          urls[img.id] = await radiologyApi.fetchImageObjectUrl(img.fileKey);
        } catch {
          // skip unloadable image
        }
      }
      setImageUrls(urls);
    } catch (err: any) {
      setError(err.message || 'Failed to load study images.');
    }
  };

  const handleUploadImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !imagesStudy) return;
    try {
      setUploadingImage(true);
      await radiologyApi.uploadStudyImage(imagesStudy.id, file);
      await openImages(imagesStudy);
      await loadWorklist();
    } catch (err: any) {
      setError(err.message || 'Image upload failed.');
    } finally {
      setUploadingImage(false);
      e.target.value = '';
    }
  };

  const handleDeleteImage = async (imageId: string) => {
    if (!imagesStudy) return;
    if (!confirm('Delete this image from the study?')) return;
    try {
      await radiologyApi.deleteStudyImage(imagesStudy.id, imageId);
      await openImages(imagesStudy);
      await loadWorklist();
    } catch (err: any) {
      setError(err.message || 'Failed to delete image.');
    }
  };

  const handleVerify = async (studyId: string) => {
    if (verifyingId) return;
    try {
      setVerifyingId(studyId);
      setActionError(null);
      await radiologyApi.verifyStudy(studyId);
      setStudies((prev) =>
        prev.map((s) =>
          s.id === studyId
            ? { ...s, status: 'VERIFIED', report: s.report ? { ...s.report, status: 'VERIFIED' } : s.report }
            : s
        )
      );
      setViewingStudy((prev: any) =>
        prev?.id === studyId
          ? { ...prev, status: 'VERIFIED', report: prev.report ? { ...prev.report, status: 'VERIFIED' } : prev.report }
          : prev
      );
      setOrderBanner('Radiology report signed & verified.');
      invalidateClientGetCache('/radiology');
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('hms:refresh-badges'));
      }
      void loadWorklist(true);
    } catch (err: any) {
      setActionError(err.message || 'Failed to verify radiology report.');
    } finally {
      setVerifyingId(null);
    }
  };

  const filteredStudies = studies.filter((study) => {
    const matchesModality = modalityFilter === 'ALL' || study.modality === modalityFilter;
    const patient = study.patient || study.orderItem?.order?.patient;
    const patientName = `${patient?.firstName || ''} ${patient?.lastName || ''}`.toLowerCase();
    const patientMrn = (patient?.mrn || '').toLowerCase();
    const studyNum = (study.studyNumber || '').toLowerCase();
    const testName = (study.orderItem?.testName || `${study.modality || ''} ${study.bodyPart || ''}`).toLowerCase();
    const query = search.toLowerCase();
    const matchesSearch = !search || patientName.includes(query) || patientMrn.includes(query) || studyNum.includes(query) || testName.includes(query);
    return matchesModality && matchesSearch;
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-text">Radiology Worklist & PACS</h1>
          <p className="text-sm text-text-muted mt-1">Manage modality acquisition, radiological review, and diagnostic reports</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <AutoSyncBadge
            lastUpdated={lastUpdated}
            refreshing={loading || refreshing}
            onRefresh={() => void loadWorklist()}
            intervalSeconds={4}
          />
          <Link href="/radiology">
            <Button variant="outline">Back to Dashboard</Button>
          </Link>
          {can('radiology.orders.create') && (
            <Button variant="secondary" onClick={handleOpenOrderModal}>+ New Imaging Order</Button>
          )}
        </div>
      </div>

      {!loading && !pacsConfigured && (
        <div className="p-3.5 rounded-xl bg-surface-subtle border border-border text-xs text-text flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Badge variant="neutral" size="sm">PACS Viewer Disabled</Badge>
            <span className="text-text-muted">
              External DICOM PACS URL is not configured; local PACS-lite scan image uploads and reporting remain active.
            </span>
          </div>
          {can('settings.update') && (
            <Link href="/settings/integrations" className="font-semibold text-brand hover:underline shrink-0">
              Configure in Integrations &rarr;
            </Link>
          )}
        </div>
      )}

      {orderBanner && (
        <div className="p-4 bg-stable-bg border border-stable-border text-stable-text text-sm rounded-lg flex items-center justify-between gap-2">
          <span>{orderBanner}</span>
          <button type="button" onClick={() => setOrderBanner(null)} className="text-xs underline">
            Dismiss
          </button>
        </div>
      )}

      {actionError && (
        <div
          role="alert"
          className="p-4 bg-critical-bg border border-critical-border text-critical-text text-sm rounded-lg flex items-center justify-between gap-2"
        >
          <span>{actionError}</span>
          <button type="button" onClick={() => setActionError(null)} className="text-xs underline">
            Dismiss
          </button>
        </div>
      )}

      {error && studies.length === 0 ? (
        <div
          role="alert"
          className="p-6 bg-critical-bg border border-critical-border text-critical-text rounded-xl flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4"
        >
          <div className="space-y-1">
            <p className="font-semibold text-sm">Unable to load radiology worklist</p>
            <p className="text-sm">{error}</p>
          </div>
          <Button variant="outline" size="sm" onClick={() => loadWorklist()}>
            Retry
          </Button>
        </div>
      ) : (
      <div className="bg-surface rounded-xl border border-border shadow-sm overflow-hidden">
        <div className="p-4 border-b border-border flex flex-col sm:flex-row justify-between gap-4 bg-surface-subtle">
          <div className="w-full sm:w-80">
            <Input
              placeholder="Search patient, MRN, or study..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="flex gap-2">
            <Select
              value={modalityFilter}
              onChange={(e) => setModalityFilter(e.target.value)}
              className="px-3 py-2 border border-border rounded-lg text-sm bg-surface text-text focus:outline-none focus:ring-2 focus:ring-brand"
            >
              <option value="ALL">All Modalities</option>
              <option value="X-RAY">X-Ray (CR/DX)</option>
              <option value="CT">Computed Tomography (CT)</option>
              <option value="MRI">Magnetic Resonance (MRI)</option>
              <option value="ULTRASOUND">Ultrasound (US)</option>
              <option value="MAMMOGRAPHY">Mammography (MG)</option>
            </Select>
          </div>
        </div>
        {loading && studies.length === 0 ? (
          <TableSkeletonRows rows={5} cols={7} />
        ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm text-text-muted">
            <thead className="bg-surface-subtle border-b border-border text-xs font-semibold uppercase text-text-muted">
              <tr>
                <th className="px-6 py-3">Study / Ordered (IST)</th>
                <th className="px-6 py-3">Patient</th>
                <th className="px-6 py-3">Modality & Procedure</th>
                <th className="px-6 py-3">Priority</th>
                <th className="px-6 py-3">Status</th>
                <th className="px-6 py-3">PACS Viewer</th>
                <th className="px-6 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {filteredStudies.map((study) => {
                const patient = study.patient || study.orderItem?.order?.patient;
                const doctor = study.orderItem?.order?.doctor;
                const priority = study.priority || study.orderItem?.order?.priority || 'ROUTINE';
                return (
                  <tr key={study.id} className="hover:bg-surface-subtle/50">
                    <td className="px-6 py-4">
                      <div className="font-mono font-medium text-text text-xs">{study.studyNumber}</div>
                      <div className="text-xs text-text-muted mt-0.5">
                        {formatDateTimeIN(study.orderedAt || study.createdAt)}
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      <div className="font-medium text-text">
                        {patient ? `${patient.firstName} ${patient.lastName}` : 'Unknown Patient'}
                      </div>
                      <div className="text-xs text-text-muted">
                        MRN: {patient?.mrn || 'N/A'} • Ref:{' '}
                        {doctor?.user
                          ? `Dr. ${[doctor.user.firstName, doctor.user.lastName].filter(Boolean).join(' ').replace(/^Dr\.?\s*/i, '') || 'Staff'}`
                          : 'Staff Clinician'}
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      <span className="font-semibold text-xs bg-surface-subtle px-2 py-0.5 rounded text-text">
                        {study.modality}
                      </span>
                      <div className="text-sm font-medium text-text mt-1">
                        {study.orderItem?.testName || `${study.modality} ${study.bodyPart || ''}`.trim() || 'Radiology Procedure'}
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      <Badge variant={priority === 'STAT' ? 'critical' : priority === 'URGENT' ? 'warning' : 'neutral'}>
                        {priority}
                      </Badge>
                    </td>
                    <td className="px-6 py-4">
                      <Badge
                        variant={
                          study.status === 'VERIFIED'
                            ? 'stable'
                            : study.status === 'REPORTED'
                            ? 'warning'
                            : study.status === 'IN_PROGRESS'
                            ? 'info'
                            : 'neutral'
                        }
                      >
                        {formatStatusLabel(study.status)}
                      </Badge>
                    </td>
                    <td className="px-6 py-4">
                      <div className="flex flex-col gap-1.5">
                      <Button variant="outline" size="sm" onClick={() => openImages(study)}>
                        Images ({study.images?.length || 0})
                      </Button>
                      {study.pacsUrl ? (
                        <a
                          href={study.pacsUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center text-xs font-semibold text-info hover:text-info-text underline"
                        >
                          Launch DICOM Web
                        </a>
                      ) : study.attachmentUrl ? (
                         <Button variant="outline" size="sm" onClick={() => setViewingStudy(study)}>View Attached Image</Button>
                      ) : !pacsConfigured ? (
                        <div className="flex flex-col gap-0.5">
                          <span className="text-xs font-medium text-text-muted">External DICOM: Not configured</span>
                          <span className="text-[11px] text-text-muted">Excluded unless configured · use Images for internal viewer.</span>
                        </div>
                      ) : (
                        <span className="text-xs text-text-muted">PACS unreachable</span>
                      )}
                      </div>
                    </td>
                    <td className="px-6 py-4 text-right">
                      <div className="flex flex-wrap items-center justify-end gap-2">
                      {study.status === 'SCHEDULED' && can('radiology.perform') && (
                        <>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setSchedulingStudy(study);
                              setScheduleTime(
                                study.scheduledTime
                                  ? new Date(study.scheduledTime).toISOString().slice(0, 16)
                                  : new Date().toISOString().slice(0, 16)
                              );
                            }}
                          >
                            Schedule
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => handlePerform(study.id)}
                          >
                            Perform Study
                          </Button>
                        </>
                      )}
                      {(study.status === 'IN_PROGRESS' || study.status === 'SCHEDULED') && can('radiology.report.create') && (
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() => handleOpenReportModal(study)}
                        >
                          Draft Report
                        </Button>
                      )}
                      {study.status === 'REPORTED' && (
                        <>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setViewingStudy(study)}
                          >
                            View Report
                          </Button>
                          {can('radiology.report.verify') ? (
                            <Button
                              size="sm"
                              variant="primary"
                              isLoading={verifyingId === study.id}
                              disabled={verifyingId !== null}
                              onClick={() => handleVerify(study.id)}
                            >
                              {verifyingId === study.id ? 'Verifying...' : 'Sign & Verify'}
                            </Button>
                          ) : (
                            <span
                              className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium bg-warning-bg text-warning-text border border-warning-border"
                              title="Only a user with report verification permission (radiology.report.verify) can sign and verify this report."
                            >
                              Awaiting Verification (Sign-off role required)
                            </span>
                          )}
                        </>
                      )}
                      {study.status === 'VERIFIED' && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setViewingStudy(study)}
                        >
                          View Report
                        </Button>
                      )}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {filteredStudies.length === 0 && !loading && (
                <tr>
                  <td colSpan={7} className="px-6 py-8 text-center text-text-muted text-sm">
                    No studies match the selected filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        )}
      </div>
      )}

      {/* Drafting Report Modal */}
      {reportingStudy && (
        <div className="fixed inset-0 bg-surface/40 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-surface rounded-xl shadow-xl max-w-2xl w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex justify-between items-center border-b pb-3">
              <div>
                <h3 className="font-semibold text-lg text-text">Radiology Diagnostic Report</h3>
                <p className="text-xs text-text-muted">
                  {reportingStudy.studyNumber} • {reportingStudy.modality} - {reportingStudy.orderItem?.testName}
                </p>
              </div>
              <button
                onClick={() => setReportingStudy(null)}
                className="text-text-muted hover:text-text-muted"
                aria-label="Close"
              >
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
              </button>
            </div>
            <form onSubmit={handleSubmitReport} className="space-y-4">
              <div>
                <label className="text-xs font-semibold text-text-muted uppercase">Indication</label>
                <Input
                  className="mt-1"
                  value={reportForm.indication}
                  onChange={(e) => setReportForm({ ...reportForm, indication: e.target.value })}
                  placeholder="e.g. Cough, fever, rule out pneumonia"
                  required
                />
              </div>
              <div>
                <label className="text-xs font-semibold text-text-muted uppercase">Technique</label>
                <Input
                  className="mt-1"
                  value={reportForm.technique}
                  onChange={(e) => setReportForm({ ...reportForm, technique: e.target.value })}
                  placeholder="e.g. PA and Lateral chest radiographs obtained with standard technique"
                />
              </div>
              <div>
                <label className="text-xs font-semibold text-text-muted uppercase">Findings</label>
                <textarea
                  className="w-full mt-1 p-2.5 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand"
                  rows={4}
                  value={reportForm.findings}
                  onChange={(e) => setReportForm({ ...reportForm, findings: e.target.value })}
                  placeholder="Detailed anatomical observations..."
                  required
                />
              </div>
              <div>
                <label className="text-xs font-semibold text-text-muted uppercase">Impression / Conclusion</label>
                <textarea
                  className="w-full mt-1 p-2.5 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand"
                  rows={2}
                  value={reportForm.impression}
                  onChange={(e) => setReportForm({ ...reportForm, impression: e.target.value })}
                  placeholder="Diagnostic impression summary..."
                  required
                />
              </div>
              {reportError && (
                <div
                  role="alert"
                  className="p-3 bg-critical-bg border border-critical-border text-critical-text text-sm rounded-lg"
                >
                  {reportError}
                </div>
              )}
              <div className="flex justify-end gap-3 pt-3 border-t">
                <Button type="button" variant="outline" onClick={() => setReportingStudy(null)}>
                  Cancel
                </Button>
                <Button type="submit" variant="primary" disabled={isSubmittingReport}>
                  {isSubmittingReport ? 'Saving...' : 'Submit Diagnostic Report'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* View Verified/Reported Study Modal */}
      {viewingStudy && (
        <div className="fixed inset-0 bg-surface/40 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-surface rounded-xl shadow-xl max-w-5xl w-full max-h-[90vh] overflow-y-auto p-6 space-y-4">
            <div className="flex justify-between items-center border-b pb-3">
              <div>
                <h3 className="font-semibold text-lg text-text">Diagnostic Radiology Report</h3>
                <p className="text-xs text-text-muted">
                  {viewingStudy.studyNumber} • {viewingStudy.modality}
                </p>
              </div>
              <button
                onClick={() => setViewingStudy(null)}
                className="text-text-muted hover:text-text-muted"
                aria-label="Close"
              >
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
              </button>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 text-sm">
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-2 p-3 bg-surface-subtle rounded-lg text-xs">
                  <div><span className="font-semibold text-text-muted">Patient:</span> {(viewingStudy.orderItem?.order?.patient || viewingStudy.patient)?.firstName} {(viewingStudy.orderItem?.order?.patient || viewingStudy.patient)?.lastName}</div>
                  <div><span className="font-semibold text-text-muted">MRN:</span> {(viewingStudy.orderItem?.order?.patient || viewingStudy.patient)?.mrn}</div>
                  <div><span className="font-semibold text-text-muted">Status:</span> {viewingStudy.status}</div>
                  <div><span className="font-semibold text-text-muted">Procedure:</span> {viewingStudy.orderItem?.testName || `${viewingStudy.modality} ${viewingStudy.bodyPart || ''}`.trim()}</div>
                  {(viewingStudy.report?.reportedAt || viewingStudy.report?.createdAt) && (
                    <div><span className="font-semibold text-text-muted">Reported:</span> {formatDateTimeIN(viewingStudy.report.reportedAt || viewingStudy.report.createdAt)}</div>
                  )}
                  {(viewingStudy.report?.reportedByName || viewingStudy.report?.reportedById) && (
                    <div>
                      <span className="font-semibold text-text-muted">Reported By:</span>{' '}
                      {viewingStudy.report.reportedByName || 'Clinical Staff'} ({viewingStudy.report.reportedByRole || 'Lab Technician / Reporter'})
                    </div>
                  )}
                  {viewingStudy.report?.verifiedAt && (
                    <div><span className="font-semibold text-text-muted">Verified:</span> {formatDateTimeIN(viewingStudy.report.verifiedAt)}</div>
                  )}
                  {(viewingStudy.report?.verifiedByName || viewingStudy.report?.verifiedById) && (
                    <div>
                      <span className="font-semibold text-text-muted">Verified By:</span>{' '}
                      {viewingStudy.report.verifiedByName || viewingStudy.report.verifiedById} ({viewingStudy.report.verifiedByRole || 'Doctor / Verifier'})
                    </div>
                  )}
                </div>
                <div>
                  <span className="font-semibold text-text text-xs uppercase block">Indication:</span>
                  <p className="text-text mt-1">{viewingStudy.report?.clinicalIndication || viewingStudy.report?.indication || 'None provided'}</p>
                </div>
                <div>
                  <span className="font-semibold text-text text-xs uppercase block">Technique:</span>
                  <p className="text-text mt-1">{viewingStudy.report?.technique || 'Standard imaging protocol'}</p>
                </div>
                <div>
                  <span className="font-semibold text-text text-xs uppercase block">Findings:</span>
                  <p className="text-text mt-1 whitespace-pre-line">{viewingStudy.report?.findings || 'No findings recorded'}</p>
                </div>
                <div>
                  <span className="font-semibold text-text text-xs uppercase block">Impression:</span>
                  <p className="text-text font-medium mt-1 whitespace-pre-line bg-info-bg p-2.5 rounded border border-info-border">
                    {viewingStudy.report?.impression || 'No impression recorded'}
                  </p>
                </div>
              </div>

              <div className="space-y-3 md:border-l md:pl-6 border-border">
                <span className="font-semibold text-text text-xs uppercase block">
                  Attached X-Ray / Radiology Images ({viewingImages.length}):
                </span>
                {viewingImages.length > 0 ? (
                  <div className="flex flex-wrap gap-3">
                    {viewingImages.map((img: any) => (
                      <div key={img.id} className="space-y-1">
                        <AuthenticatedRadiologyImage
                          fileUrl={img.fileUrl}
                          fileName={img.fileName}
                          mimeType={img.mimeType}
                        />
                        <p className="text-[11px] text-text-muted">{img.fileName}</p>
                      </div>
                    ))}
                  </div>
                ) : viewingStudy.attachmentUrl ? (
                  <img src={viewingStudy.attachmentUrl} alt="Radiology Attachment" className="max-w-full h-auto rounded-lg border border-border" />
                ) : (
                  <p className="text-xs text-text-muted">No images attached to this study.</p>
                )}
              </div>
            </div>
            <div className="flex justify-between items-center pt-3 border-t">
              {viewingStudy.pacsUrl ? (
                <a
                  href={viewingStudy.pacsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs font-semibold text-info hover:text-info-text underline"
                >
                  Open in PACS DICOM Viewer
                </a>
              ) : <div />}
              <div className="flex flex-wrap items-center gap-2 ml-auto">
                {viewingStudy.status !== 'VERIFIED' && (
                  <span className="text-xs font-medium text-warning-text bg-warning-bg border border-warning-border px-2.5 py-1 rounded">
                    Awaiting Verification — Final print locked until VERIFIED.
                  </span>
                )}
                <Button
                  variant="outline"
                  disabled={viewingStudy.status !== 'VERIFIED'}
                  onClick={() => openRadiologyPrintWindow(viewingStudy, hospitalName)}
                >
                  Print Report
                </Button>
                <Button variant="outline" onClick={() => setViewingStudy(null)}>
                  Close
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Study Images Modal (PACS-lite) */}
      {isOrderOpen && (
        <div className="fixed inset-0 bg-surface/40 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-surface rounded-xl shadow-xl border border-border max-w-md w-full p-6 space-y-4">
            <h3 className="font-semibold text-lg text-text">Place Radiology Imaging Order</h3>
            <form onSubmit={handleCreateOrder} className="space-y-3">
              {orderModalError && (
                <div className="p-2.5 rounded-lg bg-critical-bg border border-critical-border text-critical-text text-xs">
                  {orderModalError}
                </div>
              )}
              {orderRepeatPrompt && (
                <div className="p-3 rounded-lg border border-warning-border bg-warning-bg space-y-2 text-xs">
                  <p className="font-semibold text-warning-text">Pending Duplicate Order Detected</p>
                  <p className="text-warning-text">{orderRepeatPrompt.warning}</p>
                  <Input
                    placeholder="Enter clinical reason for intentional repeat (min 3 chars)..."
                    value={orderRepeatPrompt.reason}
                    onChange={(e) => setOrderRepeatPrompt((p) => (p ? { ...p, reason: e.target.value } : p))}
                    disabled={isSubmittingOrder}
                  />
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="primary"
                      isLoading={isSubmittingOrder}
                      disabled={isSubmittingOrder || orderRepeatPrompt.reason.trim().length < 3}
                      onClick={() => void submitRadiologyOrder(true, orderRepeatPrompt.reason.trim())}
                    >
                      Confirm Repeat Order
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={isSubmittingOrder}
                      onClick={() => setOrderRepeatPrompt(null)}
                    >
                      Cancel
                    </Button>
                  </div>
                </div>
              )}
              <div>
                <label className="text-xs font-semibold text-text-muted uppercase">Patient *</label>
                <Select
                  value={orderForm.patientId}
                  onChange={(e) => setOrderForm({ ...orderForm, patientId: e.target.value })}
                  className="w-full mt-1 px-3 py-2 border border-border rounded-lg text-sm bg-surface text-text"
                  required
                >
                  <option value="">-- Select Patient --</option>
                  {patients.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.firstName} {p.lastName} ({p.mrn})
                    </option>
                  ))}
                </Select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold text-text-muted uppercase">Modality</label>
                  <Select
                    value={orderForm.modality}
                    onChange={(e) => setOrderForm({ ...orderForm, modality: e.target.value })}
                    className="w-full mt-1 px-3 py-2 border border-border rounded-lg text-sm bg-surface text-text"
                  >
                    <option value="X-RAY">X-Ray</option>
                    <option value="CT">CT Scan</option>
                    <option value="MRI">MRI</option>
                    <option value="ULTRASOUND">Ultrasound</option>
                    <option value="MAMMOGRAPHY">Mammography</option>
                  </Select>
                </div>
                <div>
                  <label className="text-xs font-semibold text-text-muted uppercase">Priority</label>
                  <Select
                    value={orderForm.priority}
                    onChange={(e) => setOrderForm({ ...orderForm, priority: e.target.value as any })}
                    className="w-full mt-1 px-3 py-2 border border-border rounded-lg text-sm bg-surface text-text"
                  >
                    <option value="ROUTINE">Routine</option>
                    <option value="URGENT">Urgent</option>
                    <option value="STAT">STAT</option>
                  </Select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold text-text-muted uppercase">Body Part</label>
                  <Input
                    value={orderForm.bodyPart}
                    onChange={(e) => setOrderForm({ ...orderForm, bodyPart: e.target.value })}
                    required
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-text-muted uppercase">Price (₹)</label>
                  <Input
                    type="number"
                    min="0"
                    step="0.01"
                    value={orderForm.price}
                    onChange={(e) => setOrderForm({ ...orderForm, price: e.target.value })}
                    required
                  />
                </div>
              </div>
              <div>
                <label className="text-xs font-semibold text-text-muted uppercase">Clinical Indication</label>
                <Input
                  value={orderForm.clinicalIndication}
                  onChange={(e) => setOrderForm({ ...orderForm, clinicalIndication: e.target.value })}
                  placeholder="e.g. Persistent cough, rule out pneumonia"
                />
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-border">
                <Button type="button" variant="outline" disabled={isSubmittingOrder} onClick={() => setIsOrderOpen(false)}>Cancel</Button>
                <Button type="submit" variant="primary" isLoading={isSubmittingOrder} disabled={!orderForm.patientId || isSubmittingOrder}>Place Order</Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {schedulingStudy && (
        <div className="fixed inset-0 bg-surface/40 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-surface rounded-xl shadow-xl border border-border max-w-sm w-full p-6 space-y-4">
            <h3 className="font-semibold text-lg text-text">Schedule Study {schedulingStudy.studyNumber}</h3>
            <form onSubmit={handleScheduleStudy} className="space-y-3">
              <div>
                <label className="text-xs font-semibold text-text-muted uppercase">Scheduled Date &amp; Time *</label>
                <Input
                  type="datetime-local"
                  value={scheduleTime}
                  onChange={(e) => setScheduleTime(e.target.value)}
                  required
                />
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-border">
                <Button type="button" variant="outline" onClick={() => setSchedulingStudy(null)}>Cancel</Button>
                <Button type="submit" variant="primary">Save Schedule</Button>
              </div>
            </form>
          </div>
        </div>
      )}
      {imagesStudy && (
        <div className="fixed inset-0 bg-surface/40 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-surface rounded-xl shadow-xl max-w-3xl w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex justify-between items-center border-b pb-3">
              <div>
                <h3 className="font-semibold text-lg text-text">Study Images</h3>
                <p className="text-xs text-text-muted">
                  {imagesStudy.studyNumber} • {imagesStudy.modality} • {imagesStudy.orderItem?.testName}
                </p>
              </div>
              <button
                onClick={() => setImagesStudy(null)}
                className="text-text-muted hover:text-text-muted"
                aria-label="Close"
              >
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
              </button>
            </div>

            {selectedImage && imageUrls[selectedImage.id] && (
              <div className="space-y-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={imageUrls[selectedImage.id]}
                  alt={selectedImage.fileName}
                  className="w-full max-h-[50vh] object-contain bg-surface-subtle rounded-lg"
                />
                <p className="text-xs text-text-muted text-center">{selectedImage.fileName}</p>
              </div>
            )}

            {studyImages.length === 0 ? (
              <p className="text-sm text-text-muted text-center py-6">
                No images uploaded for this study yet. Upload the scan image (JPG/PNG) below.
              </p>
            ) : (
              <div className="grid grid-cols-3 sm:grid-cols-4 gap-3">
                {studyImages.map((img: any) => (
                  <div key={img.id} className="border border-border rounded-lg overflow-hidden">
                    {imageUrls[img.id] ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={imageUrls[img.id]}
                        alt={img.fileName}
                        className="w-full h-24 object-cover bg-surface-subtle cursor-pointer"
                        onClick={() => setSelectedImage(img)}
                      />
                    ) : (
                      <div className="w-full h-24 flex items-center justify-center bg-surface-subtle text-[10px] text-text-muted px-1 text-center">
                        {img.fileName}
                      </div>
                    )}
                    <div className="p-1.5 flex items-center justify-between">
                      <span className="text-[10px] text-text-muted truncate">{img.fileName}</span>
                      <button
                        type="button"
                        className="text-[10px] font-semibold text-critical-text cursor-pointer shrink-0 ml-1"
                        onClick={() => handleDeleteImage(img.id)}
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="flex items-center justify-between pt-3 border-t border-border">
              <label className="inline-flex items-center px-4 py-2 text-sm font-medium rounded-lg text-brand-foreground bg-brand hover:bg-brand-hover cursor-pointer">
                {uploadingImage ? 'Uploading...' : 'Upload Image'}
                <input
                  type="file"
                  accept="image/jpeg,image/png,application/pdf,application/dicom"
                  className="hidden"
                  disabled={uploadingImage}
                  onChange={handleUploadImage}
                />
              </label>
              <Button variant="outline" onClick={() => setImagesStudy(null)}>
                Close
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
