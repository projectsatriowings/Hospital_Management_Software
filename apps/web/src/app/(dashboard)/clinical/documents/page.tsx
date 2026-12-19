'use client';

import { formatDateIN, formatDateTimeIN } from '@/lib/dateFormat';
import React, { useCallback, useEffect, useState } from 'react';
import {
  FileText,
  Upload,
  Search,
  Eye,
  Download,
  Printer,
  Edit3,
  History,
  Archive,
  ZoomIn,
  ZoomOut,
  RefreshCw,
  FolderPlus,
} from 'lucide-react';
import { medicalDocumentsApi, patientsApi } from '@/lib/api';
import { Badge, Button, DateInput, Dialog, EmptyState, Input, Select, Skeleton, Textarea } from '@enterprise-hms/ui';

export default function MedicalDocumentsPage() {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [categories, setCategories] = useState<any[]>([]);
  const [patients, setPatients] = useState<any[]>([]);
  const [summary, setSummary] = useState<any>({
    totalDocuments: 0,
    patientDocuments: 0,
    labReports: 0,
    imagingReports: 0,
    prescriptions: 0,
    dischargeDocuments: 0,
    recentUploads: 0,
  });
  const [items, setItems] = useState<any[]>([]);
  const [pagination, setPagination] = useState({ page: 1, limit: 25, total: 0 });

  // Filters
  const [search, setSearch] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [documentType, setDocumentType] = useState('');
  const [statusFilter, setStatusFilter] = useState('ACTIVE');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  // Upload modal
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadForm, setUploadForm] = useState({
    patientId: '',
    categoryId: '',
    documentName: '',
    documentType: '',
    admissionId: '',
    visitId: '',
    documentDate: new Date().toISOString().slice(0, 10),
    description: '',
  });
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [preUploadUrl, setPreUploadUrl] = useState<string | null>(null);

  // Preview modal
  const [previewDoc, setPreviewDoc] = useState<any | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewMime, setPreviewMime] = useState<string>('');
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);

  // Edit metadata modal
  const [editDoc, setEditDoc] = useState<any | null>(null);
  const [editForm, setEditForm] = useState({ documentName: '', documentType: '', categoryId: '', description: '' });

  // Version history modal
  const [historyDoc, setHistoryDoc] = useState<any | null>(null);
  const [historyData, setHistoryData] = useState<{ versions: any[]; auditLogs: any[] }>({ versions: [], auditLogs: [] });
  const [versionFile, setVersionFile] = useState<File | null>(null);
  const [versionNotes, setVersionNotes] = useState('');

  // Category manager modal
  const [catModalOpen, setCatModalOpen] = useState(false);
  const [newCatForm, setNewCatForm] = useState({ code: '', name: '', subTypes: '' });

  const fetchAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [catRes, docRes, patRes]: any[] = await Promise.all([
        medicalDocumentsApi.listCategories(),
        medicalDocumentsApi.list({
          search: search.trim() || undefined,
          categoryId: categoryId || undefined,
          documentType: documentType || undefined,
          status: statusFilter,
          fromDate: fromDate || undefined,
          toDate: toDate || undefined,
          page: pagination.page,
          limit: pagination.limit,
        }),
        patients.length === 0 ? patientsApi.list().catch(() => ({ data: [] })) : Promise.resolve({ data: patients }),
      ]);
      setCategories(catRes.data || []);
      setSummary(docRes.data?.summary || {});
      setItems(docRes.data?.items || []);
      if (docRes.data?.pagination) setPagination(docRes.data.pagination);
      if (patients.length === 0) setPatients(patRes.data || []);
    } catch (err: any) {
      setError(err?.message || 'Failed to load medical documents');
    } finally {
      setLoading(false);
    }
  }, [search, categoryId, documentType, statusFilter, fromDate, toDate, pagination.page, pagination.limit]);

  useEffect(() => {
    fetchAll();
  }, [fetchAll]);

  useEffect(() => {
    if (!uploadFile) {
      setPreUploadUrl(null);
      return;
    }
    const url = URL.createObjectURL(uploadFile);
    setPreUploadUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [uploadFile]);

  const selectedUploadCategory = categories.find((c) => c.id === uploadForm.categoryId);

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!uploadFile) {
      setError('Please select a file to upload');
      return;
    }
    setUploading(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append('file', uploadFile);
      fd.append('patientId', uploadForm.patientId);
      fd.append('categoryId', uploadForm.categoryId);
      fd.append('documentName', uploadForm.documentName.trim());
      fd.append('documentType', uploadForm.documentType);
      fd.append('documentDate', uploadForm.documentDate);
      if (uploadForm.admissionId.trim()) fd.append('admissionId', uploadForm.admissionId.trim());
      if (uploadForm.visitId.trim()) fd.append('visitId', uploadForm.visitId.trim());
      if (uploadForm.description.trim()) fd.append('description', uploadForm.description.trim());

      await medicalDocumentsApi.upload(fd);
      setUploadOpen(false);
      setUploadFile(null);
      setUploadForm({
        patientId: '',
        categoryId: '',
        documentName: '',
        documentType: '',
        admissionId: '',
        visitId: '',
        documentDate: new Date().toISOString().slice(0, 10),
        description: '',
      });
      setNotice('Document uploaded securely.');
      await fetchAll();
    } catch (err: any) {
      setError(err?.message || 'Upload failed');
    } finally {
      setUploading(false);
    }
  };

  const openPreview = async (doc: any) => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewDoc(doc);
    setZoom(1);
    setPreviewUrl(null);
    setPreviewError(null);
    setPreviewMime(doc.mimeType || '');
    try {
      const { blob, contentType } = await medicalDocumentsApi.fetchFileBlob(doc.id, false);
      setPreviewMime(contentType || doc.mimeType || '');
      setPreviewUrl(URL.createObjectURL(blob));
    } catch (err: any) {
      setPreviewError(err?.message || 'Unable to preview document');
    }
  };

  const handleDownload = async (doc: any) => {
    try {
      const { blob } = await medicalDocumentsApi.fetchFileBlob(doc.id, true);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = doc.fileName || `${doc.documentCode || 'document'}`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (err: any) {
      setError(err?.message || 'Failed to download document');
    }
  };

  const handlePrintPreview = () => {
    if (!previewUrl) return;
    const win = window.open(previewUrl, '_blank');
    if (win) {
      win.addEventListener('load', () => {
        try {
          win.print();
        } catch {}
      });
    } else {
      window.print();
    }
  };

  const openHistory = async (doc: any) => {
    setHistoryDoc(doc);
    try {
      const res: any = await medicalDocumentsApi.history(doc.id);
      setHistoryData(res.data || { versions: [], auditLogs: [] });
    } catch (err: any) {
      setError(err?.message || 'Failed to load version history');
    }
  };

  const handleUploadVersion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!historyDoc || !versionFile) return;
    try {
      const fd = new FormData();
      fd.append('file', versionFile);
      if (versionNotes.trim()) fd.append('changeNotes', versionNotes.trim());
      await medicalDocumentsApi.uploadVersion(historyDoc.id, fd);
      setVersionFile(null);
      setVersionNotes('');
      setNotice('New document version uploaded.');
      await openHistory(historyDoc);
      await fetchAll();
    } catch (err: any) {
      setError(err?.message || 'Failed to upload new version');
    }
  };

  const handleArchive = async (doc: any) => {
    try {
      await medicalDocumentsApi.updateMetadata(doc.id, { status: 'ARCHIVED' });
      setNotice('Document archived.');
      await fetchAll();
    } catch (err: any) {
      setError(err?.message || 'Failed to archive document');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4">
        <div>
          <div className="flex items-center gap-2">
            <FileText className="w-6 h-6 text-brand" />
            <h1 className="text-2xl font-bold text-text tracking-tight">Medical Document Repository</h1>
          </div>
          <p className="text-text-muted text-sm mt-1">
            Centralized digital storage for clinical records, lab & imaging reports, prescriptions, and discharge summaries.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => setCatModalOpen(true)}>
            <FolderPlus className="w-4 h-4 mr-1.5" />
            Categories
          </Button>
          <Button variant="secondary" onClick={fetchAll} disabled={loading}>
            <RefreshCw className={`w-4 h-4 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
          <Button onClick={() => setUploadOpen(true)}>
            <Upload className="w-4 h-4 mr-1.5" />
            Upload Document
          </Button>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-lg bg-critical-bg border border-critical-border text-critical-text text-xs font-medium">
          {error}
        </div>
      )}
      {notice && (
        <div className="p-3 rounded-lg bg-stable-bg border border-stable-border text-stable-text text-xs font-medium">
          {notice}
        </div>
      )}

      {/* Summary Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
        {[
          { label: 'Total Documents', value: summary.totalDocuments ?? 0 },
          { label: 'Patient Docs', value: summary.patientDocuments ?? 0 },
          { label: 'Lab Reports', value: summary.labReports ?? 0 },
          { label: 'Imaging Reports', value: summary.imagingReports ?? 0 },
          { label: 'Prescriptions', value: summary.prescriptions ?? 0 },
          { label: 'Discharge Docs', value: summary.dischargeDocuments ?? 0 },
          { label: 'Recent (7d)', value: summary.recentUploads ?? 0 },
        ].map((s) => (
          <div key={s.label} className="bg-surface border border-border rounded-xl p-3">
            <p className="text-[11px] font-semibold uppercase text-text-muted">{s.label}</p>
            {loading ? (
              <Skeleton className="h-7 w-12 mt-1.5" />
            ) : (
              <p className="text-xl font-bold text-text mt-1 tabular-nums">{s.value}</p>
            )}
          </div>
        ))}
      </div>

      {/* Search & Filters */}
      <div className="bg-surface border border-border rounded-xl p-4 grid grid-cols-1 md:grid-cols-6 gap-3">
        <div className="md:col-span-2 relative">
          <Search className="w-4 h-4 text-text-muted absolute left-3 top-2.5" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search Patient Name, UHID/MRN, Document Name or ID..."
            className="pl-9"
          />
        </div>
        <Select
          value={categoryId}
          onChange={(e) => setCategoryId(e.target.value)}
          options={[
            { value: '', label: 'All Categories' },
            ...categories.map((c) => ({ value: c.id, label: c.name })),
          ]}
        />
        <Select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          options={[
            { value: 'ACTIVE', label: 'Active' },
            { value: 'ARCHIVED', label: 'Archived' },
            { value: 'ALL', label: 'All Statuses' },
          ]}
        />
        <DateInput placeholder="From (dd/mm/yyyy)" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
        <DateInput placeholder="To (dd/mm/yyyy)" value={toDate} onChange={(e) => setToDate(e.target.value)} />
      </div>

      {/* Document Listing Table */}
      {loading && items.length === 0 ? (
        <div className="bg-surface border border-border rounded-xl p-6 text-sm text-text-muted">Loading documents...</div>
      ) : items.length === 0 ? (
        <EmptyState
          title="No Medical Documents Found"
          description="Upload a patient document or adjust your search filters."
          actionLabel="Upload Document"
          onAction={() => setUploadOpen(true)}
        />
      ) : (
        <div className="bg-surface border border-border rounded-xl overflow-hidden shadow-sm">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-text-muted">
              <thead className="bg-surface-subtle border-b border-border uppercase font-semibold">
                <tr>
                  <th className="px-4 py-3">Document ID</th>
                  <th className="px-4 py-3">Patient UHID</th>
                  <th className="px-4 py-3">Patient Name</th>
                  <th className="px-4 py-3">Document Name</th>
                  <th className="px-4 py-3">Category</th>
                  <th className="px-4 py-3">Type</th>
                  <th className="px-4 py-3">Admission / Visit</th>
                  <th className="px-4 py-3">Uploaded By</th>
                  <th className="px-4 py-3">Upload Date</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {items.map((doc) => (
                  <tr key={doc.id} className="hover:bg-surface-subtle/60">
                    <td className="px-4 py-3 font-mono text-text">{doc.documentCode}</td>
                    <td className="px-4 py-3 font-mono">{doc.patient?.mrn || '—'}</td>
                    <td className="px-4 py-3 font-medium text-text">
                      {doc.patient ? `${doc.patient.firstName} ${doc.patient.lastName}` : '—'}
                    </td>
                    <td className="px-4 py-3 font-medium text-text">
                      {doc.documentName} <span className="text-[10px] text-text-muted">v{doc.currentVersion}</span>
                    </td>
                    <td className="px-4 py-3">{doc.category?.name || '—'}</td>
                    <td className="px-4 py-3">{doc.documentType}</td>
                    <td className="px-4 py-3 font-mono">{doc.admissionId || doc.visitId || '—'}</td>
                    <td className="px-4 py-3">{doc.uploadedByName || '—'}</td>
                    <td className="px-4 py-3">{formatDateIN(doc.createdAt)}</td>
                    <td className="px-4 py-3">
                      <Badge variant={doc.status === 'ACTIVE' ? 'stable' : 'neutral'} size="sm">
                        {doc.status}
                      </Badge>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="flex justify-end gap-1 flex-wrap">
                        <Button size="sm" variant="outline" onClick={() => openPreview(doc)} title="Preview">
                          <Eye className="w-3.5 h-3.5" />
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => handleDownload(doc)} title="Download">
                          <Download className="w-3.5 h-3.5" />
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setEditDoc(doc);
                            setEditForm({
                              documentName: doc.documentName,
                              documentType: doc.documentType,
                              categoryId: doc.categoryId,
                              description: doc.description || '',
                            });
                          }}
                          title="Edit Metadata"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => openHistory(doc)} title="Version History">
                          <History className="w-3.5 h-3.5" />
                        </Button>
                        {doc.status === 'ACTIVE' && (
                          <Button size="sm" variant="outline" onClick={() => handleArchive(doc)} title="Archive">
                            <Archive className="w-3.5 h-3.5 text-warning" />
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Upload Document Modal */}
      <Dialog isOpen={uploadOpen} onClose={() => setUploadOpen(false)} title="Upload Medical Document">
        <form onSubmit={handleUpload} className="space-y-3 text-xs max-h-[78vh] overflow-y-auto pr-1">
          <Select
            label="Patient (UHID / Name) *"
            value={uploadForm.patientId}
            onChange={(e) => setUploadForm({ ...uploadForm, patientId: e.target.value })}
            options={[
              { value: '', label: 'Select a patient...' },
              ...patients.map((p) => ({
                value: p.id,
                label: `${p.mrn} — ${p.firstName} ${p.lastName}`,
              })),
            ]}
            required
          />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Select
              label="Document Category *"
              value={uploadForm.categoryId}
              onChange={(e) => setUploadForm({ ...uploadForm, categoryId: e.target.value, documentType: '' })}
              options={[
                { value: '', label: 'Select category...' },
                ...categories.filter((c) => c.isActive).map((c) => ({ value: c.id, label: c.name })),
              ]}
              required
            />
            <Select
              label="Document Type *"
              value={uploadForm.documentType}
              onChange={(e) => setUploadForm({ ...uploadForm, documentType: e.target.value })}
              options={[
                { value: '', label: 'Select type...' },
                ...(selectedUploadCategory?.subTypes || []).map((t: string) => ({ value: t, label: t })),
              ]}
              required
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              label="Document Name *"
              value={uploadForm.documentName}
              onChange={(e) => setUploadForm({ ...uploadForm, documentName: e.target.value })}
              placeholder="e.g. Chest X-Ray Report"
              required
            />
            <DateInput
              label="Document Date *"
              value={uploadForm.documentDate}
              onChange={(e) => setUploadForm({ ...uploadForm, documentDate: e.target.value })}
              required
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              label="Related Admission ID (Optional)"
              value={uploadForm.admissionId}
              onChange={(e) => setUploadForm({ ...uploadForm, admissionId: e.target.value })}
              placeholder="Optional"
            />
            <Input
              label="Related OPD Visit ID (Optional)"
              value={uploadForm.visitId}
              onChange={(e) => setUploadForm({ ...uploadForm, visitId: e.target.value })}
              placeholder="Optional"
            />
          </div>
          <Textarea
            label="Description / Remarks"
            rows={2}
            value={uploadForm.description}
            onChange={(e) => setUploadForm({ ...uploadForm, description: e.target.value })}
          />
          <div>
            <label className="block text-xs font-semibold text-text mb-1">
              File Attachment * (PDF, JPG, PNG, DOC, DOCX — max 10MB)
            </label>
            <input
              type="file"
              accept=".pdf,.jpg,.jpeg,.png,.doc,.docx"
              onChange={(e) => setUploadFile(e.target.files?.[0] || null)}
              className="block w-full text-xs border border-border rounded-lg p-2"
              required
            />
          </div>
          {preUploadUrl && uploadFile?.type.startsWith('image/') && (
            <img src={preUploadUrl} alt="Pre-upload preview" className="max-h-40 rounded border border-border object-contain" />
          )}
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setUploadOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={uploading}>{uploading ? 'Uploading...' : 'Upload Document'}</Button>
          </div>
        </form>
      </Dialog>

      {/* Integrated Document Preview Modal */}
      <Dialog
        isOpen={Boolean(previewDoc)}
        onClose={() => {
          if (previewUrl) URL.revokeObjectURL(previewUrl);
          setPreviewDoc(null);
          setPreviewUrl(null);
          setPreviewError(null);
        }}
        title={previewDoc ? `${previewDoc.documentName} (${previewDoc.documentCode})` : 'Document Preview'}
      >
        {previewDoc && (
          <div className="space-y-3 text-xs">
            <div className="flex justify-between items-center bg-surface-subtle p-2.5 rounded-lg border border-border">
              <div>
                <span className="font-semibold">{previewDoc.fileName || previewDoc.documentName}</span> • {previewDoc.category?.name} / {previewDoc.documentType}
              </div>
              <div className="flex gap-1.5">
                {previewMime.startsWith('image/') && (
                  <>
                    <Button size="sm" variant="outline" onClick={() => setZoom((z) => Math.max(0.5, z - 0.25))}>
                      <ZoomOut className="w-3.5 h-3.5" />
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => setZoom((z) => Math.min(3, z + 0.25))}>
                      <ZoomIn className="w-3.5 h-3.5" />
                    </Button>
                  </>
                )}
                <Button size="sm" variant="outline" onClick={handlePrintPreview} disabled={!previewUrl}>
                  <Printer className="w-3.5 h-3.5 mr-1" />
                  Print
                </Button>
                <Button size="sm" onClick={() => handleDownload(previewDoc)}>
                  <Download className="w-3.5 h-3.5 mr-1" />
                  Download
                </Button>
              </div>
            </div>
            <div className="border border-border rounded-lg min-h-[360px] max-h-[65vh] overflow-auto flex items-center justify-center bg-surface-subtle p-2">
              {previewError ? (
                <div className="text-center space-y-2 p-4">
                  <p className="text-critical-text font-medium">{previewError}</p>
                  <Button size="sm" variant="outline" onClick={() => void openPreview(previewDoc)}>
                    Retry Preview
                  </Button>
                </div>
              ) : !previewUrl ? (
                <span className="text-text-muted">Loading preview...</span>
              ) : previewMime.includes('pdf') ? (
                <iframe src={previewUrl} className="w-full h-[60vh] rounded" title={previewDoc.documentName} />
              ) : previewMime.startsWith('image/') ? (
                <img
                  src={previewUrl}
                  alt={previewDoc.documentName}
                  style={{ transform: `scale(${zoom})`, transformOrigin: 'center' }}
                  className="max-h-[58vh] object-contain transition-transform"
                />
              ) : (
                <div className="text-center space-y-2">
                  <p className="text-text-muted">Inline preview not supported for {previewMime || previewDoc.mimeType || 'this file type'}.</p>
                  <Button onClick={() => handleDownload(previewDoc)}>Download File</Button>
                </div>
              )}
            </div>
          </div>
        )}
      </Dialog>

      {/* Edit Metadata Modal */}
      <Dialog isOpen={Boolean(editDoc)} onClose={() => setEditDoc(null)} title="Edit Document Metadata">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!editDoc) return;
            await medicalDocumentsApi.updateMetadata(editDoc.id, editForm);
            setEditDoc(null);
            setNotice('Document metadata updated.');
            await fetchAll();
          }}
          className="space-y-3 text-xs"
        >
          <Input label="Document Name *" value={editForm.documentName} onChange={(e) => setEditForm({ ...editForm, documentName: e.target.value })} required />
          <Input label="Document Type *" value={editForm.documentType} onChange={(e) => setEditForm({ ...editForm, documentType: e.target.value })} required />
          <Textarea label="Description" rows={2} value={editForm.description} onChange={(e) => setEditForm({ ...editForm, description: e.target.value })} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setEditDoc(null)}>Cancel</Button>
            <Button type="submit">Save Changes</Button>
          </div>
        </form>
      </Dialog>

      {/* Version History & Replacement Modal */}
      <Dialog isOpen={Boolean(historyDoc)} onClose={() => setHistoryDoc(null)} title="Version History & Audit Log">
        {historyDoc && (
          <div className="space-y-4 text-xs max-h-[75vh] overflow-y-auto">
            <form onSubmit={handleUploadVersion} className="p-3 bg-surface-subtle border border-border rounded-lg space-y-2">
              <p className="font-semibold text-text">Upload Replacement Version (keeps previous versions)</p>
              <input
                type="file"
                accept=".pdf,.jpg,.jpeg,.png,.doc,.docx"
                onChange={(e) => setVersionFile(e.target.files?.[0] || null)}
                className="block w-full text-xs"
                required
              />
              <Input
                placeholder="Reason / change notes..."
                value={versionNotes}
                onChange={(e) => setVersionNotes(e.target.value)}
              />
              <Button size="sm" type="submit" disabled={!versionFile}>Upload New Version</Button>
            </form>

            <div>
              <h4 className="font-bold text-text uppercase mb-1">Versions</h4>
              <div className="space-y-1">
                {historyData.versions.map((v) => (
                  <div key={v.id} className="p-2 border border-border rounded flex justify-between">
                    <span><strong>v{v.versionNumber}</strong> — {v.fileName} ({v.changeNotes || 'Uploaded'})</span>
                    <span className="text-text-muted">{formatDateTimeIN(v.createdAt)}</span>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <h4 className="font-bold text-text uppercase mb-1">Audit Trail</h4>
              <div className="space-y-1">
                {historyData.auditLogs.map((a) => (
                  <div key={a.id} className="p-2 border border-border rounded flex justify-between">
                    <span><strong>{a.action}</strong> by {a.actorName || a.actorId} {a.details ? `(${a.details})` : ''}</span>
                    <span className="text-text-muted">{formatDateTimeIN(a.createdAt)}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </Dialog>

      {/* Configurable Categories Modal */}
      <Dialog isOpen={catModalOpen} onClose={() => setCatModalOpen(false)} title="Manage Document Categories">
        <div className="space-y-4 text-xs max-h-[75vh] overflow-y-auto">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              await medicalDocumentsApi.createCategory({
                code: newCatForm.code,
                name: newCatForm.name,
                subTypes: newCatForm.subTypes.split(',').map((s) => s.trim()).filter(Boolean),
              });
              setNewCatForm({ code: '', name: '', subTypes: '' });
              await fetchAll();
            }}
            className="p-3 bg-surface-subtle border border-border rounded-lg space-y-2"
          >
            <p className="font-semibold text-text">Add New Category</p>
            <div className="grid grid-cols-2 gap-2">
              <Input placeholder="Code (e.g. DENTAL)" value={newCatForm.code} onChange={(e) => setNewCatForm({ ...newCatForm, code: e.target.value })} required />
              <Input placeholder="Category Name" value={newCatForm.name} onChange={(e) => setNewCatForm({ ...newCatForm, name: e.target.value })} required />
            </div>
            <Input placeholder="Sub-types (comma-separated)" value={newCatForm.subTypes} onChange={(e) => setNewCatForm({ ...newCatForm, subTypes: e.target.value })} />
            <Button size="sm" type="submit">Add Category</Button>
          </form>
          <div className="space-y-2">
            {categories.map((c) => (
              <div key={c.id} className="p-2.5 border border-border rounded-lg">
                <div className="font-semibold text-text">{c.name} <span className="font-mono text-text-muted">({c.code})</span></div>
                <div className="text-[11px] text-text-muted mt-0.5">{(c.subTypes || []).join(', ')}</div>
              </div>
            ))}
          </div>
        </div>
      </Dialog>
    </div>
  );
}
