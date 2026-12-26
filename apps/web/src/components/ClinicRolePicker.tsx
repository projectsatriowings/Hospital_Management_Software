'use client';

import React from 'react';

interface RoleOption {
  id: string;
  name: string;
  description?: string;
}

/** The two usual people of a small clinic. The API creates the same pair (see api utils/clinicRoles.ts). */
const SETS = [
  { label: 'Doctor who is also the admin', roles: ['Doctor', 'Hospital Admin'] },
  { label: 'Front desk who does every other job', roles: ['Receptionist', 'Nurse', 'Pharmacist', 'Billing Clerk'] },
];

/** Role tick boxes for clinics, where one person does several jobs. Hospitals keep one role per person. */
export default function ClinicRolePicker({
  roles,
  selectedIds,
  disabled,
  onChange,
}: {
  roles: RoleOption[];
  selectedIds: string[];
  disabled?: boolean;
  onChange: (roleIds: string[]) => void;
}) {
  const toggle = (id: string) =>
    onChange(selectedIds.includes(id) ? selectedIds.filter((r) => r !== id) : [...selectedIds, id]);

  return (
    <div className="space-y-2">
      <p className="text-[11px] text-text-muted">
        Tick every job this person does. They can use everything their ticked roles allow.
      </p>
      <div className="flex flex-wrap gap-2">
        {SETS.map((set) => (
          <button
            key={set.label}
            type="button"
            disabled={disabled}
            onClick={() => onChange(roles.filter((r) => set.roles.includes(r.name)).map((r) => r.id))}
            className="rounded-lg border border-border px-2.5 py-1.5 text-[11px] font-medium text-text hover:bg-surface-subtle disabled:opacity-60"
          >
            {set.label}
          </button>
        ))}
      </div>
      <div className="max-h-56 overflow-y-auto border border-border rounded-lg p-2 space-y-1">
        {roles.map((role) => (
          <label key={role.id} className="flex items-start gap-2 rounded px-1 py-1 text-xs text-text cursor-pointer">
            <input
              type="checkbox"
              checked={selectedIds.includes(role.id)}
              disabled={disabled}
              onChange={() => toggle(role.id)}
              className="mt-0.5"
            />
            <span className="min-w-0">
              {role.name}
              {role.description && <span className="block text-[11px] text-text-muted">{role.description}</span>}
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}
