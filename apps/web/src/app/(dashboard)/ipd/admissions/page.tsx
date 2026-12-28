'use client';

import { formatDateIN } from '@/lib/dateFormat';
import { useState, useEffect } from 'react';
import Link from 'next/link';
import { ipdApi, emergencyApi, invalidateClientGetCache } from '@/lib/api';
import { useUserPermissions } from '@/lib/useUserPermissions';
import { Select, Dialog } from '@enterprise-hms/ui';
import { PatientPicker } from '@/components/PatientPicker';

export default function AdmissionsPage() {
  const { can } = useUserPermissions();
  const [loading, setLoading] = useState(true);
  const [admissions, setAdmissions] = useState<any[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');

  // Allocation Modal
  const [allocatingAdm, setAllocatingAdm] = useState<any>(null);
  const [cancelAdmTarget, setCancelAdmTarget] = useState<any>(null);
  const [cancelAdmReason, setCancelAdmReason] = useState('');
  const [cancelAdmError, setCancelAdmError] = useState('');
  const [cancellingAdm, setCancellingAdm] = useState(false);
  const [availableBeds, setAvailableBeds] = useState<any[]>([]);
  const [fetchingBeds, setFetchingBeds] = useState(false);
  const [selectedBedId, setSelectedBedId] = useState('');
  const [submittingAlloc, setSubmittingAlloc] = useState(false);
  const [allocError, setAllocError] = useState('');
  const [transferringAdm, setTransferringAdm] = useState<any | null>(null);
  const [transferBedId, setTransferBedId] = useState('');
  const [transferReason, setTransferReason] = useState('');
  const [submittingTransfer, setSubmittingTransfer] = useState(false);
  const [transferError, setTransferError] = useState('');

  // New Admission Modal
  const [showNewModal, setShowNewModal] = useState(false);
  const [newModalBeds, setNewModalBeds] = useState<any[]>([]);
  const [selectedPatientId, setSelectedPatientId] = useState('');
  const [selectedPatientObj, setSelectedPatientObj] = useState<any>(null);
  const [newAdmissionBedId, setNewAdmissionBedId] = useState('');
  const [admissionType, setAdmissionType] = useState('PLANNED');
  const [admissionSource, setAdmissionSource] = useState('DIRECT');
  const [sourceEncounterId, setSourceEncounterId] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [submittingNew, setSubmittingNew] = useState(false);
  const [newError, setNewError] = useState('');
  const [listError, setListError] = useState('');
  const [createdBanner, setCreatedBanner] = useState<{
    id: string;
    admissionNumber: string;
    status: string;
    bedLabel?: string;
  } | null>(null);

  const loadAdmissions = async () => {
    try {
      setLoading(true);
      setListError('');
      const params = {
        ...(statusFilter !== 'ALL' ? { status: statusFilter } : {}),
        limit: 200,
      };
      const res = await ipdApi.getAdmissions(params);
      setAdmissions(res.data || []);
    } catch (err: any) {
      console.error('Failed to load admissions', err);
      setListError(err.message || 'Failed to load admissions');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAdmissions();
  }, [statusFilter]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const srcEnc = params.get('sourceEncounterId');
    const pid = params.get('patientId');
    if (!srcEnc) return;
    setSourceEncounterId(srcEnc);
    if (pid) setSelectedPatientId(pid);
    setAdmissionType('EMERGENCY');
    setAdmissionSource('EMERGENCY');
    void (async () => {
      try {
        const [boardRes, bedsRes] = await Promise.all([
          emergencyApi.getBoard().catch(() => null),
          ipdApi.getBeds({ status: 'AVAILABLE' }).catch(() => ({ data: [] })),
        ]);
        const match = (boardRes?.data?.patients || []).find((p: any) => p.encounterId === srcEnc);
        if (match) {
          if (match.patient?.id) setSelectedPatientId(match.patient.id);
          setReason(`[ER ${match.priority}] ${match.chiefComplaint || 'Emergency admission'}`);
        }
        setNewModalBeds(bedsRes?.data || []);
        setShowNewModal(true);
      } catch {
        setShowNewModal(true);
      }
    })();
  }, []);

  const openAllocateModal = async (adm: any) => {
    setAllocatingAdm(adm);
    setSelectedBedId('');
    setAllocError('');
    setFetchingBeds(true);
    try {
      invalidateClientGetCache('/ipd/beds');
      const res = await ipdApi.getBeds({ status: 'AVAILABLE' });
      setAvailableBeds(res.data || []);
    } catch (err: any) {
      console.error(err);
      setAllocError('Failed to fetch available beds.');
    } finally {
      setFetchingBeds(false);
    }
  };

  const handleAllocateBed = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedBedId) {
      setAllocError('Please select a bed to allocate');
      return;
    }
    try {
      setSubmittingAlloc(true);
      setAllocError('');
      await ipdApi.allocateBed(allocatingAdm.id, { bedId: selectedBedId });
      setAllocatingAdm(null);
      await loadAdmissions();
    } catch (err: any) {
      setAllocError(err.message || 'Failed to allocate bed');
    } finally {
      setSubmittingAlloc(false);
    }
  };

  const openNewAdmission = async () => {
    setShowNewModal(true);
    setNewError('');
    setNewAdmissionBedId('');
    try {
      invalidateClientGetCache('/ipd/beds');
      const bedsRes = await ipdApi.getBeds({ status: 'AVAILABLE' });
      setNewModalBeds(bedsRes.data || []);
    } catch (err: any) {
      setNewModalBeds([]);
      setNewError(err?.message || 'Unable to load available beds.');
    }
  };

  const handleCreateAdmission = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPatientId) {
      setNewError('Please select a patient');
      return;
    }
    try {
      setSubmittingNew(true);
      setNewError('');
      const res = await ipdApi.createAdmission({
        patientId: selectedPatientId,
        sourceEncounterId: sourceEncounterId || undefined,
        bedId: newAdmissionBedId || undefined,
        admissionType,
        admissionSource,
        reason: reason || 'Inpatient admission',
      });
      setSourceEncounterId(null);
      const created = res.data;
      const allocatedBed = created?.bedAllocations?.find((a: any) => a.status === 'ACTIVE')?.bed;
      if (created?.id) {
        setCreatedBanner({
          id: created.id,
          admissionNumber: created.admissionNumber,
          status: created.status,
          bedLabel: allocatedBed
            ? `${allocatedBed.bedNumber} (${allocatedBed.ward?.name || 'Ward'})`
            : undefined,
        });
      }
      setShowNewModal(false);
      setSelectedPatientId('');
      setSelectedPatientObj(null);
      setNewAdmissionBedId('');
      setReason('');
      invalidateClientGetCache('/ipd');
      invalidateClientGetCache('/analytics');
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('hms:refresh-badges'));
      await loadAdmissions();
    } catch (err: any) {
      setNewError(err.message || 'Failed to create admission');
      if (err?.code === 'BED_CONFLICT' || /available|occupied/i.test(err?.message || '')) {
        ipdApi
          .getBeds({ status: 'AVAILABLE' })
          .then((r) => setNewModalBeds(r.data || []))
          .catch(() => {});
      }
    } finally {
      setSubmittingNew(false);
    }
  };

  const filtered = admissions.filter((adm) => {
    const name = `${adm.patient?.firstName || ''} ${adm.patient?.lastName || ''}`.toLowerCase();
    const mrn = (adm.patient?.mrn || '').toLowerCase();
    const num = (adm.admissionNumber || '').toLowerCase();
    const q = searchTerm.toLowerCase();
    const matchesSearch = !q || name.includes(q) || mrn.includes(q) || num.includes(q);
    const matchesStatus =
      statusFilter === 'ALL'
        ? true
        : statusFilter === 'ACTIVE'
        ? ['ADMITTED', 'REQUESTED', 'TRANSFERRED', 'DISCHARGE_PLANNED'].includes(adm.status)
        : adm.status === statusFilter;
    return matchesSearch && matchesStatus;
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold text-text tracking-tight">IPD Admissions</h1>
          <p className="text-text-muted text-sm mt-0.5">
            Admission lifecycle, bed allocations, and clinical inpatient transfers.
          </p>
        </div>
        {can('ipd.admissions.create') ? (
          <button
            onClick={openNewAdmission}
            className="inline-flex items-center px-4 py-2 border border-transparent text-sm font-medium rounded-lg text-brand-foreground bg-brand hover:bg-brand-hover shadow-sm"
          >
            + New Admission
          </button>
        ) : (
          <span className="text-xs text-text-muted bg-surface-subtle border border-border px-3 py-1.5 rounded-lg">
            New admissions are created by a Doctor role; Wards &amp; Beds are managed on Bed Board
          </span>
        )}
      </div>

      {createdBanner && (
        <div
          role="status"
          className="p-3.5 rounded-xl border border-stable-border bg-stable-bg text-stable-text flex flex-wrap items-center justify-between gap-3 text-sm"
        >
          <span>
            Admission created: <span className="font-mono font-semibold">{createdBanner.admissionNumber}</span>{' '}
            (ID: <span className="font-mono text-xs">{createdBanner.id}</span>)
            {createdBanner.bedLabel ? ` • Bed ${createdBanner.bedLabel}` : ' • Bed Pending'}
          </span>
          <div className="flex items-center gap-3">
            <Link href={`/ipd/chart/${createdBanner.id}`} className="font-semibold underline hover:no-underline">
              Open Admission Detail
            </Link>
            <button
              type="button"
              onClick={() => setCreatedBanner(null)}
              className="text-xs opacity-75 hover:opacity-100"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {listError && (
        <div role="alert" className="p-3.5 rounded-xl border border-critical-border bg-critical-bg text-critical-text text-sm">
          {listError}
        </div>
      )}

      <div className="bg-surface border border-border rounded-xl shadow-sm overflow-hidden">
        <div className="p-4 border-b border-border flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
          <input
            type="text"
            placeholder="Search by admission #, patient name, MRN..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full sm:w-80 px-3 py-1.5 border border-border rounded-lg text-sm focus:outline-none focus:ring-1 focus:ring-brand"
          />
          <Select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-3 py-1.5 border border-border rounded-lg text-sm focus:outline-none focus:ring-1 focus:ring-brand bg-surface"
          >
            <option value="ALL">All Statuses</option>
            <option value="ACTIVE">Active (Admitted + Requested)</option>
            <option value="REQUESTED">Requested (Bed Pending)</option>
            <option value="ADMITTED">Admitted</option>
            <option value="TRANSFERRED">Transferred</option>
            <option value="DISCHARGE_PLANNED">Discharge Planned</option>
            <option value="DISCHARGED">Discharged</option>
            <option value="CANCELLED">Cancelled</option>
          </Select>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm text-text-muted">
            <thead className="bg-surface-subtle border-b border-border text-text-muted uppercase text-xs font-semibold">
              <tr>
                <th className="px-6 py-4">IPD No. & Date</th>
                <th className="px-6 py-4">Patient</th>
                <th className="px-6 py-4">Admission Reason</th>
                <th className="px-6 py-4">Bed Location</th>
                <th className="px-6 py-4">Status</th>
                <th className="px-6 py-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {loading ? (
                <tr>
                  <td colSpan={6} className="px-6 py-8 text-center text-text-muted">
                    Loading admissions list...
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-6 py-8 text-center text-text-muted">
                    No admission records found.
                  </td>
                </tr>
              ) : (
                filtered.map((adm) => {
                  const currentAlloc = adm.bedAllocations?.find((a: any) => a.status === 'ACTIVE');
                  const bed = currentAlloc?.bed;

                  return (
                    <tr key={adm.id} className="hover:bg-surface-subtle/50 transition-colors">
                      <td className="px-6 py-4 font-mono font-medium text-text text-xs">
                        {adm.admissionNumber}
                        <span className="text-text-muted block font-sans">
                          {formatDateIN(adm.admissionDate)}
                        </span>
                      </td>
                      <td className="px-6 py-4">
                        <div className="font-medium text-text">
                          {adm.patient?.firstName} {adm.patient?.lastName}
                        </div>
                        <div className="text-xs text-text-muted">
                          MRN: {adm.patient?.mrn || 'N/A'} • {adm.patient?.gender}
                        </div>
                      </td>
                      <td className="px-6 py-4 text-xs">
                        <span className="font-medium text-text">{adm.reason || 'General inpatient care'}</span>
                        <span className="text-text-muted block">
                          Type: {adm.admissionType} • Src: {adm.admissionSource}
                        </span>
                      </td>
                      <td className="px-6 py-4">
                        {bed ? (
                          <div>
                            <span className="font-semibold text-text">{bed.bedNumber}</span>
                            <span className="text-xs text-text-muted block">
                              {bed.ward?.name || 'General'} ({bed.bedType})
                            </span>
                          </div>
                        ) : adm.status === 'DISCHARGED' || adm.status === 'CANCELLED' ? (
                          <span className="text-xs text-text-muted">Released</span>
                        ) : (can('ipd.admissions.edit') || can('ipd.beds.allocate')) ? (
                          <button
                            onClick={() => openAllocateModal(adm)}
                            className="text-xs font-semibold text-warning-text bg-warning-bg hover:bg-warning-bg border border-warning-border px-2.5 py-1 rounded-lg"
                          >
                            Assign Bed
                          </button>
                        ) : (
                          <span className="text-xs text-text-muted">Bed pending (Nurse/Doctor)</span>
                        )}
                      </td>
                      <td className="px-6 py-4">
                        <span
                          className={`text-xs px-2.5 py-0.5 rounded-full font-medium ${ adm.status ==='ADMITTED'
                              ? 'bg-stable-bg text-stable-text border border-stable-border'
                              : adm.status === 'DISCHARGED'
                              ? 'bg-surface-subtle text-text-muted border border-border'
                              : 'bg-critical-bg text-critical-text border border-critical-border'
                          }`}
                        >
                          {adm.status}
                        </span>
                      </td>
                      <td className="px-6 py-4 text-right space-x-2">
                        {['REQUESTED', 'APPROVED'].includes(adm.status) && can('ipd.admissions.edit') && (
                          <button
                            type="button"
                            onClick={() => {
                              setCancelAdmTarget(adm);
                              setCancelAdmReason('');
                              setCancelAdmError('');
                            }}
                            className="inline-flex items-center text-xs font-medium text-critical hover:opacity-80 bg-critical-bg px-2.5 py-1.5 rounded-lg border border-critical-border"
                          >
                            Cancel Request
                          </button>
                        )}
                        {bed && adm.status === 'ADMITTED' && (can('ipd.admissions.edit') || can('ipd.beds.allocate')) && (
                          <button
                            type="button"
                            onClick={async () => {
                              setTransferringAdm(adm);
                              setTransferBedId('');
                              setTransferReason('');
                              setTransferError('');
                              setFetchingBeds(true);
                              try {
                                const res = await ipdApi.getBeds({ status: 'AVAILABLE' });
                                setAvailableBeds(res.data || []);
                              } catch {
                                setTransferError('Failed to fetch available beds.');
                              } finally {
                                setFetchingBeds(false);
                              }
                            }}
                            className="inline-flex items-center text-xs font-semibold text-brand hover:underline bg-brand/10 px-2.5 py-1.5 rounded-lg border border-brand/20"
                          >
                            Transfer
                          </button>
                        )}
                        <Link
                          href={`/ipd/chart/${adm.id}`}
                          className="inline-flex items-center text-xs font-semibold text-info hover:text-info-text bg-info-bg px-3 py-1.5 rounded-lg border border-info-border"
                        >
                          Chart & MAR
                        </Link>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Allocate Bed Modal */}
      {allocatingAdm && (
        <div className="fixed inset-0 z-50 bg-surface/50 flex items-center justify-center p-4">
          <div className="bg-surface rounded-xl shadow-xl max-w-md w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex justify-between items-center border-b border-border pb-3">
              <h3 className="text-base font-semibold text-text">
                Allocate Bed for {allocatingAdm.patient?.firstName} {allocatingAdm.patient?.lastName}
              </h3>
              <button
                onClick={() => setAllocatingAdm(null)}
                className="text-text-muted hover:text-text-muted font-bold"
              >
                x
              </button>
            </div>

            {allocError && (
              <div className="p-3 bg-critical-bg border border-critical-border text-critical-text text-xs rounded-lg">
                {allocError}
              </div>
            )}

            <form onSubmit={handleAllocateBed} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-text mb-1">Select Available Bed *</label>
                <Select
                  value={selectedBedId}
                  onChange={(e) => setSelectedBedId(e.target.value)}
                  className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-1 focus:ring-brand bg-surface"
                  required
                  disabled={fetchingBeds}
                >
                  <option value="">{fetchingBeds ? 'Loading available beds...' : '-- Choose Bed --'}</option>
                  {availableBeds.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.bedNumber} ({b.ward?.name || 'Ward'} • {b.bedType})
                    </option>
                  ))}
                </Select>
                {!fetchingBeds && availableBeds.length === 0 && (
                  <p className="text-xs text-critical mt-1">
                    No beds currently available with status AVAILABLE.{' '}
                    <Link href="/ipd/bed-board" className="underline font-semibold text-brand">
                      Add Ward / Bed in Bed Board &rarr;
                    </Link>
                  </p>
                )}
              </div>

              <div className="flex justify-end gap-3 pt-3 border-t border-border">
                <button
                  type="button"
                  onClick={() => setAllocatingAdm(null)}
                  className="px-4 py-2 border border-border rounded-lg text-sm text-text hover:bg-surface-subtle"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingAlloc || availableBeds.length === 0}
                  className="px-4 py-2 bg-brand hover:bg-brand-hover text-brand-foreground rounded-lg text-sm font-medium disabled:opacity-50"
                >
                  {submittingAlloc ? 'Allocating...' : 'Confirm Allocation'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* New Admission Modal */}
      {showNewModal && (
        <div className="fixed inset-0 z-50 bg-surface/50 flex items-center justify-center p-4">
          <div className="bg-surface rounded-xl shadow-xl max-w-lg w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex justify-between items-center border-b border-border pb-3">
              <h3 className="text-base font-semibold text-text">New Inpatient Admission</h3>
              <button
                onClick={() => setShowNewModal(false)}
                className="text-text-muted hover:text-text-muted font-bold"
              >
                x
              </button>
            </div>

            {newError && (
              <div className="p-3 bg-critical-bg border border-critical-border text-critical-text text-xs rounded-lg">
                {newError}
              </div>
            )}

            <form onSubmit={handleCreateAdmission} className="space-y-4">
              <div>
                <PatientPicker
                  label="Select Patient"
                  value={selectedPatientId}
                  onSelect={(patient) => {
                    setSelectedPatientId(patient?.id || '');
                    setSelectedPatientObj(patient || null);
                  }}
                  required
                />
                {selectedPatientObj && (
                  <div className={`mt-2 p-2.5 rounded-lg border text-xs ${
                    (selectedPatientObj.allergies || []).length > 0
                      ? 'bg-critical-bg border-critical-border text-critical-text'
                      : 'bg-surface-subtle border-border text-text-muted'
                  }`}>
                    <strong>Allergies:</strong>{' '}
                    {(selectedPatientObj.allergies || []).length > 0
                      ? selectedPatientObj.allergies
                          .map((a: any) => `${a.allergen}${a.severity ? ` (${a.severity})` : ''}`)
                          .join(', ')
                      : 'No known active allergies (NKDA)'}
                  </div>
                )}
              </div>

              <div>
                <label className="block text-xs font-medium text-text mb-1">
                  Assign Bed Immediately (sets status ADMITTED)
                </label>
                <Select
                  value={newAdmissionBedId}
                  onChange={(e) => setNewAdmissionBedId(e.target.value)}
                  className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-1 focus:ring-brand bg-surface"
                >
                  <option value="">-- Request Admission Only (Bed Pending / REQUESTED) --</option>
                  {newModalBeds.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.bedNumber} ({b.ward?.name || 'Ward'} • {b.bedType})
                    </option>
                  ))}
                </Select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-text mb-1">Admission Type</label>
                  <Select
                    value={admissionType}
                    onChange={(e) => setAdmissionType(e.target.value)}
                    className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-1 focus:ring-brand bg-surface"
                  >
                    <option value="PLANNED">Planned</option>
                    <option value="EMERGENCY">Emergency</option>
                    <option value="TRANSFER">Transfer</option>
                    <option value="DAY_CARE">Day Care</option>
                  </Select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-text mb-1">Admission Source</label>
                  <Select
                    value={admissionSource}
                    onChange={(e) => setAdmissionSource(e.target.value)}
                    className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-1 focus:ring-brand bg-surface"
                  >
                    <option value="DIRECT">Direct</option>
                    <option value="OPD">OPD Clinic</option>
                    <option value="EMERGENCY">Emergency Dept</option>
                    <option value="TRANSFER">Transfer</option>
                  </Select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-text mb-1">Indication / Notes</label>
                <textarea
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Primary diagnosis or reason for admission..."
                  rows={3}
                  className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-1 focus:ring-brand"
                />
              </div>

              <div className="flex justify-end gap-3 pt-3 border-t border-border">
                <button
                  type="button"
                  onClick={() => setShowNewModal(false)}
                  className="px-4 py-2 border border-border rounded-lg text-sm text-text hover:bg-surface-subtle"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingNew}
                  className="px-4 py-2 bg-brand hover:bg-brand-hover text-brand-foreground rounded-lg text-sm font-medium disabled:opacity-50"
                >
                  {submittingNew ? 'Creating...' : 'Create Admission'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {transferringAdm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-text/50 p-4">
          <div className="bg-surface border border-border rounded-xl max-w-md w-full p-6 space-y-4 shadow-xl">
            <h2 className="text-base font-bold text-text">Transfer Patient Bed</h2>
            <p className="text-xs text-text-muted">
              Move {transferringAdm.patient?.firstName} {transferringAdm.patient?.lastName} ({transferringAdm.admissionNumber}) to another available bed.
            </p>
            {transferError && (
              <div className="p-2.5 rounded-lg bg-critical-bg border border-critical-border text-xs text-critical-text">
                {transferError}
              </div>
            )}
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!transferBedId || submittingTransfer) return;
                try {
                  setSubmittingTransfer(true);
                  setTransferError('');
                  await ipdApi.transfer(transferringAdm.id, {
                    toBedId: transferBedId,
                    reason: transferReason.trim() || undefined,
                  });
                  setTransferringAdm(null);
                  await loadAdmissions();
                } catch (err: any) {
                  setTransferError(err?.message || 'Failed to transfer bed');
                } finally {
                  setSubmittingTransfer(false);
                }
              }}
              className="space-y-4"
            >
              <div>
                <label className="block text-xs font-medium text-text mb-1">Target Available Bed *</label>
                <select
                  value={transferBedId}
                  onChange={(e) => setTransferBedId(e.target.value)}
                  disabled={fetchingBeds}
                  required
                  className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-surface text-text"
                >
                  <option value="">{fetchingBeds ? 'Loading available beds...' : 'Select an available bed...'}</option>
                  {availableBeds.map((b: any) => (
                    <option key={b.id} value={b.id}>
                      {b.ward?.name || 'Ward'} — {b.bedNumber} ({b.bedType})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-text mb-1">Transfer Reason</label>
                <input
                  type="text"
                  value={transferReason}
                  onChange={(e) => setTransferReason(e.target.value)}
                  placeholder="Optional transfer reason..."
                  className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-surface text-text"
                />
              </div>
              <div className="flex justify-end gap-3 pt-2 border-t border-border">
                <button
                  type="button"
                  onClick={() => setTransferringAdm(null)}
                  className="px-4 py-2 border border-border rounded-lg text-sm text-text hover:bg-surface-subtle"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingTransfer || !transferBedId}
                  className="px-4 py-2 bg-brand hover:bg-brand-hover text-brand-foreground rounded-lg text-sm font-medium disabled:opacity-50"
                >
                  {submittingTransfer ? 'Transferring...' : 'Confirm Transfer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Cancel Admission Request Modal */}
      <Dialog
        isOpen={Boolean(cancelAdmTarget)}
        onClose={() => !cancellingAdm && setCancelAdmTarget(null)}
        title="Cancel Admission Request"
        description="Provide a reason to cancel this admission request."
        maxWidth="md"
      >
        {cancelAdmTarget && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (cancellingAdm) return;
              const reason = cancelAdmReason.trim();
              if (reason.length < 3) {
                setCancelAdmError('Please enter a reason (min 3 characters).');
                return;
              }
              try {
                setCancellingAdm(true);
                setCancelAdmError('');
                await ipdApi.cancelAdmission(cancelAdmTarget.id, reason);
                setCancelAdmTarget(null);
                setCancelAdmReason('');
                invalidateClientGetCache('/ipd');
                await loadAdmissions();
              } catch (err: any) {
                setCancelAdmError(err?.message || 'Failed to cancel admission request');
              } finally {
                setCancellingAdm(false);
              }
            }}
            className="space-y-4"
          >
            <div className="p-3 rounded-lg bg-critical-bg border border-critical-border text-xs text-critical-text">
              <strong>
                {cancelAdmTarget.patient?.firstName} {cancelAdmTarget.patient?.lastName}
              </strong>{' '}
              ({cancelAdmTarget.admissionNumber || cancelAdmTarget.status})
            </div>
            {cancelAdmError && (
              <div role="alert" className="p-2.5 rounded-lg bg-critical-bg border border-critical-border text-critical-text text-xs">
                {cancelAdmError}
              </div>
            )}
            <div>
              <label className="block text-xs font-medium text-text mb-1">
                Cancellation Reason (min 3 chars) *
              </label>
              <textarea
                rows={3}
                value={cancelAdmReason}
                onChange={(e) => {
                  setCancelAdmReason(e.target.value);
                  if (cancelAdmError) setCancelAdmError('');
                }}
                placeholder="Enter reason to cancel admission request..."
                className="w-full px-3 py-2 border border-border rounded-lg text-xs bg-surface text-text"
                autoFocus
                required
              />
            </div>
            <div className="flex justify-end gap-2.5 pt-3 border-t border-border">
              <button
                type="button"
                onClick={() => setCancelAdmTarget(null)}
                disabled={cancellingAdm}
                className="px-4 py-2 border border-border rounded-lg text-xs font-medium text-text"
              >
                Keep Request
              </button>
              <button
                type="submit"
                disabled={cancellingAdm || cancelAdmReason.trim().length < 3}
                className="px-4 py-2 bg-critical hover:opacity-90 text-brand-foreground rounded-lg text-xs font-semibold disabled:opacity-50"
              >
                {cancellingAdm ? 'Cancelling...' : 'Confirm Cancellation'}
              </button>
            </div>
          </form>
        )}
      </Dialog>
    </div>
  );
}
