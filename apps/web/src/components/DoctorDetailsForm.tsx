'use client';

import React, { useEffect, useState } from 'react';
import { Button } from '@enterprise-hms/ui';
import { departmentsApi, userApi } from '@/lib/api';
import DoctorAccessFields from '@/components/DoctorAccessFields';

export interface DoctorDetails {
  branchId?: string | null;
  departmentId?: string | null;
  specialization?: string | null;
  licenseNumber?: string | null;
  consultationFee?: number | null;
  doctorType?: string | null;
  accessAreas?: string[];
}

/** Lets the admin change an existing doctor's type, access, department and registration number. */
export default function DoctorDetailsForm({
  userId,
  doctor,
  enabledModules,
  onSaved,
}: {
  userId: string;
  doctor: DoctorDetails;
  enabledModules: string[] | null;
  onSaved: (updatedUser: any) => void;
}) {
  const [form, setForm] = useState({
    departmentId: doctor.departmentId || '',
    specialization: doctor.specialization || '',
    licenseNumber: doctor.licenseNumber || '',
    consultationFee: doctor.consultationFee != null ? String(doctor.consultationFee) : '',
    doctorType: doctor.doctorType || '',
    accessAreas: doctor.accessAreas || [],
  });
  const [departments, setDepartments] = useState<Array<{ id: string; name: string }>>([]);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    departmentsApi
      .getDepartments(doctor.branchId ? { branchId: doctor.branchId } : undefined)
      .then((res: any) => {
        if (!cancelled) setDepartments(Array.isArray(res?.data) ? res.data : []);
      })
      .catch(() => {
        if (!cancelled) setMessage({ ok: false, text: 'Could not load departments. Close and open this again.' });
      });
    return () => {
      cancelled = true;
    };
  }, [doctor.branchId]);

  const update = (patch: Partial<typeof form>) => {
    setMessage(null);
    setForm((prev) => ({ ...prev, ...patch }));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setMessage(null);
    const feeTrimmed = form.consultationFee.trim();
    const feeVal = feeTrimmed === '' ? null : Number(feeTrimmed);
    if (feeVal !== null && (!Number.isFinite(feeVal) || feeVal < 0)) {
      setMessage({ ok: false, text: 'Consultation fee must be a valid non-negative amount.' });
      setSaving(false);
      return;
    }
    try {
      const res: any = await userApi.updateUser(userId, {
        ...(form.departmentId ? { departmentId: form.departmentId } : {}),
        specialization: form.specialization.trim(),
        licenseNumber: form.licenseNumber.trim(),
        consultationFee: feeVal,
        doctorType: form.doctorType,
        accessAreas: form.accessAreas,
      });
      onSaved(res?.data);
      setMessage({ ok: true, text: 'Saved. The doctor sees the new menu the next time they open or refresh the app.' });
    } catch (err: any) {
      setMessage({ ok: false, text: err?.message || 'Could not save the doctor details.' });
    } finally {
      setSaving(false);
    }
  };

  const inputClass = 'w-full px-3 py-1.5 border border-border rounded-lg text-xs bg-surface text-text';

  return (
    <form onSubmit={handleSave} className="rounded-lg border border-border p-3 space-y-3">
      <h3 className="text-xs font-semibold text-text">Doctor details</h3>
      {!doctor.doctorType && (
        <p className="rounded-lg border border-warning-border bg-warning-bg px-3 py-2 text-xs text-warning-text">
          No doctor type chosen yet, so this doctor sees every doctor page. Choose a type to show only what they need.
        </p>
      )}
      <DoctorAccessFields
        idPrefix="edit"
        doctorType={form.doctorType}
        accessAreas={form.accessAreas}
        enabledModules={enabledModules}
        onChange={update}
      />
      <div>
        <label htmlFor="edit-doctor-department" className="block text-xs font-medium text-text mb-1">
          Department
        </label>
        <select
          id="edit-doctor-department"
          value={form.departmentId}
          onChange={(e) => update({ departmentId: e.target.value })}
          className={inputClass}
        >
          <option value="" disabled>
            Select department...
          </option>
          {departments.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label htmlFor="edit-doctor-specialization" className="block text-xs font-medium text-text mb-1">
            Specialization
          </label>
          <input
            id="edit-doctor-specialization"
            value={form.specialization}
            maxLength={120}
            placeholder="e.g. Orthodontics"
            onChange={(e) => update({ specialization: e.target.value })}
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor="edit-doctor-license" className="block text-xs font-medium text-text mb-1">
            Registration No.
          </label>
          <input
            id="edit-doctor-license"
            value={form.licenseNumber}
            maxLength={60}
            placeholder="Medical council reg. no."
            onChange={(e) => update({ licenseNumber: e.target.value })}
            className={inputClass}
          />
        </div>
        <div className="col-span-2">
          <label htmlFor="edit-doctor-fee" className="block text-xs font-medium text-text mb-1">
            Consultation Fee (₹)
          </label>
          <input
            id="edit-doctor-fee"
            type="number"
            min="0"
            step="0.01"
            value={form.consultationFee}
            placeholder="Hospital default (leave blank to use Hospital Settings)"
            onChange={(e) => update({ consultationFee: e.target.value })}
            className={inputClass}
          />
        </div>
      </div>
      {message && (
        <div
          role={message.ok ? 'status' : 'alert'}
          className={`rounded-lg border px-3 py-2 text-xs ${
            message.ok
              ? 'border-stable-border bg-stable-bg text-stable-text'
              : 'border-critical-border bg-critical-bg text-critical-text'
          }`}
        >
          {message.text}
        </div>
      )}
      <div className="flex justify-end">
        <Button type="submit" variant="primary" size="sm" disabled={saving || !form.doctorType}>
          {saving ? 'Saving...' : 'Save doctor details'}
        </Button>
      </div>
    </form>
  );
}
