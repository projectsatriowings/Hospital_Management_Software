'use client';

import React, { useState, useEffect, useMemo } from 'react';
import Link from 'next/link';
import {
  Building2,
  GitBranch,
  Boxes,
  UserPlus,
  KeyRound,
  CheckCircle2,
  ArrowLeft,
  ArrowRight,
  Plus,
  Trash2,
  AlertCircle,
  Eye,
  EyeOff,
} from 'lucide-react';
import { Button, Input, Select, Badge } from '@enterprise-hms/ui';
import { platformAdminApi } from '@/lib/api';
import {
  validateOrgName,
  validatePersonName,
  validateIndianMobile,
  validateEmail,
  validatePinCode,
  validateFreeText,
  restrictDigits,
  restrictPersonName,
} from '@/lib/validation';

interface ModuleDef {
  id: string;
  name: string;
  kind: string;
  description: string;
  /** Module ids this module needs (from the module catalog). */
  requires?: string[];
}

interface PresetDef {
  id: string;
  name: string;
  description: string;
  modules: string[];
}

const STEPS = [
  { id: 1, title: 'Organization', icon: Building2 },
  { id: 2, title: 'Hospital & Branches', icon: GitBranch },
  { id: 3, title: 'Modules', icon: Boxes },
  { id: 4, title: 'Hospital Admin', icon: UserPlus },
  { id: 5, title: 'License & Activation', icon: KeyRound },
  { id: 6, title: 'Review & Create', icon: CheckCircle2 },
];

export default function OnboardingWizardPage() {
  const [step, setStep] = useState(1);
  const [catalog, setCatalog] = useState<ModuleDef[]>([]);
  const moduleName = (id: string) => catalog.find((m) => m.id === id)?.name || id;
  const [presets, setPresets] = useState<PresetDef[]>([]);
  const [loadingCatalog, setLoadingCatalog] = useState(true);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<any>(null);

  // Step 1: Organization
  const [organizationName, setOrganizationName] = useState('');
  const [organizationType, setOrganizationType] = useState<'HOSPITAL' | 'CLINIC' | 'DIAGNOSTIC_CENTRE'>('HOSPITAL');
  const [customerCode, setCustomerCode] = useState('');
  const [customerCodeEdited, setCustomerCodeEdited] = useState(false);
  const [existingCodes, setExistingCodes] = useState<Set<string>>(() => new Set());
  const [contactPerson, setContactPerson] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [address, setAddress] = useState('');
  const [country, setCountry] = useState('INDIA');
  const [state, setState] = useState('TAMIL NADU');
  const [city, setCity] = useState('');
  const [postalCode, setPostalCode] = useState('');
  const [pinLookupStatus, setPinLookupStatus] = useState<string | null>(null);
  const [pinAreas, setPinAreas] = useState<string[]>([]);
  const timezone = 'Asia/Kolkata';
  const currency = 'INR';

  // Step 2: Hospital & Branches & Departments
  const [hospitalName, setHospitalName] = useState('');
  const [branches, setBranches] = useState<Array<{ name: string; code: string; city: string; address: string }>>([
    { name: 'MAIN BRANCH', code: 'MAIN-01', city: '', address: '' },
  ]);
  const [departments, setDepartments] = useState<Array<{ name: string; code: string; type: 'CLINICAL' | 'DIAGNOSTIC' | 'EMERGENCY' | 'ADMINISTRATIVE' }>>([
    { name: 'GENERAL MEDICINE', code: 'GEN', type: 'CLINICAL' },
    { name: 'EMERGENCY DEPARTMENT', code: 'ER', type: 'EMERGENCY' },
  ]);

  // Step 3: Modules
  const [selectedPresetId, setSelectedPresetId] = useState('hospital-standard');
  const [selectedModules, setSelectedModules] = useState<string[]>(['foundation', 'patients', 'scheduling', 'opd', 'billing']);

  // Step 4: Admin Account
  const [adminFirstName, setAdminFirstName] = useState('');
  const [adminLastName, setAdminLastName] = useState('');
  const [adminEmail, setAdminEmail] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [adminConfirmPassword, setAdminConfirmPassword] = useState('');
  const [showAdminPassword, setShowAdminPassword] = useState(false);
  const [showAdminConfirmPassword, setShowAdminConfirmPassword] = useState(false);

  // Step 5: License
  const defaultExpiry = useMemo(() => {
    const d = new Date();
    d.setFullYear(d.getFullYear() + 1);
    return d.toISOString().slice(0, 10);
  }, []);
  const [licenseStartDate, setLicenseStartDate] = useState(new Date().toISOString().slice(0, 10));
  const [licenseExpiryDate, setLicenseExpiryDate] = useState(defaultExpiry);
  const [gracePeriodDays, setGracePeriodDays] = useState('14');
  const [maxUsers, setMaxUsers] = useState('100');
  const [maxUsersEdited, setMaxUsersEdited] = useState(false);
  const [maxBeds, setMaxBeds] = useState('200');
  const [maxBedsEdited, setMaxBedsEdited] = useState(false);
  const [maxHospitals, setMaxHospitals] = useState('1');
  const [maxBranches, setMaxBranches] = useState('1');
  const [maxBranchesEdited, setMaxBranchesEdited] = useState(false);
  const [activateImmediately, setActivateImmediately] = useState(true);

  useEffect(() => {
    platformAdminApi
      .getModules()
      .then((res: any) => {
        const mods: ModuleDef[] = res?.data?.modules || [];
        const prs: PresetDef[] = res?.data?.presets || [];
        setCatalog(mods);
        setPresets(prs);
        const std = prs.find((p) => p.id === 'hospital-standard');
        if (std) {
          setSelectedModules(['foundation', ...std.modules]);
        }
      })
      .catch((err: any) => setError(err.message || 'Failed to load module catalog'))
      .finally(() => setLoadingCatalog(false));

    platformAdminApi
      .getCustomers({ limit: 100 })
      .then((res: any) => {
        const codes = new Set<string>(
          (res?.data || [])
            .map((c: any) => String(c.tenantCode || '').trim().toUpperCase())
            .filter(Boolean)
        );
        setExistingCodes(codes);
      })
      .catch(() => {});
  }, []);

  const generateCustomerCode = (orgName: string, takenCodes: Set<string>): string => {
    const words = orgName
      .toUpperCase()
      .replace(/[^A-Z0-9\s]/g, ' ')
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (words.length === 0) return '';
    let prefix = words[0];
    if (prefix.length < 3 && words.length > 1) {
      prefix = (words[0] + words[1]).slice(0, 20);
    }
    prefix = prefix.slice(0, 20);
    if (prefix.length < 3) prefix = prefix.padEnd(3, 'X');

    for (let i = 1; i <= 99; i++) {
      const candidate = `${prefix}-${String(i).padStart(2, '0')}`;
      if (!takenCodes.has(candidate)) {
        return candidate;
      }
    }
    return `${prefix}-${Date.now().toString().slice(-4)}`;
  };

  // Auto-fetch City, State, Country, and area suggestions from 6-digit Indian PIN code
  useEffect(() => {
    const pin = postalCode.trim();
    if (!/^[1-9][0-9]{5}$/.test(pin)) {
      setPinAreas([]);
      setPinLookupStatus(null);
      return;
    }

    const controller = new AbortController();
    setPinLookupStatus('Looking up PIN code...');
    fetch(`https://api.postalpincode.in/pincode/${pin}`, { signal: controller.signal })
      .then((r) => r.json())
      .then((json) => {
        const entry = Array.isArray(json) ? json[0] : null;
        if (entry?.Status === 'Success' && Array.isArray(entry.PostOffice) && entry.PostOffice.length > 0) {
          const po = entry.PostOffice[0];
          const fetchedCity = String(po.District || po.Block || po.Name || '').trim().toUpperCase();
          const fetchedState = String(po.State || '').trim().toUpperCase();
          const fetchedCountry = String(po.Country || 'INDIA').trim().toUpperCase();
          const areas = Array.from(
            new Set<string>(
              entry.PostOffice.map((p: any) => String(p.Name || '').trim().toUpperCase()).filter(Boolean)
            )
          ).slice(0, 6);

          if (fetchedCity) setCity(fetchedCity);
          if (fetchedState) setState(fetchedState);
          if (fetchedCountry) setCountry(fetchedCountry);
          setPinAreas(areas);
          setAddress((prev) => {
            if (prev.trim().length > 0) return prev;
            const areaPart = [po.Name, po.Block && po.Block !== po.District ? po.Block : '']
              .filter(Boolean)
              .join(', ')
              .toUpperCase();
            return areaPart;
          });
          setPinLookupStatus(`Auto-filled from PIN ${pin}: ${fetchedCity}, ${fetchedState}`);
        } else {
          setPinAreas([]);
          setPinLookupStatus('PIN code not found — please verify or enter City/State manually.');
        }
      })
      .catch((err) => {
        if (err?.name !== 'AbortError') {
          setPinLookupStatus(null);
        }
      });

    return () => controller.abort();
  }, [postalCode]);

  // Auto-fetch PIN code and State when City is typed and PIN Code is empty
  useEffect(() => {
    const cleanCity = city.trim();
    if (postalCode.trim().length > 0 || cleanCity.length < 3) return;

    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetch(`https://api.postalpincode.in/postoffice/${encodeURIComponent(cleanCity)}`, {
        signal: controller.signal,
      })
        .then((r) => r.json())
        .then((json) => {
          const entry = Array.isArray(json) ? json[0] : null;
          if (entry?.Status === 'Success' && Array.isArray(entry.PostOffice) && entry.PostOffice.length > 0) {
            const cleanState = state.trim().toUpperCase();
            const matched =
              entry.PostOffice.find(
                (p: any) => !cleanState || String(p.State || '').trim().toUpperCase() === cleanState
              ) || entry.PostOffice[0];
            if (matched?.Pincode) {
              setPostalCode(String(matched.Pincode));
            }
            if (matched?.State) {
              setState(String(matched.State).trim().toUpperCase());
            }
            if (matched?.Country) {
              setCountry(String(matched.Country).trim().toUpperCase());
            }
          }
        })
        .catch(() => {});
    }, 600);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [city, state, postalCode]);

  // Client-side dependency preview matching backend ModuleResolver
  const resolvedModules = useMemo(() => {
    const byId = new Map(catalog.map((m) => [m.id, m]));
    const resolved = new Set<string>(['foundation']);
    const autoAdded = new Set<string>();
    const visit = (id: string, isAuto: boolean) => {
      if (resolved.has(id)) return;
      const mod = byId.get(id);
      if (!mod) return;
      for (const dep of mod.requires || []) {
        visit(dep, true);
      }
      resolved.add(id);
      if (isAuto && !selectedModules.includes(id)) {
        autoAdded.add(id);
      }
    };
    for (const id of selectedModules) {
      visit(id, false);
    }
    return {
      all: Array.from(resolved),
      autoAdded: Array.from(autoAdded),
    };
  }, [catalog, selectedModules]);

  const applyPreset = (presetId: string) => {
    setSelectedPresetId(presetId);
    const preset = presets.find((p) => p.id === presetId);
    if (preset) {
      setSelectedModules(Array.from(new Set(['foundation', ...preset.modules])));
    }
  };

  const toggleModule = (id: string) => {
    if (id === 'foundation') return;
    setSelectedPresetId('custom');
    setSelectedModules((prev) =>
      prev.includes(id) ? prev.filter((m) => m !== id) : [...prev, id]
    );
  };

  const validateStep = (s: number): string | null => {
    if (s === 1) {
      return (
        validateOrgName(organizationName, 'Organization name') ||
        (!/^[A-Za-z0-9-]{3,30}$/.test(customerCode.trim())
          ? 'Customer code must be 3-30 alphanumeric/hyphen characters'
          : null) ||
        validatePersonName(contactPerson, 'Contact person') ||
        validateEmail(contactEmail, true, 'Contact email') ||
        validateIndianMobile(contactPhone, 'Contact phone') ||
        validateFreeText(address, { min: 10, max: 300, required: true, label: 'Address' }) ||
        validateFreeText(city, { min: 2, max: 80, required: true, label: 'City' }) ||
        validateFreeText(state, { min: 2, max: 80, required: true, label: 'State' }) ||
        (postalCode ? validatePinCode(postalCode, false) : null)
      );
    }
    if (s === 2) {
      if (validateOrgName(hospitalName, 'Hospital name')) {
        return validateOrgName(hospitalName, 'Hospital name');
      }
      if (branches.length === 0) return 'At least one branch is required';
      for (const b of branches) {
        if (!b.name.trim() || !b.code.trim()) return 'Each branch needs a name and code';
      }
      return null;
    }
    if (s === 3) {
      if (resolvedModules.all.length === 0) return 'Select at least one module';
      return null;
    }
    if (s === 4) {
      return (
        validatePersonName(adminFirstName, 'Admin first name') ||
        validatePersonName(adminLastName, 'Admin last name') ||
        validateEmail(adminEmail, true, 'Admin email') ||
        (adminPassword.length < 8 ? 'Admin password must be at least 8 characters' : null) ||
        (adminPassword !== adminConfirmPassword ? 'Passwords do not match' : null)
      );
    }
    if (s === 5) {
      if (!licenseExpiryDate) return 'License expiry date is required';
      if (new Date(licenseExpiryDate).getTime() <= new Date(licenseStartDate).getTime()) {
        return 'License expiry date must be after start date';
      }
      const parsedBranches = maxBranches.trim() !== '' ? Number(maxBranches) : NaN;
      if (Number.isNaN(parsedBranches) || parsedBranches < 1 || parsedBranches > 1000) {
        return 'Max branches must be between 1 and 1,000';
      }
      if (parsedBranches < branches.length) {
        return `Max branches (${parsedBranches}) cannot be less than the ${branches.length} branch(es) configured in Step 2 (including the main branch)`;
      }
      return null;
    }
    return null;
  };

  const handleNext = () => {
    const err = validateStep(step);
    if (err) {
      setError(err);
      return;
    }
    setError(null);
    if (step === 1 && !hospitalName) {
      setHospitalName(organizationName);
    }
    if (step === 2 && !maxBranchesEdited && Number(maxBranches || 0) < branches.length) {
      setMaxBranches(String(Math.max(1, branches.length)));
    }
    setStep((prev) => Math.min(6, prev + 1));
  };

  const handleSubmit = async () => {
    for (let i = 1; i <= 5; i++) {
      const err = validateStep(i);
      if (err) {
        setError(`Step ${i}: ${err}`);
        setStep(i);
        return;
      }
    }

    try {
      setSubmitting(true);
      setError(null);
      const res = await platformAdminApi.onboardCustomer({
        organizationName: organizationName.trim(),
        organizationType,
        customerCode: customerCode.trim().toUpperCase(),
        contactPerson: contactPerson.trim(),
        contactEmail: contactEmail.trim().toLowerCase(),
        contactPhone: contactPhone.trim(),
        address: address.trim(),
        country: country.trim(),
        state: state.trim(),
        city: city.trim(),
        postalCode: postalCode.trim() || undefined,
        timezone,
        currency,
        hospitalName: hospitalName.trim(),
        branches: branches.map((b) => ({
          name: b.name.trim(),
          code: b.code.trim().toUpperCase(),
          city: b.city.trim() || city.trim(),
          address: b.address.trim() || address.trim(),
        })),
        departments,
        presetId: selectedPresetId,
        modules: resolvedModules.all,
        adminFirstName: adminFirstName.trim(),
        adminLastName: adminLastName.trim(),
        adminEmail: adminEmail.trim().toLowerCase(),
        adminPassword,
        licenseStartDate,
        licenseExpiryDate,
        gracePeriodDays: Number(gracePeriodDays) || 14,
        maxUsers: maxUsers.trim() !== '' ? Number(maxUsers) : 100,
        maxBeds: maxBeds.trim() !== '' ? Number(maxBeds) : 0,
        maxHospitals: maxHospitals.trim() !== '' ? Number(maxHospitals) : 1,
        maxBranches: maxBranches.trim() !== '' ? Number(maxBranches) : Math.max(1, branches.length),
        activateImmediately,
      });
      setResult(res.data);
    } catch (err: any) {
      const details = Array.isArray(err?.details)
        ? err.details.map((d: any) => `${d.field ? `${d.field}: ` : ''}${d.message}`).join(' · ')
        : null;
      setError(details || err.message || 'Onboarding failed');
    } finally {
      setSubmitting(false);
    }
  };

  if (result) {
    return (
      <div className="max-w-2xl mx-auto bg-surface border border-border rounded-xl p-6 space-y-5 shadow-xs">
        <div className="flex items-center gap-3">
          <CheckCircle2 className="w-8 h-8 text-stable shrink-0" />
          <div>
            <h1 className="text-xl font-bold text-text">Customer Onboarded Successfully</h1>
            <p className="text-xs text-text-muted">
              {result.organizationName} ({result.tenantCode}) is provisioned with signed Ed25519 licensing.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs bg-surface-subtle p-4 rounded-lg border border-border">
          <div><span className="text-text-muted">Customer Code:</span> <div className="font-mono font-bold">{result.tenantCode}</div></div>
          <div><span className="text-text-muted">Status:</span> <div className="font-bold">{result.status}</div></div>
          <div><span className="text-text-muted">Hospital:</span> <div className="font-semibold">{result.hospitalName}</div></div>
          <div><span className="text-text-muted">Branches:</span> <div className="font-semibold">{result.branches?.map((b: any) => b.name).join(', ')}</div></div>
          <div><span className="text-text-muted">Hospital Admin Email:</span> <div className="font-mono font-semibold">{result.adminUser?.email}</div></div>
          <div><span className="text-text-muted">License Status:</span> <div className="font-semibold">{result.license?.status} (Expires {new Date(result.license?.expiresAt).toLocaleDateString()})</div></div>
          <div className="sm:col-span-2">
            <span className="text-text-muted">Enabled Modules ({result.enabledModules?.length}):</span>
            <div className="flex flex-wrap gap-1 mt-1">
              {result.enabledModules?.map((m: string) => (
                <Badge key={m} variant="outline" size="sm">{m}</Badge>
              ))}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2">
          <Link href="/platform/hospitals">
            <Button variant="outline">View Hospitals &amp; Clinics</Button>
          </Link>
          <Button
            variant="primary"
            onClick={() => {
              setResult(null);
              setStep(1);
            }}
          >
            Onboard Another Customer
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-4xl mx-auto">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-text">Add New Hospital / Clinic</h1>
        <p className="text-sm text-text-muted mt-0.5">
          Complete 6-step onboarding wizard with module dependency resolution and signed Ed25519 license provisioning.
        </p>
      </div>

      {/* Stepper */}
      <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
        {STEPS.map((s) => {
          const Icon = s.icon;
          const active = step === s.id;
          const done = step > s.id;
          return (
            <button
              key={s.id}
              type="button"
              onClick={() => {
                if (s.id < step) setStep(s.id);
              }}
              className={`flex flex-col items-center p-2.5 rounded-lg border text-center transition-colors ${
                active
                  ? 'border-brand bg-brand/10 text-brand'
                  : done
                  ? 'border-stable-border bg-stable-bg/40 text-stable-text cursor-pointer'
                  : 'border-border bg-surface text-text-muted'
              }`}
            >
              <Icon className="w-4 h-4 mb-1" />
              <span className="text-[11px] font-semibold leading-tight">
                {s.id}. {s.title}
              </span>
            </button>
          );
        })}
      </div>

      {error && (
        <div className="p-3 rounded-lg border border-critical-border bg-critical-bg text-critical-text text-xs flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="bg-surface border border-border rounded-xl p-6 shadow-xs space-y-5">
        {/* STEP 1: ORGANIZATION */}
        {step === 1 && (
          <div className="space-y-4">
            <h2 className="text-base font-bold text-text">Step 1: Organization Details</h2>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="sm:col-span-2">
                <Input
                  label="Organization Name *"
                  value={organizationName}
                  onChange={(e) => {
                    const nextName = restrictPersonName(e.target.value).toUpperCase();
                    setOrganizationName(nextName);
                    if (!customerCodeEdited) {
                      setCustomerCode(generateCustomerCode(nextName, existingCodes));
                    }
                  }}
                  placeholder="e.g. MEENAKSHI HEALTHCARE GROUP"
                />
              </div>
              <Select
                label="Organization Type *"
                value={organizationType}
                onChange={(e) => {
                  const nextType = e.target.value as 'HOSPITAL' | 'CLINIC' | 'DIAGNOSTIC_CENTRE';
                  setOrganizationType(nextType);
                  if (!maxBedsEdited) {
                    setMaxBeds(nextType === 'HOSPITAL' ? '200' : nextType === 'CLINIC' ? '1' : '0');
                  }
                  if (!maxUsersEdited) {
                    setMaxUsers(nextType === 'HOSPITAL' ? '100' : '25');
                  }
                }}
                options={[
                  { value: 'HOSPITAL', label: 'Hospital' },
                  { value: 'CLINIC', label: 'Clinic' },
                  { value: 'DIAGNOSTIC_CENTRE', label: 'Diagnostic Centre' },
                ]}
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <Input
                label="Unique Customer Code (Auto-generated)"
                value={customerCode}
                onChange={(e) => {
                  const nextCode = e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 30);
                  setCustomerCode(nextCode);
                  setCustomerCodeEdited(nextCode.length > 0);
                }}
                placeholder="Auto-fills from organization name"
              />
              <Input
                label="Contact Person *"
                value={contactPerson}
                onChange={(e) => setContactPerson(restrictPersonName(e.target.value).toUpperCase())}
                placeholder="DR. RAMESH KUMAR"
              />
              <Input
                label="Contact Phone (10 digits) *"
                inputMode="numeric"
                maxLength={10}
                value={contactPhone}
                onChange={(e) => setContactPhone(restrictDigits(e.target.value, 10))}
                placeholder="9876543210"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Input
                label="Contact Email *"
                type="email"
                value={contactEmail}
                onChange={(e) => setContactEmail(e.target.value)}
                placeholder="info@hospital.org"
              />
              <div>
                <Input
                  label="Street Address (min 10 chars) *"
                  value={address}
                  onChange={(e) => setAddress(e.target.value.toUpperCase())}
                  placeholder="NO. 14, ANNA SALAI, TEYNAMPET"
                />
                {pinAreas.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                    <span className="text-[11px] text-text-muted">Area suggestions:</span>
                    {pinAreas.map((area) => (
                      <button
                        key={area}
                        type="button"
                        onClick={() =>
                          setAddress((prev) =>
                            prev.includes(area) ? prev : prev.trim() ? `${prev.trim()}, ${area}` : area
                          )
                        }
                        className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-surface-subtle border border-border text-text hover:border-brand"
                      >
                        + {area}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
              <Input
                label="City *"
                value={city}
                onChange={(e) => setCity(e.target.value.toUpperCase())}
                placeholder="CHENNAI"
              />
              <Input
                label="State *"
                value={state}
                onChange={(e) => setState(e.target.value.toUpperCase())}
              />
              <Input
                label="Country *"
                value={country}
                onChange={(e) => setCountry(e.target.value.toUpperCase())}
              />
              <div>
                <Input
                  label="PIN Code"
                  inputMode="numeric"
                  maxLength={6}
                  value={postalCode}
                  onChange={(e) => setPostalCode(restrictDigits(e.target.value, 6))}
                  placeholder="600018"
                />
                {pinLookupStatus && (
                  <p className="text-[11px] text-text-muted mt-1">{pinLookupStatus}</p>
                )}
              </div>
            </div>
          </div>
        )}

        {/* STEP 2: HOSPITAL & BRANCHES */}
        {step === 2 && (
          <div className="space-y-4">
            <h2 className="text-base font-bold text-text">Step 2: Hospital, Branches &amp; Departments</h2>
            <Input
              label="Primary Hospital / Clinic Name *"
              value={hospitalName}
              onChange={(e) => setHospitalName(restrictPersonName(e.target.value).toUpperCase())}
              placeholder="e.g. Meenakshi Multi-Specialty Hospital"
            />

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-text-muted">
                  Branches ({branches.length})
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    setBranches((prev) => [
                      ...prev,
                      {
                        name: `BRANCH ${prev.length + 1}`,
                        code: `BR-0${prev.length + 1}`,
                        city,
                        address,
                      },
                    ])
                  }
                >
                  <Plus className="w-3.5 h-3.5 mr-1" /> Add Branch
                </Button>
              </div>
              {branches.map((b, idx) => (
                <div key={idx} className="grid grid-cols-1 sm:grid-cols-4 gap-2 p-3 bg-surface-subtle rounded-lg border border-border">
                  <Input
                    label="Branch Name *"
                    value={b.name}
                    onChange={(e) => {
                      const next = [...branches];
                      next[idx].name = e.target.value.toUpperCase();
                      setBranches(next);
                    }}
                  />
                  <Input
                    label="Branch Code *"
                    value={b.code}
                    onChange={(e) => {
                      const next = [...branches];
                      next[idx].code = e.target.value.toUpperCase();
                      setBranches(next);
                    }}
                  />
                  <Input
                    label="City"
                    value={b.city}
                    onChange={(e) => {
                      const next = [...branches];
                      next[idx].city = e.target.value.toUpperCase();
                      setBranches(next);
                    }}
                  />
                  <div className="flex items-end">
                    {branches.length > 1 && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setBranches((prev) => prev.filter((_, i) => i !== idx))}
                      >
                        <Trash2 className="w-4 h-4 text-critical" />
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>

            <div className="space-y-2 pt-2 border-t border-border">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-text-muted">
                  Initial Departments ({departments.length})
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    setDepartments((prev) => [
                      ...prev,
                      { name: 'PEDIATRICS', code: `DEPT${prev.length + 1}`, type: 'CLINICAL' },
                    ])
                  }
                >
                  <Plus className="w-3.5 h-3.5 mr-1" /> Add Department
                </Button>
              </div>
              {departments.map((d, idx) => (
                <div key={idx} className="grid grid-cols-1 sm:grid-cols-4 gap-2 p-2.5 bg-surface-subtle rounded-lg border border-border">
                  <Input
                    label="Name"
                    value={d.name}
                    onChange={(e) => {
                      const next = [...departments];
                      next[idx].name = e.target.value.toUpperCase();
                      setDepartments(next);
                    }}
                  />
                  <Input
                    label="Code"
                    value={d.code}
                    onChange={(e) => {
                      const next = [...departments];
                      next[idx].code = e.target.value.toUpperCase();
                      setDepartments(next);
                    }}
                  />
                  <Select
                    label="Type"
                    value={d.type}
                    onChange={(e) => {
                      const next = [...departments];
                      next[idx].type = e.target.value as any;
                      setDepartments(next);
                    }}
                    options={[
                      { value: 'CLINICAL', label: 'Clinical' },
                      { value: 'DIAGNOSTIC', label: 'Diagnostic' },
                      { value: 'EMERGENCY', label: 'Emergency' },
                      { value: 'ADMINISTRATIVE', label: 'Administrative' },
                    ]}
                  />
                  <div className="flex items-end">
                    {departments.length > 1 && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setDepartments((prev) => prev.filter((_, i) => i !== idx))}
                      >
                        <Trash2 className="w-4 h-4 text-critical" />
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* STEP 3: MODULE SELECTION */}
        {step === 3 && (
          <div className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-text">Step 3: Choose Modules</h2>
                <p className="text-xs text-text-muted">
                  Tick the services this hospital or clinic will use. Its staff will see only the ticked modules.
                  If a module needs another one to work, that one is ticked for you. You can change this later in
                  Module Management.
                </p>
              </div>
              <Badge variant="info" size="sm">
                {resolvedModules.all.filter((id) => id !== 'foundation').length} modules selected
              </Badge>
            </div>

            {presets.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {presets.map((p) => (
                  <Button
                    key={p.id}
                    type="button"
                    size="sm"
                    variant={selectedPresetId === p.id ? 'primary' : 'outline'}
                    onClick={() => applyPreset(p.id)}
                    title={p.description}
                  >
                    {p.name}
                  </Button>
                ))}
              </div>
            )}
            {presets.find((p) => p.id === selectedPresetId)?.description && (
              <p className="text-xs text-text-muted">
                Quick start: <strong className="text-text">{presets.find((p) => p.id === selectedPresetId)?.name}</strong>{' '}
                — {presets.find((p) => p.id === selectedPresetId)?.description}. Adjust the ticks below as needed.
              </p>
            )}

            {resolvedModules.autoAdded.length > 0 && (
              <div className="p-3 rounded-lg bg-info-bg border border-info-border text-xs text-info-text">
                Added automatically because a ticked module needs them:{' '}
                <strong>{resolvedModules.autoAdded.map((id) => moduleName(id)).join(', ')}</strong>
              </div>
            )}

            {loadingCatalog ? (
              <p className="text-xs text-text-muted">Loading module catalog...</p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 max-h-[380px] overflow-y-auto pr-1">
                {catalog.map((m) => {
                  const isFoundation = m.id === 'foundation';
                  const isChecked = resolvedModules.all.includes(m.id);
                  const isAuto = resolvedModules.autoAdded.includes(m.id);
                  return (
                    <label
                      key={m.id}
                      className={`p-3 rounded-lg border text-xs cursor-pointer transition-colors flex items-start gap-2.5 ${
                        isChecked
                          ? 'border-brand bg-brand/5'
                          : 'border-border bg-surface-subtle hover:border-brand/50'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={isChecked}
                        disabled={isFoundation}
                        onChange={() => toggleModule(m.id)}
                        className="mt-0.5"
                      />
                      <div className="min-w-0">
                        <div className="font-semibold text-text flex items-center gap-1.5">
                          <span>{m.name}</span>
                          {isAuto && <Badge variant="neutral" size="sm">Needed</Badge>}
                        </div>
                        <p className="text-[11px] text-text-muted mt-0.5 line-clamp-3">{m.description}</p>
                        {(m.requires || []).filter((r) => r !== 'foundation').length > 0 && (
                          <div className="text-[10px] text-text-muted mt-1">
                            Needs: {(m.requires || []).filter((r) => r !== 'foundation').map((r) => moduleName(r)).join(', ')}
                          </div>
                        )}
                      </div>
                    </label>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* STEP 4: HOSPITAL ADMIN ACCOUNT */}
        {step === 4 && (
          <div className="space-y-4">
            <h2 className="text-base font-bold text-text">Step 4: First Hospital Admin Account</h2>
            <p className="text-xs text-text-muted">
              This account will be linked strictly to <strong>{organizationName || 'this customer'}</strong> with the Hospital Admin role.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Input
                label="Admin First Name *"
                value={adminFirstName}
                onChange={(e) => setAdminFirstName(restrictPersonName(e.target.value).toUpperCase())}
              />
              <Input
                label="Admin Last Name *"
                value={adminLastName}
                onChange={(e) => setAdminLastName(restrictPersonName(e.target.value).toUpperCase())}
              />
              <div className="sm:col-span-2">
                <Input
                  label="Admin Email *"
                  type="email"
                  value={adminEmail}
                  onChange={(e) => setAdminEmail(e.target.value)}
                  placeholder="admin@hospital.org"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-text mb-1">
                  Initial Password (min 8 chars) *
                </label>
                <div className="relative">
                  <input
                    type={showAdminPassword ? 'text' : 'password'}
                    value={adminPassword}
                    onChange={(e) => setAdminPassword(e.target.value)}
                    placeholder="Min 8 characters"
                    className="w-full rounded-lg border border-border bg-surface px-3 py-2 pr-10 text-sm text-text focus:outline-none focus:ring-2 focus:ring-brand/30"
                  />
                  <button
                    type="button"
                    aria-label={showAdminPassword ? 'Hide password' : 'Show password'}
                    onClick={() => setShowAdminPassword((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-text-muted hover:text-text"
                  >
                    {showAdminPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-text mb-1">
                  Confirm Password *
                </label>
                <div className="relative">
                  <input
                    type={showAdminConfirmPassword ? 'text' : 'password'}
                    value={adminConfirmPassword}
                    onChange={(e) => setAdminConfirmPassword(e.target.value)}
                    placeholder="Re-enter password"
                    className="w-full rounded-lg border border-border bg-surface px-3 py-2 pr-10 text-sm text-text focus:outline-none focus:ring-2 focus:ring-brand/30"
                  />
                  <button
                    type="button"
                    aria-label={showAdminConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                    onClick={() => setShowAdminConfirmPassword((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-text-muted hover:text-text"
                  >
                    {showAdminConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                {adminConfirmPassword.length > 0 && adminPassword !== adminConfirmPassword && (
                  <p className="text-xs text-critical mt-1">Passwords do not match</p>
                )}
              </div>
            </div>
          </div>
        )}

        {/* STEP 5: LICENSE & ACTIVATION */}
        {step === 5 && (
          <div className="space-y-4">
            <h2 className="text-base font-bold text-text">Step 5: Ed25519 License &amp; Activation</h2>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <Input
                label="License Start Date *"
                type="date"
                value={licenseStartDate}
                onChange={(e) => setLicenseStartDate(e.target.value)}
              />
              <Input
                label="License Expiry Date *"
                type="date"
                value={licenseExpiryDate}
                onChange={(e) => setLicenseExpiryDate(e.target.value)}
              />
              <Input
                label="Grace Period (Days)"
                type="text"
                inputMode="numeric"
                value={gracePeriodDays}
                onChange={(e) => setGracePeriodDays(restrictDigits(e.target.value, 2))}
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <Input
                label="Max Users"
                type="text"
                inputMode="numeric"
                value={maxUsers}
                onChange={(e) => {
                  setMaxUsersEdited(true);
                  setMaxUsers(restrictDigits(e.target.value, 5));
                }}
              />
              <Input
                label={organizationType === 'HOSPITAL' ? 'Max Beds' : 'Max Beds (Clinic / Diagnostic)'}
                type="text"
                inputMode="numeric"
                value={maxBeds}
                onChange={(e) => {
                  setMaxBedsEdited(true);
                  setMaxBeds(restrictDigits(e.target.value, 5));
                }}
              />
              <Input
                label="Max Hospitals"
                type="text"
                inputMode="numeric"
                value={maxHospitals}
                onChange={(e) => setMaxHospitals(restrictDigits(e.target.value, 3))}
              />
              <Input
                label="Max Branches (incl. main) *"
                type="text"
                inputMode="numeric"
                value={maxBranches}
                onChange={(e) => {
                  setMaxBranchesEdited(true);
                  setMaxBranches(restrictDigits(e.target.value, 4));
                }}
              />
            </div>
            <label className="flex items-center gap-2 text-sm pt-2">
              <input
                type="checkbox"
                checked={activateImmediately}
                onChange={(e) => setActivateImmediately(e.target.checked)}
              />
              Activate customer account immediately upon creation
            </label>
          </div>
        )}

        {/* STEP 6: REVIEW & CREATE */}
        {step === 6 && (
          <div className="space-y-4">
            <h2 className="text-base font-bold text-text">Step 6: Review &amp; Confirm Onboarding</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs bg-surface-subtle p-4 rounded-lg border border-border">
              <div><span className="text-text-muted">Organization:</span> <div className="font-semibold">{organizationName} ({customerCode})</div></div>
              <div><span className="text-text-muted">Type:</span> <div className="font-semibold">{organizationType}</div></div>
              <div><span className="text-text-muted">Hospital &amp; Branches:</span> <div className="font-semibold">{hospitalName} &middot; {branches.map((b) => b.name).join(', ')}</div></div>
              <div><span className="text-text-muted">Hospital Admin:</span> <div className="font-semibold">{adminFirstName} {adminLastName} ({adminEmail})</div></div>
              <div><span className="text-text-muted">License Validity:</span> <div className="font-semibold">{licenseStartDate} &rarr; {licenseExpiryDate} ({gracePeriodDays}d grace)</div></div>
              <div><span className="text-text-muted">Limits:</span> <div className="font-semibold">{maxUsers || 100} users &middot; {maxBeds || 0} beds &middot; {maxHospitals || 1} hosp &middot; {maxBranches || 1} branches (incl. main)</div></div>
              <div><span className="text-text-muted">Activation:</span> <div className="font-semibold">{activateImmediately ? 'ACTIVE immediately' : 'INACTIVE (staged)'}</div></div>
              <div className="sm:col-span-2">
                <span className="text-text-muted">Resolved Modules ({resolvedModules.all.length}):</span>
                <div className="flex flex-wrap gap-1 mt-1">
                  {resolvedModules.all.map((m) => (
                    <Badge key={m} variant="outline" size="sm">{m}</Badge>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Navigation Footer */}
        <div className="flex items-center justify-between pt-4 border-t border-border">
          <Button
            type="button"
            variant="outline"
            disabled={step === 1 || submitting}
            onClick={() => {
              setError(null);
              setStep((s) => Math.max(1, s - 1));
            }}
          >
            <ArrowLeft className="w-4 h-4 mr-1.5" />
            Previous
          </Button>
          {step < 6 ? (
            <Button type="button" variant="primary" onClick={handleNext}>
              Next
              <ArrowRight className="w-4 h-4 ml-1.5" />
            </Button>
          ) : (
            <Button type="button" variant="primary" isLoading={submitting} onClick={handleSubmit}>
              Confirm &amp; Provision Customer
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
