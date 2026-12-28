'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import { ipdApi, invalidateClientGetCache } from '@/lib/api';
import { usePermissions } from '@/lib/permissions';
import { formatDateTimeIN } from '@/lib/dateFormat';
import { formatBloodGroup } from '@/lib/validation';
import { Select, Skeleton } from '@enterprise-hms/ui';
import { PatientPicker } from '@/components/PatientPicker';

export default function IpdDashboard() {
  const { can } = usePermissions();
  const canAdmitPatient = can('ipd.admissions.create');
  const canAssignBed = can('ipd.admissions.edit') || can('ipd.beds.allocate');
  const [loading, setLoading] = useState(true);
  const [admissions, setAdmissions] = useState<any[]>([]);
  const [bedBoard, setBedBoard] = useState<any>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');

  // Quick Admission Modal
  const [showAdmitModal, setShowAdmitModal] = useState(false);
  const [beds, setBeds] = useState<any[]>([]);
  const [selectedPatientId, setSelectedPatientId] = useState('');
  const [selectedBedId, setSelectedBedId] = useState('');
  const [admissionType, setAdmissionType] = useState('PLANNED');
  const [admissionSource, setAdmissionSource] = useState('DIRECT');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [createdBanner, setCreatedBanner] = useState<{
    id: string;
    admissionNumber: string;
    status: string;
    bedLabel?: string;
  } | null>(null);

  // Assign Bed Modal (for REQUESTED / Bed Pending admissions)
  const [assigningAdm, setAssigningAdm] = useState<any | null>(null);
  const [assignBedId, setAssignBedId] = useState('');
  const [assigningBed, setAssigningBed] = useState(false);
  const [assignError, setAssignError] = useState('');

  const loadData = async (statusOverride?: string) => {
    try {
      setLoading(true);
      setErrorMsg('');
      const activeFilter = statusOverride ?? statusFilter;
      const admParams = {
        ...(activeFilter !== 'ALL' ? { status: activeFilter } : {}),
        limit: 200,
      };
      const [admRes, boardRes] = await Promise.all([
        ipdApi.getAdmissions(admParams),
        ipdApi.getBedBoard().catch((e) => {
          console.warn('Bed board fetch warning:', e.message);
          return { success: false, data: null };
        }),
      ]);
      setAdmissions(admRes.data || []);
      setBedBoard(boardRes.data || null);
    } catch (err: any) {
      console.error('Failed to load IPD data', err);
      setErrorMsg(err.message || 'Unable to load inpatient records.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [statusFilter]);

  const openQuickAdmit = async () => {
    setShowAdmitModal(true);
    setErrorMsg('');
    try {
      invalidateClientGetCache('/ipd/beds');
      const bedsRes = await ipdApi.getBeds({ status: 'AVAILABLE' });
      setBeds(bedsRes.data || []);
    } catch (err: any) {
      setBeds([]);
      setErrorMsg(err?.message || 'Unable to load available beds.');
    }
  };

  const openAssignBedModal = async (adm: any) => {
    setAssigningAdm(adm);
    setAssignBedId('');
    setAssignError('');
    try {
      invalidateClientGetCache('/ipd/beds');
      const bedsRes = await ipdApi.getBeds({ status: 'AVAILABLE' });
      setBeds(bedsRes.data || []);
    } catch (err: any) {
      setBeds([]);
      setAssignError(err?.message || 'Unable to load available beds.');
    }
  };

  const handleAssignBed = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assigningAdm || !assignBedId) {
      setAssignError('Please select an available bed.');
      return;
    }
    try {
      setAssigningBed(true);
      setAssignError('');
      await ipdApi.allocateBed(assigningAdm.id, { bedId: assignBedId });
      setAssigningAdm(null);
      setAssignBedId('');
      invalidateClientGetCache('/ipd');
      await loadData();
    } catch (err: any) {
      setAssignError(err?.message || 'Failed to assign bed.');
    } finally {
      setAssigningBed(false);
    }
  };

  const handleCreateAdmission = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPatientId) {
      setErrorMsg('Please select a patient');
      return;
    }
    try {
      setSubmitting(true);
      setErrorMsg('');
      const res = await ipdApi.createAdmission({
        patientId: selectedPatientId,
        bedId: selectedBedId || undefined,
        admissionType,
        admissionSource,
        reason: reason || 'Inpatient admission',
      });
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
      setShowAdmitModal(false);
      setSelectedPatientId('');
      setSelectedBedId('');
      setReason('');
      invalidateClientGetCache('/ipd');
      invalidateClientGetCache('/analytics');
      await loadData();
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to admit patient');
    } finally {
      setSubmitting(false);
    }
  };

  const filteredAdmissions = admissions.filter((adm) => {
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
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold text-text tracking-tight">IPD Inpatient Command Center</h1>
          <p className="text-text-muted text-sm mt-0.5">
            Real-time inpatient census, ward telemetry, and clinical admission tracking.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <Link
            href="/ipd/bed-board"
            className="inline-flex items-center px-3.5 py-2 border border-border text-sm font-medium rounded-lg text-text bg-surface hover:bg-surface-subtle shadow-sm"
          >
            Bed Board Grid
          </Link>
          {canAdmitPatient && (
            <button
              onClick={openQuickAdmit}
              className="inline-flex items-center px-4 py-2 border border-transparent text-sm font-medium rounded-lg text-brand-foreground bg-brand hover:bg-brand-hover shadow-sm"
            >
              Admit Patient
            </button>
          )}
        </div>
      </div>

      {/* Metric Cards */}
      {createdBanner && (
        <div
          role="status"
          className="p-3.5 rounded-xl border border-stable-border bg-stable-bg text-stable-text flex flex-wrap items-center justify-between gap-3 text-sm"
        >
          <span>
            Admission created: <span className="font-mono font-semibold">{createdBanner.admissionNumber}</span>{' '}
            (ID: <span className="font-mono text-xs">{createdBanner.id}</span>)
            {createdBanner.bedLabel
              ? ` • Bed ${createdBanner.bedLabel}`
              : ' • Bed Pending (assign from Admissions or Bed Board)'}
          </span>
          <div className="flex items-center gap-3">
            <Link
              href={`/ipd/chart/${createdBanner.id}`}
              className="font-semibold underline hover:no-underline"
            >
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

      {errorMsg && !showAdmitModal && (
        <div role="alert" className="p-3.5 rounded-xl border border-critical-border bg-critical-bg text-critical-text text-sm">
          {errorMsg}
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-surface p-5 rounded-xl border border-border shadow-sm">
          <p className="text-xs font-semibold uppercase tracking-wider text-text-muted">Active Inpatient Census</p>
          {loading ? (
            <Skeleton className="h-8 w-16 mt-2" />
          ) : (
            <p className="text-2xl font-bold text-text mt-2 tabular-nums">
              {errorMsg && !bedBoard && admissions.length === 0
                ? '—'
                : bedBoard?.activeAdmissionsCount ??
                  bedBoard?.occupiedBeds ??
                  admissions.filter((a) => ['ADMITTED', 'TRANSFERRED', 'DISCHARGE_PLANNED'].includes(a.status)).length}
            </p>
          )}
          <p className="text-xs text-text-muted mt-1">
            {(bedBoard?.requestedAdmissionsCount ?? admissions.filter((a) => a.status === 'REQUESTED').length) > 0
              ? `${bedBoard?.requestedAdmissionsCount ?? admissions.filter((a) => a.status === 'REQUESTED').length} pending bed allocation • ${bedBoard?.occupiedBeds ?? 0} occupied bed${(bedBoard?.occupiedBeds ?? 0) === 1 ? '' : 's'}`
              : `${bedBoard?.occupiedBeds ?? 0} currently assigned to beds`}
          </p>
        </div>

        <div className="bg-surface p-5 rounded-xl border border-border shadow-sm">
          <p className="text-xs font-semibold uppercase tracking-wider text-text-muted">Available Beds</p>
          {loading ? (
            <Skeleton className="h-8 w-16 mt-2" />
          ) : (
            <p className="text-2xl font-bold text-stable mt-2 tabular-nums">
              {bedBoard ? bedBoard.availableBeds ?? 0 : '—'}
            </p>
          )}
          <p className="text-xs text-text-muted mt-1">Ready for immediate intake</p>
        </div>

        <div className="bg-surface p-5 rounded-xl border border-border shadow-sm">
          <p className="text-xs font-semibold uppercase tracking-wider text-text-muted">Occupancy Rate</p>
          {loading ? (
            <Skeleton className="h-8 w-16 mt-2" />
          ) : (
            <p className="text-2xl font-bold text-info mt-2 tabular-nums">
              {bedBoard ? `${bedBoard.metrics?.occupancyRatePercent ?? bedBoard.occupancyRate ?? 0}%` : '—'}
            </p>
          )}
          <p className="text-xs text-text-muted mt-1">Across all active wards</p>
        </div>

        <div className="bg-surface p-5 rounded-xl border border-border shadow-sm">
          <p className="text-xs font-semibold uppercase tracking-wider text-text-muted">Terminal Cleaning Queue</p>
          {loading ? (
            <Skeleton className="h-8 w-16 mt-2" />
          ) : (
            <p className="text-2xl font-bold text-warning mt-2 tabular-nums">
              {bedBoard ? bedBoard.cleaningBeds ?? 0 : '—'}
            </p>
          )}
          <p className="text-xs text-text-muted mt-1">Housekeeping turnarounds pending</p>
        </div>
      </div>

      {/* Main Table: Inpatient Registry */}
      <div className="bg-surface border border-border rounded-xl shadow-sm overflow-hidden">
        <div className="p-4 border-b border-border flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold text-text">Inpatient Registry</h2>
            <span className="bg-surface-subtle text-text-muted text-xs px-2.5 py-0.5 rounded-full font-medium">
              {filteredAdmissions.length} record{filteredAdmissions.length === 1 ? '' : 's'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            <input
              type="text"
              placeholder="Search patient, MRN, admission #..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="px-3 py-1.5 border border-border rounded-lg text-sm focus:outline-none focus:ring-1 focus:ring-brand w-full sm:w-64"
            />
            <Select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-3 py-1.5 border border-border rounded-lg text-sm focus:outline-none focus:ring-1 focus:ring-brand bg-surface"
            >
              <option value="ALL">All Statuses</option>
              <option value="ACTIVE">Active (Admitted + Requested)</option>
              <option value="REQUESTED">Requested</option>
              <option value="ADMITTED">Admitted</option>
              <option value="TRANSFERRED">Transferred</option>
              <option value="DISCHARGE_PLANNED">Discharge Planned</option>
              <option value="DISCHARGED">Discharged</option>
              <option value="CANCELLED">Cancelled</option>
            </Select>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm text-text-muted">
            <thead className="bg-surface-subtle border-b border-border text-xs uppercase text-text-muted font-semibold tracking-wider">
              <tr>
                <th className="px-4 py-3">Admission #</th>
                <th className="px-4 py-3">Patient Details</th>
                <th className="px-4 py-3">Ward / Bed</th>
                <th className="px-4 py-3">Admission Date</th>
                <th className="px-4 py-3">Type / Source</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {loading ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-text-muted">
                    Loading inpatient registry...
                  </td>
                </tr>
              ) : filteredAdmissions.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-text-muted">
                    No matching inpatient records found.
                  </td>
                </tr>
              ) : (
                filteredAdmissions.map((adm) => {
                  const patientName = `${adm.patient?.firstName || ''} ${adm.patient?.lastName || ''}`;
                  const currentBed = adm.bedAllocations?.find((a: any) => a.status === 'ACTIVE')?.bed;

                  return (
                    <tr key={adm.id} className="hover:bg-surface-subtle/80 transition-colors">
                      <td className="px-4 py-3 font-mono font-medium text-text text-xs">
                        {adm.admissionNumber}
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-text">{patientName}</div>
                        <div className="text-xs text-text-muted">
                          MRN: {adm.patient?.mrn || 'N/A'} • {adm.patient?.gender} • {formatBloodGroup(adm.patient?.bloodGroup, 'Blood Group Unspecified')}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        {currentBed ? (
                          <div>
                            <span className="font-medium text-text">{currentBed.bedNumber}</span>
                            <span className="text-xs text-text-muted block">
                              {currentBed.ward?.name || 'General Ward'} • {currentBed.bedType}
                            </span>
                          </div>
                        ) : adm.status === 'DISCHARGED' ? (
                          <span className="text-xs text-text-muted">Bed Released</span>
                        ) : (
                          <span className="text-xs text-warning-text bg-warning-bg border border-warning-border px-2 py-0.5 rounded font-medium">
                            Bed Pending
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs text-text-muted whitespace-nowrap">
                        {formatDateTimeIN(adm.admissionDate)}
                      </td>
                      <td className="px-4 py-3 text-xs">
                        <span className="font-medium text-text">{adm.admissionType}</span>
                        <span className="text-text-muted block">via {adm.admissionSource}</span>
                      </td>
                      <td className="px-4 py-3">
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
                      <td className="px-4 py-3 text-right">
                        <div className="flex items-center justify-end gap-2">
                          {canAssignBed && !currentBed && !['DISCHARGED', 'CANCELLED'].includes(adm.status) && (
                            <button
                              type="button"
                              onClick={() => void openAssignBedModal(adm)}
                              className="inline-flex items-center text-xs font-semibold text-brand-foreground bg-info hover:opacity-90 px-3 py-1.5 rounded-lg transition-colors"
                            >
                              Assign Bed
                            </button>
                          )}
                          <Link
                            href={`/ipd/chart/${adm.id}`}
                            className="inline-flex items-center text-xs font-semibold text-info hover:text-info-text bg-info-bg px-3 py-1.5 rounded-lg border border-info-border transition-colors"
                          >
                            Clinical Chart & MAR
                          </Link>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Quick Admit Modal */}
      {showAdmitModal && (
        <div className="fixed inset-0 z-50 bg-surface/50 flex items-center justify-center p-4">
          <div className="bg-surface rounded-xl shadow-xl max-w-lg w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex justify-between items-center border-b border-border pb-3">
              <h3 className="text-lg font-semibold text-text">Direct Inpatient Admission</h3>
              <button
                onClick={() => setShowAdmitModal(false)}
                className="text-text-muted hover:text-text-muted text-lg font-bold"
              >
                x
              </button>
            </div>

            {errorMsg && (
              <div className="p-3 bg-critical-bg border border-critical-border text-critical-text text-xs rounded-lg">
                {errorMsg}
              </div>
            )}

            <form onSubmit={handleCreateAdmission} className="space-y-4">
              <div>
                <PatientPicker
                  label="Select Patient"
                  value={selectedPatientId}
                  onSelect={(patient) => setSelectedPatientId(patient?.id || '')}
                  required
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-text mb-1">Allocate Bed (Optional)</label>
                <Select
                  value={selectedBedId}
                  onChange={(e) => setSelectedBedId(e.target.value)}
                  className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-1 focus:ring-brand bg-surface"
                >
                  <option value="">-- Bed Allocation Later --</option>
                  {beds.map((b) => (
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
                    <option value="TRANSFER">External Transfer</option>
                  </Select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-text mb-1">Clinical Indication / Reason</label>
                <textarea
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Primary complaint, provisional diagnosis, or reason for inpatient care..."
                  rows={3}
                  className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-1 focus:ring-brand"
                />
              </div>

              <div className="flex justify-end gap-3 pt-3 border-t border-border">
                <button
                  type="button"
                  onClick={() => setShowAdmitModal(false)}
                  className="px-4 py-2 border border-border rounded-lg text-sm text-text hover:bg-surface-subtle"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 bg-brand hover:bg-brand-hover text-brand-foreground rounded-lg text-sm font-medium disabled:opacity-50"
                >
                  {submitting ? 'Admitting...' : 'Confirm Admission'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Assign Bed Modal */}
      {assigningAdm && (
        <div className="fixed inset-0 bg-text/50 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-surface rounded-xl max-w-md w-full p-6 shadow-xl border border-border">
            <div className="flex justify-between items-center mb-4 pb-3 border-b border-border">
              <div>
                <h2 className="text-lg font-bold text-text">Assign Bed</h2>
                <p className="text-xs text-text-muted">
                  {assigningAdm.admissionNumber} — {assigningAdm.patient?.firstName} {assigningAdm.patient?.lastName}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAssigningAdm(null)}
                className="text-text-muted hover:text-text"
              >
                x
              </button>
            </div>
            {assignError && (
              <div className="mb-3 p-2.5 bg-critical-bg border border-critical-border text-critical-text rounded text-xs">
                {assignError}
              </div>
            )}
            <form onSubmit={handleAssignBed} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-text mb-1">Select Available Bed *</label>
                <Select
                  value={assignBedId}
                  onChange={(e) => setAssignBedId(e.target.value)}
                  className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-surface"
                  required
                >
                  <option value="">-- Choose an available bed --</option>
                  {beds.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.bedNumber} ({b.ward?.name || 'Ward'} • {b.bedType})
                    </option>
                  ))}
                </Select>
                {beds.length === 0 && (
                  <p className="text-xs text-warning-text mt-1">
                    No AVAILABLE beds found. Complete housekeeping or mark a bed clean first.
                  </p>
                )}
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-border">
                <button
                  type="button"
                  onClick={() => setAssigningAdm(null)}
                  className="px-4 py-2 border border-border rounded-lg text-sm text-text hover:bg-surface-subtle"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={assigningBed || !assignBedId}
                  className="px-4 py-2 bg-brand hover:bg-brand-hover text-brand-foreground rounded-lg text-sm font-medium disabled:opacity-50"
                >
                  {assigningBed ? 'Assigning...' : 'Assign Bed'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
