'use client';

import React from 'react';
import { DOCTOR_AREAS, DOCTOR_TYPES } from '@/lib/doctorAccess';

/** Doctor type dropdown plus the work areas that type opens. The admin can change the ticks. */
export default function DoctorAccessFields({
  idPrefix,
  doctorType,
  accessAreas,
  enabledModules,
  onChange,
}: {
  idPrefix: string;
  doctorType: string;
  accessAreas: string[];
  enabledModules: string[] | null;
  onChange: (next: { doctorType: string; accessAreas: string[] }) => void;
}) {
  const selectedType = DOCTOR_TYPES.find((t) => t.id === doctorType);

  return (
    <div className="space-y-3">
      <div>
        <label htmlFor={`${idPrefix}-doctor-type`} className="block text-xs font-medium text-text mb-1">
          Doctor Type <span className="text-critical">*</span>
        </label>
        <select
          id={`${idPrefix}-doctor-type`}
          required
          value={doctorType}
          onChange={(e) => {
            const type = DOCTOR_TYPES.find((t) => t.id === e.target.value);
            onChange({ doctorType: type?.id || '', accessAreas: type ? [...type.areas] : [] });
          }}
          className="w-full px-3 py-1.5 border border-border rounded-lg text-xs bg-surface text-text"
        >
          <option value="" disabled>
            Select doctor type...
          </option>
          {DOCTOR_TYPES.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label} ({t.examples})
            </option>
          ))}
        </select>
      </div>

      {selectedType && (
        <fieldset>
          <legend className="text-xs font-medium text-text mb-1">What this doctor can open</legend>
          <p className="text-[11px] text-text-muted mb-2">
            Patients, appointments, queue, consultation and ordering tests are always included.
          </p>
          <div className="space-y-1.5">
            {DOCTOR_AREAS.map((area) => {
              const moduleOff = enabledModules !== null && !enabledModules.includes(area.moduleId);
              return (
                <label
                  key={area.id}
                  className={`flex items-start gap-2 text-xs text-text ${moduleOff ? 'opacity-60' : 'cursor-pointer'}`}
                >
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={accessAreas.includes(area.id)}
                    disabled={moduleOff}
                    onChange={(e) =>
                      onChange({
                        doctorType,
                        accessAreas: e.target.checked
                          ? [...accessAreas, area.id]
                          : accessAreas.filter((id) => id !== area.id),
                      })
                    }
                  />
                  <span>
                    {area.label}
                    <span className="block text-[11px] text-text-muted">
                      {moduleOff ? 'Not enabled for your hospital' : area.hint}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>
      )}
    </div>
  );
}
