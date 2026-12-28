'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Search, UserCheck, Plus, Check, Loader2, X } from 'lucide-react';
import { Button, DateInput, Dialog, Input, Select } from '@enterprise-hms/ui';
import { patientsApi } from '@/lib/api';
import { maskPhoneIN } from '@/lib/dateFormat';
import { usePinCodeLocalities } from '@/components/PinCodeLookup';
import {
  validatePersonName,
  validateIndianMobile,
  validateDob,
  validatePinCode,
  validateFreeText,
  restrictDigits,
  restrictPersonName,
} from '@/lib/validation';

export interface SelectedPatient {
  id: string;
  mrn: string;
  firstName: string;
  lastName: string;
  gender: string;
  dateOfBirth?: string;
  mobile?: string;
  abhaNumber?: string;
}

interface PatientPickerProps {
  label?: string;
  value?: string; // patientId
  selectedPatient?: SelectedPatient | null;
  onSelect: (patient: SelectedPatient | null) => void;
  required?: boolean;
  disabled?: boolean;
  placeholder?: string;
}

export function PatientPicker({
  label = 'Select Patient',
  value,
  selectedPatient,
  onSelect,
  required = false,
  disabled = false,
  placeholder = 'Search by Name, Mobile, MRN, or ABHA...',
}: PatientPickerProps) {
  const [query, setQuery] = useState('');
  const [isOpen, setIsOpen] = useState(false);
  const [results, setResults] = useState<SelectedPatient[]>([]);
  const [loading, setLoading] = useState(false);
  const [current, setCurrent] = useState<SelectedPatient | null>(selectedPatient || null);

  // Quick Register Modal state
  const [isRegisterOpen, setIsRegisterOpen] = useState(false);
  const [registering, setRegistering] = useState(false);
  const [regForm, setRegForm] = useState({
    firstName: '',
    lastName: '',
    gender: 'FEMALE',
    dateOfBirth: '',
    mobile: '',
    address: '',
    city: '',
    state: '',
    postalCode: '',
    emergencyContactName: '',
    emergencyContactPhone: '',
    emergencyRelationship: 'SPOUSE',
    hasKnownAllergies: 'no' as 'yes' | 'no',
    allergyDetails: '',
  });
  const [regError, setRegError] = useState<string | null>(null);
  const lastGeoEditRef = useRef<'pin' | 'city' | null>(null);
  const { localities: pinLocalities, status: pinLookupStatus } = usePinCodeLocalities(regForm.postalCode);

  useEffect(() => {
    if (lastGeoEditRef.current !== 'pin' || pinLocalities.length === 0) return;
    const first = pinLocalities[0];
    const fetchedCity = (first.block && first.block !== 'NA' ? first.block : '') || first.name || first.district;
    if (fetchedCity || first.state) {
      setRegForm((prev) => ({
        ...prev,
        ...(fetchedCity ? { city: fetchedCity } : {}),
        ...(first.state ? { state: first.state } : {}),
      }));
    }
  }, [pinLocalities]);

  const wrapperRef = useRef<HTMLDivElement>(null);
  const requestSeqRef = useRef(0);
  const [settledQuery, setSettledQuery] = useState('');
  const [searchError, setSearchError] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);

  // Sync if selectedPatient prop or value changes
  useEffect(() => {
    let active = true;
    if (selectedPatient) {
      setCurrent(selectedPatient);
    } else if (value && (!current || current.id !== value)) {
      // Fetch details by ID
      patientsApi.get(value).then((res) => {
        if (active && res?.data) {
          setCurrent(res.data);
          onSelect(res.data);
        }
      }).catch(() => {});
    } else if (!value && !selectedPatient) {
      setCurrent(null);
    }
    return () => {
      active = false;
    };
  }, [value, selectedPatient]);

  // Fetch patients on open or query change (ignore out-of-date responses)
  useEffect(() => {
    if (!isOpen) return;

    const trimmed = query.trim();
    const seq = ++requestSeqRef.current;
    setResults([]);
    setSearchError(null);
    setLoading(true);

    const timer = setTimeout(async () => {
      try {
        const res = await patientsApi.list({
          q: trimmed || undefined,
          status: 'ACTIVE',
          limit: 15,
        });
        if (seq !== requestSeqRef.current) return;
        setResults(res.data || []);
        setSettledQuery(trimmed);
      } catch (err: any) {
        if (seq !== requestSeqRef.current) return;
        setResults([]);
        setSearchError(err?.message || 'Unable to search patients. Please try again.');
        setSettledQuery(trimmed);
      } finally {
        if (seq === requestSeqRef.current) setLoading(false);
      }
    }, trimmed ? 250 : 0);

    return () => clearTimeout(timer);
  }, [query, isOpen, retryTick]);

  // Close dropdown on outside click
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const handleSelect = (patient: SelectedPatient) => {
    setCurrent(patient);
    onSelect(patient);
    setIsOpen(false);
    setQuery('');
  };

  const handleClear = () => {
    setCurrent(null);
    onSelect(null);
    setQuery('');
  };

  const handleQuickRegister = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setRegError(null);
    const err =
      validatePersonName(regForm.firstName, 'First name') ||
      validatePersonName(regForm.lastName, 'Last name') ||
      validateDob(regForm.dateOfBirth, true) ||
      validateIndianMobile(regForm.mobile, 'Mobile') ||
      (regForm.address.trim()
        ? validateFreeText(regForm.address, { min: 10, max: 300, required: false, label: 'Address' })
        : null) ||
      (regForm.city.trim()
        ? validateFreeText(regForm.city, { min: 2, max: 80, required: false, label: 'City' })
        : null) ||
      (regForm.postalCode.trim() ? validatePinCode(regForm.postalCode, false) : null) ||
      (regForm.emergencyContactName.trim()
        ? validatePersonName(regForm.emergencyContactName, 'Emergency contact name')
        : null) ||
      (regForm.emergencyContactPhone.trim()
        ? validateIndianMobile(regForm.emergencyContactPhone, 'Emergency contact mobile')
        : null) ||
      (regForm.hasKnownAllergies === 'yes'
        ? validateFreeText(regForm.allergyDetails, { min: 2, max: 300, required: true, label: 'Allergy details' })
        : null);

    if (err) {
      setRegError(err);
      return;
    }

    try {
      setRegistering(true);
      const res = await patientsApi.create({
        firstName: regForm.firstName.trim(),
        lastName: regForm.lastName.trim(),
        gender: regForm.gender,
        dateOfBirth: regForm.dateOfBirth,
        mobile: regForm.mobile.trim(),
        ...(regForm.address.trim() ? { address: regForm.address.trim() } : {}),
        ...(regForm.city.trim() ? { city: regForm.city.trim() } : {}),
        ...(regForm.state.trim() ? { state: regForm.state.trim() } : {}),
        ...(regForm.postalCode.trim() ? { postalCode: regForm.postalCode.trim() } : {}),
        ...(regForm.emergencyContactName.trim() && regForm.emergencyContactPhone.trim()
          ? {
              emergencyContact: {
                name: regForm.emergencyContactName.trim(),
                phone: regForm.emergencyContactPhone.trim(),
                relationship: regForm.emergencyRelationship || 'FAMILY',
              },
            }
          : {}),
        ...(regForm.hasKnownAllergies === 'yes'
          ? { hasKnownAllergies: true, allergyDetails: regForm.allergyDetails.trim() }
          : regForm.hasKnownAllergies === 'no'
            ? { hasKnownAllergies: false }
            : {}),
        registrationSource: 'QUICK_PICKER',
      });

      if (res?.data) {
        handleSelect(res.data);
        setIsRegisterOpen(false);
        setRegForm({
          firstName: '',
          lastName: '',
          gender: 'FEMALE',
          dateOfBirth: '',
          mobile: '',
          address: '',
          city: '',
          state: '',
          postalCode: '',
          emergencyContactName: '',
          emergencyContactPhone: '',
          emergencyRelationship: 'SPOUSE',
          hasKnownAllergies: 'no',
          allergyDetails: '',
        });
      }
    } catch (err: any) {
      setRegError(err.message || 'Registration failed');
    } finally {
      setRegistering(false);
    }
  };

  const getAge = (dob?: string) => {
    if (!dob) return null;
    const diff = Date.now() - new Date(dob).getTime();
    return Math.floor(diff / (365.25 * 24 * 3600 * 1000));
  };

  return (
    <div className="space-y-1.5" ref={wrapperRef}>
      {label && (
        <label className="block text-xs font-semibold text-text">
          {label} {required && <span className="text-critical">*</span>}
        </label>
      )}

      {current ? (
        <div className="flex items-center justify-between p-2.5 rounded-lg border border-border bg-surface-subtle">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-full bg-brand/10 text-brand flex items-center justify-center shrink-0">
              <UserCheck className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="text-xs font-bold text-text truncate">
                {current.firstName} {current.lastName}
                <span className="ml-1.5 text-[11px] font-mono text-brand font-medium">
                  {current.mrn}
                </span>
              </div>
              <div className="text-[11px] text-text-muted flex items-center gap-2 truncate">
                <span>{current.gender}</span>
                {getAge(current.dateOfBirth) !== null && (
                  <>
                    <span>•</span>
                    <span>{getAge(current.dateOfBirth)} yrs</span>
                  </>
                )}
                {current.mobile && (
                  <>
                    <span>•</span>
                    <span>{maskPhoneIN(current.mobile)}</span>
                  </>
                )}
              </div>
            </div>
          </div>
          {!disabled && (
            <button
              type="button"
              onClick={handleClear}
              aria-label="Remove selected patient"
              className="p-1 rounded-md text-text-muted hover:text-text hover:bg-surface-raised transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      ) : (
        <div className="relative">
          <div className="relative">
            <Search className="w-4 h-4 text-text-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              disabled={disabled}
              onChange={(e) => {
                setQuery(e.target.value);
                setIsOpen(true);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (!loading && settledQuery === query.trim() && results.length === 1) {
                    handleSelect(results[0]);
                  }
                }
              }}
              onFocus={() => setIsOpen(true)}
              placeholder={placeholder}
              className="w-full pl-9 pr-3 py-2 text-xs rounded-lg border border-border bg-surface text-text focus:outline-hidden focus:ring-2 focus:ring-brand focus:border-brand disabled:opacity-50"
            />
            {loading && (
              <Loader2 className="w-4 h-4 text-brand animate-spin absolute right-3 top-1/2 -translate-y-1/2" />
            )}
          </div>

          {isOpen && (
            <div className="absolute left-0 right-0 mt-1 z-50 rounded-lg border border-border bg-surface-raised shadow-xl max-h-64 overflow-y-auto divide-y divide-border">
              {results.length > 0 ? (
                results.map((patient) => {
                  const age = getAge(patient.dateOfBirth);
                  return (
                    <button
                      key={patient.id}
                      type="button"
                      onClick={() => handleSelect(patient)}
                      className="w-full px-3 py-2 text-left hover:bg-surface-subtle transition-colors flex items-center justify-between group"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-text group-hover:text-brand flex items-center gap-1.5">
                          <span>{patient.firstName} {patient.lastName}</span>
                          <span className="font-mono text-[10px] text-text-muted px-1.5 py-0.2 rounded bg-surface border border-border">
                            {patient.mrn}
                          </span>
                        </div>
                        <div className="text-[11px] text-text-muted flex items-center gap-2 mt-0.5">
                          <span>{patient.gender}</span>
                          {age !== null && (
                            <>
                              <span>•</span>
                              <span>{age} yrs</span>
                            </>
                          )}
                          {patient.mobile && (
                            <>
                              <span>•</span>
                              <span>{maskPhoneIN(patient.mobile)}</span>
                            </>
                          )}
                        </div>
                      </div>
                      <Check className="w-4 h-4 text-brand opacity-0 group-hover:opacity-100 transition-opacity" />
                    </button>
                  );
                })
              ) : !loading && searchError ? (
                <div className="p-4 text-center space-y-2">
                  <p className="text-xs text-critical-text">{searchError}</p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setRetryTick((t) => t + 1)}
                  >
                    Retry Search
                  </Button>
                </div>
              ) : !loading ? (
                <div className="p-4 text-center space-y-2">
                  <p className="text-xs text-text-muted">
                    {query.trim() ? `No patients found matching "${query}"` : 'No patients registered yet'}
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setIsRegisterOpen(true);
                      setIsOpen(false);
                      // Prepopulate name or phone if obvious
                      if (/^\+?\d+$/.test(query.trim())) {
                        setRegForm((prev) => ({ ...prev, mobile: query.trim() }));
                      } else {
                        const parts = query.trim().split(' ').filter(Boolean);
                        setRegForm((prev) => ({
                          ...prev,
                          firstName: parts[0] || '',
                          lastName: parts.slice(1).join(' ') || parts[0] || '',
                        }));
                      }
                    }}
                  >
                    <Plus className="w-3.5 h-3.5 mr-1" />
                    Register New Patient
                  </Button>
                </div>
              ) : null}
            </div>
          )}
        </div>
      )}

      {/* Quick Register Dialog */}
      <Dialog
        isOpen={isRegisterOpen}
        onClose={() => setIsRegisterOpen(false)}
        title="Quick Patient Registration"
        description="Register a new patient and automatically select them for this action."
        zIndex={60}
      >
        <div
          className="space-y-3 max-h-[75vh] overflow-y-auto"
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              handleQuickRegister();
            }
          }}
        >
          {regError && (
            <div className="p-2.5 rounded-lg border border-critical-border bg-critical-bg text-critical-text text-xs">
              {regError}
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <Input
              label="First Name *"
              value={regForm.firstName}
              onChange={(e) => setRegForm({ ...regForm, firstName: restrictPersonName(e.target.value) })}
            />
            <Input
              label="Last Name *"
              value={regForm.lastName}
              onChange={(e) => setRegForm({ ...regForm, lastName: restrictPersonName(e.target.value) })}
            />
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <Select
              label="Gender *"
              value={regForm.gender}
              onChange={(e) => setRegForm({ ...regForm, gender: e.target.value })}
              options={[
                { value: 'FEMALE', label: 'Female' },
                { value: 'MALE', label: 'Male' },
                { value: 'OTHER', label: 'Other' },
              ]}
            />
            <DateInput
              label="Date of Birth"
              required
              max={new Date().toISOString().slice(0, 10)}
              value={regForm.dateOfBirth}
              onChange={(e) => setRegForm({ ...regForm, dateOfBirth: e.target.value })}
            />
            <Input
              label="Mobile (10 digits) *"
              inputMode="numeric"
              maxLength={10}
              placeholder="9876543210"
              value={regForm.mobile}
              onChange={(e) => setRegForm({ ...regForm, mobile: restrictDigits(e.target.value, 10) })}
            />
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <div className="col-span-2">
              <Input
                label="Street Address (Optional)"
                value={regForm.address}
                onChange={(e) => setRegForm({ ...regForm, address: e.target.value })}
              />
            </div>
            <Input
              label="City (Optional)"
              value={regForm.city}
              onChange={(e) => {
                lastGeoEditRef.current = 'city';
                setRegForm({ ...regForm, city: e.target.value });
              }}
            />
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <Input
              label="PIN Code (Optional)"
              inputMode="numeric"
              maxLength={6}
              value={regForm.postalCode}
              onChange={(e) => {
                lastGeoEditRef.current = 'pin';
                setRegForm({ ...regForm, postalCode: restrictDigits(e.target.value, 6) });
              }}
            />
            <Input
              label="Emergency Contact (Optional)"
              value={regForm.emergencyContactName}
              onChange={(e) => setRegForm({ ...regForm, emergencyContactName: restrictPersonName(e.target.value) })}
            />
            <Input
              label="Emergency Mobile (Optional)"
              inputMode="numeric"
              maxLength={10}
              value={regForm.emergencyContactPhone}
              onChange={(e) => setRegForm({ ...regForm, emergencyContactPhone: restrictDigits(e.target.value, 10) })}
            />
          </div>
          {pinLocalities.length > 1 && (
            <Select
              label={`Area / City for PIN ${regForm.postalCode}`}
              value=""
              onChange={(e) => {
                const chosen = pinLocalities[Number(e.target.value)];
                if (chosen) {
                  lastGeoEditRef.current = 'city';
                  const chosenCity =
                    (chosen.block && chosen.block !== 'NA' ? chosen.block : '') || chosen.name || chosen.district;
                  setRegForm((prev) => ({
                    ...prev,
                    city: chosenCity || prev.city,
                    state: chosen.state || prev.state,
                  }));
                }
              }}
              options={[
                { value: '', label: `-- Choose from ${pinLocalities.length} areas (or edit City above) --` },
                ...pinLocalities.map((loc, idx) => ({
                  value: String(idx),
                  label: `${loc.name}${loc.block && loc.block !== loc.name ? `, ${loc.block}` : ''} (${loc.district}, ${loc.state})`,
                })),
              ]}
            />
          )}
          {pinLookupStatus && (
            <p className="text-[11px] text-text-muted">{pinLookupStatus}</p>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setIsRegisterOpen(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="primary"
              disabled={registering}
              onClick={() => handleQuickRegister()}
            >
              {registering ? 'Registering...' : 'Register & Select'}
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
