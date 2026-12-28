'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import { ipdApi, housekeepingApi } from '@/lib/api';
import { usePermissions } from '@/lib/permissions';
import { Select, Button, Dialog, Input, Skeleton } from '@enterprise-hms/ui';

export default function BedBoardPage() {
  const { can } = usePermissions();
  const canCreateWard = can('ipd.wards.create');
  const canCreateBed = can('ipd.beds.create');
  const canEditAdmission = can('ipd.admissions.edit') || can('ipd.beds.allocate');
  const [loading, setLoading] = useState(true);
  const [bedBoard, setBedBoard] = useState<any>(null);
  const [selectedWardId, setSelectedWardId] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [actionSuccess, setActionSuccess] = useState<string>('');
  const [actionError, setActionError] = useState<string>('');
  const [isWardOpen, setIsWardOpen] = useState(false);
  const [isBedOpen, setIsBedOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [transferTarget, setTransferTarget] = useState<{
    admissionId: string;
    patientName: string;
    currentBedNumber: string;
    wardName: string;
  } | null>(null);
  const [transferBedId, setTransferBedId] = useState('');
  const [transferReason, setTransferReason] = useState('');
  const [transferring, setTransferring] = useState(false);
  const [wardForm, setWardForm] = useState({ name: '', code: '', wardType: 'GENERAL', capacity: '10', floor: '' });
  const [bedForm, setBedForm] = useState({ wardId: '', bedNumber: '', bedType: 'REGULAR', dailyRate: '1500' });

  const loadBoard = async () => {
    try {
      setLoading(true);
      const res = await ipdApi.getBedBoard();
      setBedBoard(res.data || null);
    } catch (err: any) {
      console.error('Failed to load bed board', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadBoard();
  }, []);

  const [updatingBedId, setUpdatingBedId] = useState<string | null>(null);

  const handleUpdateStatus = async (bedId: string, newStatus: string) => {
    if (updatingBedId) return;
    try {
      setUpdatingBedId(bedId);
      setActionSuccess('');
      setActionError('');
      await ipdApi.updateBedStatus(bedId, newStatus);
      setBedBoard((prev: any) =>
        prev
          ? {
              ...prev,
              wards: (prev.wards || []).map((w: any) => ({
                ...w,
                beds: (w.beds || []).map((b: any) => (b.id === bedId ? { ...b, status: newStatus } : b)),
              })),
            }
          : prev
      );
      setActionSuccess(
        newStatus === 'AVAILABLE'
          ? 'Bed certified available and ready for admission.'
          : `Bed status updated to ${newStatus.toLowerCase()}.`
      );
      void loadBoard();
    } catch (err: any) {
      setActionError(err.message || 'Failed to update bed status');
    } finally {
      setUpdatingBedId(null);
    }
  };

  const handleRequestCleaning = async (bedId: string, wardId: string) => {
    try {
      setActionSuccess('');
      setActionError('');
      // Update bed to CLEANING
      await ipdApi.updateBedStatus(bedId, 'CLEANING');
      // Create housekeeping terminal clean task
      await housekeepingApi.createTask({
        locationRef: bedId,
        locationType: 'BED',
        taskType: 'TERMINAL',
        priority: 'HIGH',
      });
      setActionSuccess('Housekeeping terminal cleaning requested');
      await loadBoard();
    } catch (err: any) {
      setActionError(err.message || 'Failed to request housekeeping');
    }
  };

  const wards = (bedBoard?.wards || []).map((w: any) => {
    const beds = (w.beds || []).map((b: any) => {
      const alloc = (b.allocations || [])[0];
      const adm = alloc?.admission;
      return {
        bedId: b.id,
        bedNumber: b.bedNumber,
        bedType: b.bedType,
        status: b.status,
        admissionId: adm?.id,
        patient: adm?.patient
          ? { name: `${adm.patient.firstName} ${adm.patient.lastName}`, mrn: adm.patient.mrn }
          : null,
        latestNews2: adm?.latestNews2 || null,
      };
    });
    const occupied = beds.filter((b: any) => b.status === 'OCCUPIED').length;
    const available = beds.filter((b: any) => b.status === 'AVAILABLE').length;
    return {
      wardId: w.id,
      wardName: w.name,
      wardType: w.wardType,
      beds,
      totalBeds: beds.length,
      occupiedBeds: occupied,
      availableBeds: available,
      occupancyRate: beds.length ? Math.round((occupied / beds.length) * 100) : 0,
    };
  });
  const filteredWards = selectedWardId === 'ALL'
    ? wards
    : wards.filter((w: any) => w.wardId === selectedWardId);

  return (
    <div className="space-y-6">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold text-text tracking-tight">Inpatient Bed Board</h1>
          <p className="text-text-muted text-sm mt-0.5">
            Real-time visual telemetry of beds, occupancy, and environmental cleaning states.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canCreateWard && (
            <Button variant="secondary" onClick={() => setIsWardOpen(true)}>
              + Add Ward
            </Button>
          )}
          {canCreateBed && (
            <Button
              variant="secondary"
              onClick={() => {
                const targetWardId = bedForm.wardId || wards[0]?.wardId || '';
                const targetWard = wards.find((w: any) => w.wardId === targetWardId);
                const prefix = String(targetWard?.wardCode || targetWard?.wardName || 'BED')
                  .trim()
                  .toUpperCase()
                  .replace(/[^A-Z0-9-]+/g, '')
                  .slice(0, 8) || 'BED';
                const existingNums = new Set((targetWard?.beds || []).map((b: any) => String(b.bedNumber || '').toUpperCase()));
                let seq = (targetWard?.beds?.length || 0) + 1;
                let autoBed = `${prefix}-${String(seq).padStart(2, '0')}`;
                while (existingNums.has(autoBed)) {
                  seq++;
                  autoBed = `${prefix}-${String(seq).padStart(2, '0')}`;
                }
                setBedForm((prev) => ({
                  ...prev,
                  wardId: targetWardId,
                  bedNumber: prev.bedNumber.trim() ? prev.bedNumber : autoBed,
                }));
                setIsBedOpen(true);
              }}
            >
              + Add Bed
            </Button>
          )}
          <Link
            href="/ipd/admissions"
            className="inline-flex items-center px-4 py-2 border border-transparent text-sm font-medium rounded-lg text-brand-foreground bg-brand hover:bg-brand-hover shadow-sm"
          >
            View Admissions
          </Link>
        </div>
      </div>

      {actionSuccess && (
        <div className="p-3 bg-stable-bg border border-stable-border text-stable-text text-xs rounded-lg flex justify-between items-center">
          <span>{actionSuccess}</span>
          <button onClick={() => setActionSuccess('')} className="text-stable font-bold">x</button>
        </div>
      )}
      {actionError && (
        <div className="p-3 bg-critical-bg border border-critical-border text-critical-text text-xs rounded-lg flex justify-between items-center">
          <span>{actionError}</span>
          <button onClick={() => setActionError('')} className="text-critical font-bold">x</button>
        </div>
      )}

      {/* Overview Stat Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        <div className="bg-surface p-4 rounded-xl border border-border shadow-sm">
          <p className="text-xs text-text-muted font-medium uppercase">Total Beds</p>
          {loading ? <Skeleton className="h-7 w-12 mt-1.5" /> : <p className="text-xl font-bold text-text mt-1">{bedBoard?.totalBeds ?? 0}</p>}
        </div>
        <div className="bg-surface p-4 rounded-xl border border-border shadow-sm">
          <p className="text-xs text-text-muted font-medium uppercase">Available</p>
          {loading ? <Skeleton className="h-7 w-12 mt-1.5" /> : <p className="text-xl font-bold text-stable mt-1">{bedBoard?.availableBeds ?? 0}</p>}
        </div>
        <div className="bg-surface p-4 rounded-xl border border-border shadow-sm">
          <p className="text-xs text-text-muted font-medium uppercase">Occupied</p>
          {loading ? <Skeleton className="h-7 w-12 mt-1.5" /> : <p className="text-xl font-bold text-critical mt-1">{bedBoard?.occupiedBeds ?? 0}</p>}
        </div>
        <div className="bg-surface p-4 rounded-xl border border-border shadow-sm">
          <p className="text-xs text-text-muted font-medium uppercase">Awaiting Certify / Cleaning</p>
          {loading ? <Skeleton className="h-7 w-12 mt-1.5" /> : <p className="text-xl font-bold text-warning mt-1">{bedBoard?.cleaningBeds ?? 0}</p>}
        </div>
        <div className="bg-surface p-4 rounded-xl border border-border shadow-sm">
          <p className="text-xs text-text-muted font-medium uppercase">Occupancy</p>
          {loading ? <Skeleton className="h-7 w-14 mt-1.5" /> : <p className="text-xl font-bold text-info mt-1">{bedBoard?.metrics?.occupancyRatePercent ?? 0}%</p>}
        </div>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center gap-3 bg-surface p-3 rounded-xl border border-border shadow-sm">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-text-muted uppercase tracking-wider">Ward:</span>
          <Select
            value={selectedWardId}
            onChange={(e) => setSelectedWardId(e.target.value)}
            className="px-3 py-1.5 border border-border rounded-lg text-xs font-medium focus:outline-none focus:ring-1 focus:ring-brand bg-surface"
          >
            <option value="ALL">All Wards ({wards.length})</option>
            {wards.map((w: any) => (
              <option key={w.wardId} value={w.wardId}>
                {w.wardName} ({w.totalBeds} beds)
              </option>
            ))}
          </Select>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-text-muted uppercase tracking-wider">Status:</span>
          <Select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-3 py-1.5 border border-border rounded-lg text-xs font-medium focus:outline-none focus:ring-1 focus:ring-brand bg-surface"
          >
            <option value="ALL">All Bed States</option>
            <option value="AVAILABLE">Available</option>
            <option value="OCCUPIED">Occupied</option>
            <option value="CLEANING">Cleaning</option>
            <option value="MAINTENANCE">Maintenance</option>
          </Select>
        </div>
      </div>

      {/* Bed Grid by Ward */}
      {loading ? (
        <div className="p-12 text-center text-text-muted bg-surface rounded-xl border border-border">
          Loading bed board telemetry...
        </div>
      ) : filteredWards.length === 0 ? (
        <div className="p-12 text-center text-text-muted bg-surface rounded-xl border border-border">
          No wards or beds configured.
        </div>
      ) : (
        filteredWards.map((w: any) => {
          const displayedBeds = statusFilter === 'ALL'
            ? w.beds
            : w.beds.filter((b: any) => b.status === statusFilter);

          return (
            <div key={w.wardId} className="bg-surface border border-border rounded-xl shadow-sm overflow-hidden">
              <div className="p-4 border-b border-border bg-surface-subtle flex justify-between items-center">
                <div>
                  <h3 className="font-semibold text-text">{w.wardName}</h3>
                  <p className="text-xs text-text-muted mt-0.5">
                    Type: {w.wardType} • Occupancy: {w.occupiedBeds} / {w.totalBeds} ({w.occupancyRate}%)
                  </p>
                </div>
                <div className="flex items-center gap-2 text-xs">
                  <span className="inline-flex items-center px-2 py-0.5 rounded bg-stable-bg text-stable-text font-medium">
                    {w.availableBeds} Avail
                  </span>
                  <span className="inline-flex items-center px-2 py-0.5 rounded bg-critical-bg text-critical-text font-medium">
                    {w.occupiedBeds} Occ
                  </span>
                </div>
              </div>

              <div className="p-5">
                {displayedBeds.length === 0 ? (
                  <p className="text-xs text-text-muted py-4 text-center">
                    No beds matching filter in this ward.
                  </p>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3">
                    {displayedBeds.map((bed: any) => {
                      const isOccupied = bed.status === 'OCCUPIED';
                      const isAvailable = bed.status === 'AVAILABLE';
                      const isCleaning = bed.status === 'CLEANING';
                      const isMaintenance = bed.status === 'MAINTENANCE';

                      return (
                        <div
                          key={bed.bedId}
                          className={`p-3 rounded-lg border flex flex-col justify-between transition-shadow hover:shadow-md ${ isOccupied ?'bg-critical-bg/40 border-critical-border text-critical-text'
                              : isAvailable
                              ? 'bg-stable-bg/40 border-stable-border text-stable-text'
                              : isCleaning
                              ? 'bg-warning-bg/50 border-warning-border text-warning-text'
                              : 'bg-surface-subtle border-border text-text'
                          }`}
                        >
                          <div>
                            <div className="flex justify-between items-start">
                              <span className="font-mono font-bold text-sm">{bed.bedNumber}</span>
                              <span
                                className={`text-[10px] uppercase font-bold px-1.5 py-0.5 rounded ${ isOccupied ?'bg-critical-bg text-critical-text'
                                    : isAvailable
                                    ? 'bg-stable-bg text-stable-text'
                                    : isCleaning
                                    ? 'bg-warning-bg text-warning-text'
                                    : 'bg-surface-subtle text-text'
                                }`}
                              >
                                {bed.status}
                              </span>
                            </div>

                            <p className="text-[11px] text-text-muted mt-1">{bed.bedType}</p>

                            {bed.patient ? (
                              <div className="mt-2 pt-2 border-t border-critical-border">
                                <p className="font-semibold text-xs text-text truncate">
                                  {bed.patient.name}
                                </p>
                                <p className="text-[10px] text-text-muted">
                                  MRN: {bed.patient.mrn}
                                </p>
                                {bed.latestNews2 && (
                                  <span
                                    className={`inline-block mt-1 text-[10px] font-bold px-1.5 py-0.5 rounded border ${
                                      bed.latestNews2.news2Risk === 'HIGH'
                                        ? 'bg-critical-bg text-critical-text border-critical-border'
                                        : bed.latestNews2.news2Risk === 'MEDIUM'
                                        ? 'bg-warning-bg text-warning-text border-warning-border'
                                        : 'bg-stable-bg text-stable-text border-stable-border'
                                    }`}
                                  >
                                    NEWS2 {bed.latestNews2.news2Score} · {bed.latestNews2.news2Risk}
                                  </span>
                                )}
                                {bed.admissionId && (
                                  <div className="flex items-center justify-between gap-2 mt-1">
                                    <Link
                                      href={`/ipd/chart/${bed.admissionId}`}
                                      className="text-[11px] font-semibold text-info hover:underline"
                                    >
                                      Chart & MAR →
                                    </Link>
                                    {canEditAdmission && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setActionError('');
                                          setActionSuccess('');
                                          setTransferBedId('');
                                          setTransferReason('');
                                          setTransferTarget({
                                            admissionId: bed.admissionId,
                                            patientName: bed.patient?.name || 'Patient',
                                            currentBedNumber: bed.bedNumber,
                                            wardName: w.wardName,
                                          });
                                        }}
                                        className="text-[11px] font-semibold text-brand hover:underline"
                                      >
                                        Transfer
                                      </button>
                                    )}
                                  </div>
                                )}
                              </div>
                            ) : (
                              <p className="text-[11px] text-text-muted mt-2 italic">Unoccupied</p>
                            )}
                          </div>

                          {/* Quick Actions */}
                          {canEditAdmission && (
                            <div className="mt-3 pt-2 border-t border-border/60 flex items-center justify-between text-[11px]">
                              {isAvailable && (
                                <button
                                  onClick={() => handleRequestCleaning(bed.bedId, w.wardId)}
                                  className="text-text-muted hover:text-text font-medium"
                                >
                                  Mark Clean
                                </button>
                              )}
                              {isCleaning && (
                                <button
                                  type="button"
                                  disabled={updatingBedId === bed.bedId}
                                  onClick={() => handleUpdateStatus(bed.bedId, 'AVAILABLE')}
                                  className="text-stable-text hover:text-stable-text font-semibold disabled:opacity-50"
                                >
                                  {updatingBedId === bed.bedId ? 'Certifying...' : 'Certify Available'}
                                </button>
                              )}
                              {!isOccupied && !isMaintenance && (
                                <button
                                  onClick={() => handleUpdateStatus(bed.bedId, 'MAINTENANCE')}
                                  className="text-text-muted hover:text-text"
                                >
                                  Maintenance
                                </button>
                              )}
                              {isMaintenance && (
                                <button
                                  onClick={() => handleUpdateStatus(bed.bedId, 'AVAILABLE')}
                                  className="text-stable-text hover:text-stable-text font-semibold"
                                >
                                  Restore
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          );
        })
      )}
      {/* Add Ward Modal */}
      <Dialog isOpen={isWardOpen} onClose={() => setIsWardOpen(false)} title="Add Ward">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setSaving(true);
            setActionError('');
            try {
              await ipdApi.createWard({
                name: wardForm.name.trim(),
                code: wardForm.code.trim(),
                wardType: wardForm.wardType,
                capacity: Number(wardForm.capacity) || 10,
                floor: wardForm.floor.trim() || undefined,
              });
              setIsWardOpen(false);
              setWardForm({ name: '', code: '', wardType: 'GENERAL', capacity: '10', floor: '' });
              setActionSuccess('Ward created.');
              await loadBoard();
            } catch (err: any) {
              setActionError(err?.message || 'Failed to create ward');
            } finally {
              setSaving(false);
            }
          }}
          className="space-y-3 text-xs"
        >
          <Input
            label="Ward Name"
            value={wardForm.name}
            onChange={(e) => {
              const nextName = e.target.value;
              const words = nextName.trim().toUpperCase().replace(/[^A-Z0-9\s]/g, '').split(/\s+/).filter(Boolean);
              const base =
                words.length >= 2
                  ? words.map((w) => w[0]).join('').slice(0, 4)
                  : (words[0] || '').slice(0, 4);
              const taken = new Set(wards.map((w: any) => String(w.wardCode || '').toUpperCase()));
              let autoCode = base ? `${base}-01` : '';
              if (autoCode) {
                let seq = 1;
                while (taken.has(autoCode)) {
                  seq++;
                  autoCode = `${base}-${String(seq).padStart(2, '0')}`;
                }
              }
              setWardForm((prev) => ({
                ...prev,
                name: nextName,
                code: autoCode || prev.code,
              }));
            }}
            placeholder="e.g. General Ward A"
            required
          />
          <Input
            label="Ward Code (Auto-generated)"
            value={wardForm.code}
            onChange={(e) => setWardForm({ ...wardForm, code: e.target.value.toUpperCase() })}
            placeholder="Auto-generated from ward name"
            required
          />
          <Select
            label="Ward Type *"
            value={wardForm.wardType}
            onChange={(e) => setWardForm({ ...wardForm, wardType: e.target.value })}
            options={[
              { value: 'GENERAL', label: 'GENERAL' },
              { value: 'ICU', label: 'ICU' },
              { value: 'PRIVATE', label: 'PRIVATE' },
              { value: 'MATERNITY', label: 'MATERNITY' },
            ]}
          />
          <div className="grid grid-cols-2 gap-3">
            <Input label="Capacity" type="number" value={wardForm.capacity} onChange={(e) => setWardForm({ ...wardForm, capacity: e.target.value })} required />
            <Input label="Floor" value={wardForm.floor} onChange={(e) => setWardForm({ ...wardForm, floor: e.target.value })} placeholder="e.g. 1st Floor" />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setIsWardOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? 'Saving...' : 'Create Ward'}</Button>
          </div>
        </form>
      </Dialog>

      {/* Add Bed Modal */}
      <Dialog isOpen={isBedOpen} onClose={() => setIsBedOpen(false)} title="Add Bed">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setSaving(true);
            setActionError('');
            try {
              await ipdApi.createBed({
                wardId: bedForm.wardId,
                bedNumber: bedForm.bedNumber.trim(),
                bedType: bedForm.bedType,
                dailyRate: Number(bedForm.dailyRate) || 0,
              });
              setIsBedOpen(false);
              setBedForm({ wardId: wards[0]?.wardId || '', bedNumber: '', bedType: 'REGULAR', dailyRate: '1500' });
              setActionSuccess('Bed created.');
              await loadBoard();
            } catch (err: any) {
              setActionError(err?.message || 'Failed to create bed');
            } finally {
              setSaving(false);
            }
          }}
          className="space-y-3 text-xs"
        >
          <Select
            label="Ward *"
            value={bedForm.wardId}
            onChange={(e) => {
              const nextWardId = e.target.value;
              const targetWard = wards.find((w: any) => w.wardId === nextWardId);
              const prefix = String(targetWard?.wardCode || targetWard?.wardName || 'BED')
                .trim()
                .toUpperCase()
                .replace(/[^A-Z0-9-]+/g, '')
                .slice(0, 8) || 'BED';
              const existingNums = new Set((targetWard?.beds || []).map((b: any) => String(b.bedNumber || '').toUpperCase()));
              let seq = (targetWard?.beds?.length || 0) + 1;
              let autoBed = `${prefix}-${String(seq).padStart(2, '0')}`;
              while (existingNums.has(autoBed)) {
                seq++;
                autoBed = `${prefix}-${String(seq).padStart(2, '0')}`;
              }
              setBedForm({ ...bedForm, wardId: nextWardId, bedNumber: nextWardId ? autoBed : '' });
            }}
            options={[
              { value: '', label: 'Select a ward...' },
              ...wards.map((w: any) => ({ value: w.wardId, label: w.wardName })),
            ]}
            required
          />
          <Input
            label="Bed Number (Auto-generated)"
            value={bedForm.bedNumber}
            onChange={(e) => setBedForm({ ...bedForm, bedNumber: e.target.value.toUpperCase() })}
            placeholder="Auto-generated from ward"
            required
          />
          <div className="grid grid-cols-2 gap-3">
            <Select
              label="Bed Type *"
              value={bedForm.bedType}
              onChange={(e) => setBedForm({ ...bedForm, bedType: e.target.value })}
              options={[
                { value: 'REGULAR', label: 'REGULAR' },
                { value: 'ICU', label: 'ICU' },
                { value: 'OXYGEN', label: 'OXYGEN' },
                { value: 'VENTILATOR', label: 'VENTILATOR' },
                { value: 'ISOLATION', label: 'ISOLATION' },
              ]}
            />
            <Input label="Daily Rate" type="number" value={bedForm.dailyRate} onChange={(e) => setBedForm({ ...bedForm, dailyRate: e.target.value })} required />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setIsBedOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? 'Saving...' : 'Create Bed'}</Button>
          </div>
        </form>
      </Dialog>

      {/* Transfer Bed Modal */}
      <Dialog
        isOpen={Boolean(transferTarget)}
        onClose={() => setTransferTarget(null)}
        title="Transfer Patient Bed"
        description={
          transferTarget
            ? `Move ${transferTarget.patientName} from ${transferTarget.wardName} / ${transferTarget.currentBedNumber} to an available bed.`
            : ''
        }
      >
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!transferTarget || !transferBedId || transferring) return;
            try {
              setTransferring(true);
              setActionError('');
              setActionSuccess('');
              await ipdApi.transfer(transferTarget.admissionId, {
                toBedId: transferBedId,
                reason: transferReason.trim() || undefined,
              });
              setTransferTarget(null);
              setActionSuccess('Patient bed transferred successfully');
              await loadBoard();
            } catch (err: any) {
              setActionError(err?.message || 'Failed to transfer bed');
            } finally {
              setTransferring(false);
            }
          }}
          className="space-y-4"
        >
          <Select
            label="Target Available Bed *"
            value={transferBedId}
            onChange={(e) => setTransferBedId(e.target.value)}
            options={[
              { value: '', label: 'Select an available bed...' },
              ...wards.flatMap((w: any) =>
                (w.beds || [])
                  .filter((b: any) => b.status === 'AVAILABLE')
                  .map((b: any) => ({
                    value: b.bedId,
                    label: `${w.wardName} — ${b.bedNumber} (${b.bedType})`,
                  }))
              ),
            ]}
            required
          />
          <Input
            label="Transfer Reason"
            value={transferReason}
            onChange={(e) => setTransferReason(e.target.value)}
            placeholder="e.g. Step-down to General Ward, ICU escalation..."
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setTransferTarget(null)}>
              Cancel
            </Button>
            <Button type="submit" disabled={transferring || !transferBedId}>
              {transferring ? 'Transferring...' : 'Confirm Transfer'}
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
