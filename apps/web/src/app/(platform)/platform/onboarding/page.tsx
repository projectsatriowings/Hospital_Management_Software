'use client';

import { formatDateIN } from '@/lib/dateFormat';
import React, { useState, useEffect, useMemo, useRef } from 'react';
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
import { PinLocalitySelector } from '@/components/PinCodeLookup';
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
  status?: 'ENABLED' | 'DEFERRED' | 'COMING_SOON';
  statusReason?: string;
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

const ONBOARDING_DRAFT_KEY = 'hms_platform_onboarding_draft_v1';

const SUGGESTED_EXTRA_DEPTS = [
  { name: 'Pediatrics', code: 'PED' },
  { name: 'Orthopedics', code: 'ORTHO' },
  { name: 'Cardiology', code: 'CARD' },
  { name: 'Obstetrics & Gynecology', code: 'OBG' },
  { name: 'Pathology & Lab', code: 'LAB' },
  { name: 'Radiology', code: 'RAD' },
  { name: 'ENT', code: 'ENT' },
  { name: 'Dermatology', code: 'DERM' },
];

export default function OnboardingWizardPage() {
  const [step, setStep] = useState(1);
  const [draftRestored, setDraftRestored] = useState(false);
  const [draftHydrated, setDraftHydrated] = useState(false);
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
  const [country, setCountry] = useState('India');
  const [state, setState] = useState('Tamil Nadu');
  const [city, setCity] = useState('');
  const [postalCode, setPostalCode] = useState('');
  const [pinLookupStatus, setPinLookupStatus] = useState<string | null>(null);
  const [pinAreas, setPinAreas] = useState<string[]>([]);
  const lastGeoEditRef = useRef<'pin' | 'city' | null>(null);
  const timezone = 'Asia/Kolkata';
  const currency = 'INR';

  // Step 2: Hospital & Branches & Departments
  const [hospitalName, setHospitalName] = useState('');
  const [branches, setBranches] = useState<Array<{ name: string; code: string; city: string; address: string }>>([
    { name: 'Main Branch', code: 'MAIN-01', city: '', address: '' },
  ]);
  const [departments, setDepartments] = useState<Array<{ name: string; code: string; type: 'CLINICAL' | 'DIAGNOSTIC' | 'EMERGENCY' | 'ADMINISTRATIVE' }>>([
    { name: 'General Medicine', code: 'GEN', type: 'CLINICAL' },
    { name: 'Emergency Department', code: 'ER', type: 'EMERGENCY' },
  ]);

  // Step 3: Modules & Plan
  const [subscriptionPlan, setSubscriptionPlan] = useState<'STANDARD' | 'PREMIUM' | 'CUSTOM'>('STANDARD');
  const [storageGb, setStorageGb] = useState('10');
  const [customPrice, setCustomPrice] = useState('4999');

  const PLAN_CONFIGS: Record<'STANDARD' | 'PREMIUM' | 'CUSTOM', { name: string; tagline: string; maxBranches: string; maxUsers: string; maxBeds: string; storageGb: string; price: string; modules: string[] }> = {
    STANDARD: {
      name: 'Standard',
      tagline: 'Basic HMS • Single branch only (10 users, 30 beds)',
      maxBranches: '1',
      maxUsers: '10',
      maxBeds: '30',
      storageGb: '10',
      price: '4999',
      modules: ['foundation', 'patients', 'appointments', 'opd', 'ipd', 'laboratory', 'pharmacy', 'inventory', 'billing', 'housekeeping'],
    },
    PREMIUM: {
      name: 'Premium',
      tagline: 'Advanced HMS • Multi-branch (3 branches, 50 users, 150 beds)',
      maxBranches: '3',
      maxUsers: '50',
      maxBeds: '150',
      storageGb: '50',
      price: '12999',
      modules: ['foundation', 'patients', 'appointments', 'opd', 'ipd', 'emergency', 'icu', 'ot', 'laboratory', 'radiology', 'pharmacy', 'inventory', 'billing', 'insurance', 'blood_bank', 'diet_kitchen', 'housekeeping', 'ambulance', 'analytics', 'patient_portal', 'telemedicine'],
    },
    CUSTOM: {
      name: 'Custom',
      tagline: 'Custom modules, limits & pricing',
      maxBranches: '5',
      maxUsers: '100',
      maxBeds: '200',
      storageGb: '100',
      price: '0',
      modules: [],
    },
  };

  const selectSubscriptionPlan = (planId: 'STANDARD' | 'PREMIUM' | 'CUSTOM') => {
    setSubscriptionPlan(planId);
    const cfg = PLAN_CONFIGS[planId];
    if (planId !== 'CUSTOM') {
      setSelectedModules(cfg.modules);
    }
    setMaxBranches(cfg.maxBranches);
    setMaxUsers(cfg.maxUsers);
    setMaxBeds(cfg.maxBeds);
    setStorageGb(cfg.storageGb);
    setCustomPrice(cfg.price);
  };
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

  // Small clinic: the admin is the doctor, and one front-desk person does every other job
  const [smallClinicTicked, setSmallClinicTicked] = useState(false);
  const smallClinic = organizationType === 'CLINIC' && smallClinicTicked;
  const [frontDeskFirstName, setFrontDeskFirstName] = useState('');
  const [frontDeskLastName, setFrontDeskLastName] = useState('');
  const [frontDeskEmail, setFrontDeskEmail] = useState('');
  const [frontDeskPassword, setFrontDeskPassword] = useState('');
  const [showFrontDeskPassword, setShowFrontDeskPassword] = useState(false);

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
    // Restore saved onboarding draft (excluding passwords)
    try {
      const rawDraft = sessionStorage.getItem(ONBOARDING_DRAFT_KEY);
      if (rawDraft) {
        const d = JSON.parse(rawDraft);
        if (typeof d.step === 'number' && d.step >= 1 && d.step <= 6) setStep(d.step);
        if (typeof d.organizationName === 'string') setOrganizationName(d.organizationName);
        if (d.organizationType) setOrganizationType(d.organizationType);
        if (typeof d.customerCode === 'string') {
          setCustomerCode(d.customerCode);
          setCustomerCodeEdited(Boolean(d.customerCode));
        }
        if (typeof d.contactPerson === 'string') setContactPerson(d.contactPerson);
        if (typeof d.contactEmail === 'string') setContactEmail(d.contactEmail);
        if (typeof d.contactPhone === 'string') setContactPhone(d.contactPhone);
        if (typeof d.address === 'string') setAddress(d.address);
        if (typeof d.country === 'string') setCountry(d.country);
        if (typeof d.state === 'string') setState(d.state);
        if (typeof d.city === 'string') setCity(d.city);
        if (typeof d.postalCode === 'string') setPostalCode(d.postalCode);
        if (typeof d.hospitalName === 'string') setHospitalName(d.hospitalName);
        if (Array.isArray(d.branches) && d.branches.length > 0) setBranches(d.branches);
        if (Array.isArray(d.departments) && d.departments.length > 0) setDepartments(d.departments);
        if (typeof d.selectedPresetId === 'string') setSelectedPresetId(d.selectedPresetId);
        if (Array.isArray(d.selectedModules) && d.selectedModules.length > 0) setSelectedModules(d.selectedModules);
        if (typeof d.adminFirstName === 'string') setAdminFirstName(d.adminFirstName);
        if (typeof d.adminLastName === 'string') setAdminLastName(d.adminLastName);
        if (typeof d.adminEmail === 'string') setAdminEmail(d.adminEmail);
        if (typeof d.smallClinicTicked === 'boolean') setSmallClinicTicked(d.smallClinicTicked);
        if (typeof d.frontDeskFirstName === 'string') setFrontDeskFirstName(d.frontDeskFirstName);
        if (typeof d.frontDeskLastName === 'string') setFrontDeskLastName(d.frontDeskLastName);
        if (typeof d.frontDeskEmail === 'string') setFrontDeskEmail(d.frontDeskEmail);
        if (typeof d.licenseStartDate === 'string') setLicenseStartDate(d.licenseStartDate);
        if (typeof d.licenseExpiryDate === 'string') setLicenseExpiryDate(d.licenseExpiryDate);
        if (typeof d.gracePeriodDays === 'string') setGracePeriodDays(d.gracePeriodDays);
        if (typeof d.maxUsers === 'string') setMaxUsers(d.maxUsers);
        if (typeof d.maxBeds === 'string') setMaxBeds(d.maxBeds);
        if (typeof d.maxHospitals === 'string') setMaxHospitals(d.maxHospitals);
        if (typeof d.activateImmediately === 'boolean') setActivateImmediately(d.activateImmediately);
        if (d.organizationName || d.contactEmail || d.hospitalName) setDraftRestored(true);
      }
    } catch {}
    setDraftHydrated(true);

    platformAdminApi
      .getModules()
      .then((res: any) => {
        const mods: ModuleDef[] = res?.data?.modules || [];
        const prs: PresetDef[] = res?.data?.presets || [];
        setCatalog(mods);
        setPresets(prs);
        // Only apply default Standard preset when no draft restored a preset/module selection
        let hasRestoredModules = false;
        let restoredPresetId = 'hospital-standard';
        try {
          const rawDraft = sessionStorage.getItem(ONBOARDING_DRAFT_KEY);
          if (rawDraft) {
            const parsed = JSON.parse(rawDraft);
            if (typeof parsed?.selectedPresetId === 'string') {
              restoredPresetId = parsed.selectedPresetId;
            }
            hasRestoredModules =
              parsed?.selectedPresetId === 'custom' &&
              Array.isArray(parsed?.selectedModules) &&
              parsed.selectedModules.length > 0;
          }
        } catch {}
        if (!hasRestoredModules) {
          const matchedPreset =
            prs.find((p) => p.id === restoredPresetId) ||
            prs.find((p) => p.id === 'hospital-standard');
          if (matchedPreset) {
            setSelectedPresetId(matchedPreset.id);
            setSelectedModules(Array.from(new Set(['foundation', ...matchedPreset.modules])));
          }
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

    const isPinEdit = lastGeoEditRef.current === 'pin';
    const controller = new AbortController();
    if (isPinEdit) {
      setPinLookupStatus('Looking up PIN code...');
    }
    fetch(`https://api.postalpincode.in/pincode/${pin}`, { signal: controller.signal })
      .then((r) => r.json())
      .then((json) => {
        const entry = Array.isArray(json) ? json[0] : null;
        if (entry?.Status === 'Success' && Array.isArray(entry.PostOffice) && entry.PostOffice.length > 0) {
          const po = entry.PostOffice[0];
          const block = String(po.Block || '').trim();
          const name = String(po.Name || '').trim();
          const district = String(po.District || '').trim();
          const fetchedCity = (block && block !== 'NA' ? block : '') || name || district;
          const fetchedState = String(po.State || '').trim();
          const fetchedCountry = String(po.Country || 'India').trim();
          const areas = Array.from(
            new Set<string>(
              entry.PostOffice.map((p: any) => String(p.Name || '').trim()).filter(Boolean)
            )
          );

          setPinAreas(areas);
          if (isPinEdit) {
            if (fetchedCity) setCity(fetchedCity);
            if (fetchedState) setState(fetchedState);
            if (fetchedCountry) setCountry(fetchedCountry);
            setAddress((prev) => {
              if (prev.trim().length > 0) return prev;
              const areaPart = [po.Name, po.Block && po.Block !== po.District ? po.Block : '']
                .filter(Boolean)
                .join(', ');
              return areaPart;
            });
            setPinLookupStatus(`Auto-filled from PIN ${pin}: ${fetchedCity}, ${fetchedState}`);
          }
        } else {
          setPinAreas([]);
          if (isPinEdit) {
            setPinLookupStatus('PIN code not found — please verify or enter City/State manually.');
          }
        }
      })
      .catch((err) => {
        if (err?.name !== 'AbortError' && isPinEdit) {
          setPinLookupStatus(null);
        }
      });

    return () => controller.abort();
  }, [postalCode]);

  // Auto-fetch PIN code and State when City is typed by the user
  useEffect(() => {
    if (lastGeoEditRef.current !== 'city') return;
    const cleanCity = city.trim();
    if (cleanCity.length < 3) return;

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
            const cityUpper = cleanCity.toUpperCase();
            const candidates = cleanState
              ? entry.PostOffice.filter(
                  (p: any) => String(p.State || '').trim().toUpperCase() === cleanState
                )
              : entry.PostOffice;
            const pool = candidates.length > 0 ? candidates : entry.PostOffice;
            const matched =
              pool.find((p: any) => String(p.Name || '').trim().toUpperCase() === cityUpper) ||
              pool.find((p: any) => String(p.District || '').trim().toUpperCase() === cityUpper) ||
              pool.find((p: any) => String(p.Block || '').trim().toUpperCase() === cityUpper) ||
              pool[0];
            if (matched?.Pincode) {
              setPostalCode(String(matched.Pincode));
            }
            if (matched?.State && !state.trim()) {
              setState(String(matched.State).trim());
            }
            if (matched?.Country && !country.trim()) {
              setCountry(String(matched.Country).trim());
            }
          }
        })
        .catch(() => {});
    }, 600);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [city, state, country]);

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

  const toggleSmallClinic = (on: boolean) => {
    setSmallClinicTicked(on);
    if (!on) return;
    applyPreset('small-clinic');
    // A small clinic has no emergency department unless it is added back in step 2
    setDepartments((prev) => {
      const rest = prev.filter((d) => d.type !== 'EMERGENCY');
      return rest.length > 0 ? rest : prev;
    });
  };

  const toggleModule = (id: string) => {
    if (id === 'foundation') return;
    setSelectedPresetId('custom');
    setSelectedModules((prev) =>
      prev.includes(id) ? prev.filter((m) => m !== id) : [...prev, id]
    );
  };

  const adminLabel = smallClinic ? 'Doctor' : 'Admin';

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
      const adminError =
        validatePersonName(adminFirstName, `${adminLabel} first name`) ||
        validatePersonName(adminLastName, `${adminLabel} last name`) ||
        validateEmail(adminEmail, true, `${adminLabel} email`) ||
        (adminPassword.length < 8 ? `${adminLabel} password must be at least 8 characters` : null) ||
        (adminPassword !== adminConfirmPassword ? 'Passwords do not match' : null);
      if (adminError || !smallClinic) return adminError;
      return (
        validatePersonName(frontDeskFirstName, 'Front desk first name') ||
        validatePersonName(frontDeskLastName, 'Front desk last name') ||
        validateEmail(frontDeskEmail, true, 'Front desk email') ||
        (frontDeskEmail.trim().toLowerCase() === adminEmail.trim().toLowerCase()
          ? 'The doctor and the front desk need different email addresses'
          : null) ||
        (frontDeskPassword.length < 8 ? 'Front desk password must be at least 8 characters' : null)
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
        subscriptionPlan,
        presetId: selectedPresetId,
        modules: resolvedModules.all,
        adminFirstName: adminFirstName.trim(),
        adminLastName: adminLastName.trim(),
        adminEmail: adminEmail.trim().toLowerCase(),
        adminPassword,
        ...(smallClinic
          ? {
              adminIsDoctor: true,
              frontDesk: {
                firstName: frontDeskFirstName.trim(),
                lastName: frontDeskLastName.trim(),
                email: frontDeskEmail.trim().toLowerCase(),
                password: frontDeskPassword,
              },
            }
          : {}),
        licenseStartDate,
        licenseExpiryDate,
        gracePeriodDays: Number(gracePeriodDays) || 14,
        maxUsers: maxUsers.trim() !== '' ? Number(maxUsers) : 100,
        maxBeds: maxBeds.trim() !== '' ? Number(maxBeds) : 0,
        maxHospitals: maxHospitals.trim() !== '' ? Number(maxHospitals) : 1,
        maxBranches: subscriptionPlan === 'STANDARD' ? 1 : (maxBranches.trim() !== '' ? Number(maxBranches) : Math.max(1, branches.length)),
        storageGb: storageGb.trim() !== '' ? Number(storageGb) : 10,
        customPrice: customPrice.trim() !== '' ? Number(customPrice) : 0,
        activateImmediately,
      });
      setResult(res.data);
      try { sessionStorage.removeItem(ONBOARDING_DRAFT_KEY); } catch {}
    } catch (err: any) {
      const details = Array.isArray(err?.details)
        ? err.details
            .map((d: any) =>
              d?.referenceId
                ? `Reference ID: ${d.referenceId}${d.retrySafe ? ' (Retry-safe: check Hospitals & Clinics first)' : ''}`
                : `${d.field ? `${d.field}: ` : ''}${d.message}`
            )
            .join(' · ')
        : null;
      setError(details ? `${err?.message || 'Onboarding failed'} — ${details}` : err?.message || 'Onboarding failed');
    } finally {
      setSubmitting(false);
    }
  };

  // Auto-save wizard draft in sessionStorage (excluding password)
  useEffect(() => {
    if (!draftHydrated || result) return;
    try {
      sessionStorage.setItem(
        ONBOARDING_DRAFT_KEY,
        JSON.stringify({
          step,
          organizationName,
          organizationType,
          customerCode,
          contactPerson,
          contactEmail,
          contactPhone,
          address,
          country,
          state,
          city,
          postalCode,
          hospitalName,
          branches,
          departments,
          selectedPresetId,
          selectedModules,
          adminFirstName,
          adminLastName,
          adminEmail,
          smallClinicTicked,
          frontDeskFirstName,
          frontDeskLastName,
          frontDeskEmail,
          licenseStartDate,
          licenseExpiryDate,
          gracePeriodDays,
          maxUsers,
          maxBeds,
          maxHospitals,
          activateImmediately,
        })
      );
    } catch {}
  }, [
    draftHydrated,
    result,
    step,
    organizationName,
    organizationType,
    customerCode,
    contactPerson,
    contactEmail,
    contactPhone,
    address,
    country,
    state,
    city,
    postalCode,
    hospitalName,
    branches,
    departments,
    selectedPresetId,
    selectedModules,
    adminFirstName,
    adminLastName,
    adminEmail,
    smallClinicTicked,
    frontDeskFirstName,
    frontDeskLastName,
    frontDeskEmail,
    licenseStartDate,
    licenseExpiryDate,
    gracePeriodDays,
    maxUsers,
    maxBeds,
    maxHospitals,
    activateImmediately,
  ]);

  const handleClearDraft = () => {
    try { sessionStorage.removeItem(ONBOARDING_DRAFT_KEY); } catch {}
    setDraftRestored(false);
    setStep(1);
    setOrganizationName('');
    setCustomerCode('');
    setCustomerCodeEdited(false);
    setContactPerson('');
    setContactEmail('');
    setContactPhone('');
    setAddress('');
    setCity('');
    setPostalCode('');
    setHospitalName('');
    setBranches([{ name: 'Main Branch', code: 'MAIN-01', city: '', address: '' }]);
    setDepartments([
      { name: 'General Medicine', code: 'GEN', type: 'CLINICAL' },
      { name: 'Emergency Department', code: 'ER', type: 'EMERGENCY' },
    ]);
    setAdminFirstName('');
    setAdminLastName('');
    setAdminEmail('');
    setAdminPassword('');
    setAdminConfirmPassword('');
    setSmallClinicTicked(false);
    setFrontDeskFirstName('');
    setFrontDeskLastName('');
    setFrontDeskEmail('');
    setFrontDeskPassword('');
    setError(null);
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
          <div><span className="text-text-muted">{result.frontDeskUser ? 'Doctor (also admin) Email:' : 'Hospital Admin Email:'}</span> <div className="font-mono font-semibold">{result.adminUser?.email}</div></div>
          {result.frontDeskUser && (
            <div><span className="text-text-muted">Front Desk Email:</span> <div className="font-mono font-semibold">{result.frontDeskUser.email}</div></div>
          )}
          <div><span className="text-text-muted">License Status:</span> <div className="font-semibold">{result.license?.status} (Expires {formatDateIN(result.license?.expiresAt)})</div></div>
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
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-text">Add New Hospital / Clinic</h1>
          <p className="text-sm text-text-muted mt-0.5">
            Complete 6-step onboarding wizard with module dependency resolution and signed Ed25519 license provisioning.
          </p>
        </div>
        {draftRestored && (
          <div className="flex items-center gap-2 text-xs text-info-text bg-info-bg border border-info-border px-3 py-1.5 rounded-lg">
            <span>Draft restored from this session</span>
            <button type="button" onClick={handleClearDraft} className="font-semibold underline hover:opacity-80">
              Reset
            </button>
          </div>
        )}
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

      <div
        data-enter-next="true"
        onKeyDown={(e) => {
          if (e.altKey && e.key === 'ArrowRight') {
            e.preventDefault();
            if (step < 6) handleNext();
            else if (!submitting) void handleSubmit();
          } else if (e.altKey && e.key === 'ArrowLeft' && step > 1 && !submitting) {
            e.preventDefault();
            setError(null);
            setStep((s) => Math.max(1, s - 1));
          }
        }}
        className="bg-surface border border-border rounded-xl p-6 shadow-xs space-y-5"
      >
        {/* STEP 1: ORGANIZATION */}
        {step === 1 && (
          <div className="space-y-4">
            <h2 className="text-base font-bold text-text">Step 1: Organization Details</h2>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="sm:col-span-2">
                <Input
                  autoFocus
                  label="Organization Name *"
                  value={organizationName}
                  onChange={(e) => {
                    const nextName = e.target.value.slice(0, 120);
                    setOrganizationName(nextName);
                    if (!customerCodeEdited) {
                      setCustomerCode(generateCustomerCode(nextName, existingCodes));
                    }
                  }}
                  placeholder="e.g. Meenakshi Healthcare Group"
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
            {organizationType === 'CLINIC' && (
              <label className="flex items-start gap-3 rounded-lg border border-border bg-surface-subtle p-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={smallClinicTicked}
                  onChange={(e) => toggleSmallClinic(e.target.checked)}
                  className="mt-0.5"
                />
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-text">Small clinic with two logins</span>
                  <span className="block text-xs text-text-muted mt-0.5">
                    The doctor is also the admin. One front-desk person does reception, vitals, pharmacy and billing.
                    The Small Clinic modules are ticked for you in step 3.
                  </span>
                </span>
              </label>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <Input
                label="Unique Customer Code (Auto-generated)"
                value={customerCode}
                readOnly
                disabled
                helperText="Auto-generated from organization name to prevent duplicate code errors"
                placeholder="Auto-fills from organization name"
              />
              <Input
                label="Contact Person *"
                value={contactPerson}
                onChange={(e) => setContactPerson(restrictPersonName(e.target.value))}
                placeholder="Dr. Ramesh Kumar"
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
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="No. 14, Anna Salai, Teynampet"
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
              <div>
                {pinAreas.length > 1 ? (
                  <Select
                    label="City *"
                    aria-label="City"
                    value={pinAreas.includes(city) ? city : ''}
                    onChange={(e) => {
                      if (!e.target.value) return;
                      lastGeoEditRef.current = 'city';
                      setCity(e.target.value);
                    }}
                    options={[
                      { value: '', label: `Select place (${pinAreas.length} areas)...` },
                      ...pinAreas.map((area) => ({ value: area, label: area })),
                    ]}
                  />
                ) : (
                  <Input
                    label="City *"
                    value={city}
                    onChange={(e) => {
                      lastGeoEditRef.current = 'city';
                      setPinLookupStatus(null);
                      setCity(e.target.value);
                    }}
                    placeholder="Chennai"
                  />
                )}
              </div>
              <Input
                label="State *"
                value={state}
                onChange={(e) => setState(e.target.value)}
              />
              <Input
                label="Country *"
                value={country}
                onChange={(e) => setCountry(e.target.value)}
              />
              <div>
                <Input
                  label="PIN Code"
                  inputMode="numeric"
                  maxLength={6}
                  value={postalCode}
                  onChange={(e) => {
                    lastGeoEditRef.current = 'pin';
                    setPostalCode(restrictDigits(e.target.value, 6));
                  }}
                  placeholder="600018"
                />
              </div>
              <div className="sm:col-span-3">
                <PinLocalitySelector
                  pinCode={postalCode}
                  locality={pinAreas[0] || ''}
                  label="Area / Village / Locality (Select from PIN directory or enter manually)"
                  onLocalityChange={(val) => {
                    setPinAreas(val ? [val] : []);
                  }}
                  onSelectLocality={(opt) => {
                    setPinAreas([opt.name]);
                    if (opt.district) setCity(opt.district);
                    if (opt.state) setState(opt.state);
                    if (opt.country) setCountry(opt.country);
                    setAddress((prev) =>
                      prev.trim().length > 0
                        ? prev
                        : [opt.name, opt.block && opt.block !== opt.district ? opt.block : ''].filter(Boolean).join(', ')
                    );
                  }}
                />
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
              onChange={(e) => setHospitalName(e.target.value.slice(0, 120))}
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
                        name: `Branch ${prev.length + 1}`,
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
                      next[idx].name = e.target.value;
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
                      next[idx].city = e.target.value;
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
                    setDepartments((prev) => {
                      const existingCodesSet = new Set(prev.map((d) => d.code.toUpperCase()));
                      const nextSuggestion = SUGGESTED_EXTRA_DEPTS.find((s) => !existingCodesSet.has(s.code));
                      return [
                        ...prev,
                        nextSuggestion
                          ? { name: nextSuggestion.name, code: nextSuggestion.code, type: 'CLINICAL' }
                          : { name: `Department ${prev.length + 1}`, code: `DEPT${prev.length + 1}`, type: 'CLINICAL' },
                      ];
                    })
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
                      next[idx].name = e.target.value;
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
            <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3">
              <div className="flex-1 min-w-0">
                <h2 className="text-base font-bold text-text">Step 3: Choose Modules</h2>
                <p className="text-xs text-text-muted mt-0.5">
                  Tick the services this hospital or clinic will use. Its staff will see only the ticked modules.
                  If a module needs another one to work, that one is ticked for you. You can change this later in
                  Module Management.
                </p>
              </div>
              <Badge variant="info" size="sm" className="shrink-0 whitespace-nowrap self-start">
                {resolvedModules.all.length} modules ({resolvedModules.all.filter((id) => id !== 'foundation').length} selected + Core)
              </Badge>
            </div>

            {/* 3-Tier Subscription Plan Selector */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {(['STANDARD', 'PREMIUM', 'CUSTOM'] as const).map((planId) => {
                const cfg = PLAN_CONFIGS[planId];
                const active = subscriptionPlan === planId;
                return (
                  <button
                    key={planId}
                    type="button"
                    onClick={() => selectSubscriptionPlan(planId)}
                    className={`text-left p-3 rounded-lg border transition-colors ${
                      active
                        ? 'border-primary bg-primary/5 ring-1 ring-primary'
                        : 'border-border bg-surface hover:bg-surface-subtle'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-sm text-text">{cfg.name}</span>
                      <Badge variant={active ? 'info' : 'outline'} size="sm">
                        {planId === 'CUSTOM' ? 'Custom' : `₹${cfg.price}/mo`}
                      </Badge>
                    </div>
                    <p className="text-xs text-text-muted mt-1">{cfg.tagline}</p>
                  </button>
                );
              })}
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
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 max-h-[420px] overflow-y-auto overflow-x-hidden pr-1">
                {catalog.map((m) => {
                  const isFoundation = m.id === 'foundation';
                  const isDeferred = m.status === 'DEFERRED' || m.status === 'COMING_SOON';
                  const isChecked = !isDeferred && resolvedModules.all.includes(m.id);
                  const isAuto = !isDeferred && resolvedModules.autoAdded.includes(m.id);
                  return (
                    <label
                      key={m.id}
                      className={`min-w-0 p-3 rounded-lg border text-xs transition-colors flex items-start gap-2.5 ${
                        isDeferred
                          ? 'border-border bg-surface-subtle opacity-75 cursor-not-allowed'
                          : isChecked
                          ? 'border-brand bg-brand/5 cursor-pointer'
                          : 'border-border bg-surface-subtle hover:border-brand/50 cursor-pointer'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={isChecked}
                        disabled={isFoundation || isDeferred}
                        onChange={() => toggleModule(m.id)}
                        className="mt-0.5"
                      />
                      <div className="min-w-0">
                        <div className="font-semibold text-text flex flex-wrap items-center gap-1.5">
                          <span>{m.name}</span>
                          {isDeferred && (
                            <Badge variant="warning" size="sm">
                              {m.status === 'DEFERRED' ? 'Deferred' : 'Coming Soon'}
                            </Badge>
                          )}
                          {isAuto && <Badge variant="neutral" size="sm">Needed</Badge>}
                        </div>
                        <p className="text-[11px] text-text-muted mt-0.5 line-clamp-3">{m.description}</p>
                        {isDeferred && m.statusReason && (
                          <div className="text-[10px] text-warning-text mt-1">{m.statusReason}</div>
                        )}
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
            <h2 className="text-base font-bold text-text">
              {smallClinic ? 'Step 4: Doctor and Front Desk Logins' : 'Step 4: First Hospital Admin Account'}
            </h2>
            {smallClinic ? (
              <p className="text-xs text-text-muted">
                The doctor sees patients and also manages <strong>{organizationName || 'this clinic'}</strong>. Their
                registration number and fee can be added later in Users &amp; Roles.
              </p>
            ) : (
              <p className="text-xs text-text-muted">
                This account will be linked strictly to <strong>{organizationName || 'this customer'}</strong> with the Hospital Admin role.
              </p>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Input
                label={`${adminLabel} First Name *`}
                value={adminFirstName}
                onChange={(e) => setAdminFirstName(restrictPersonName(e.target.value))}
              />
              <Input
                label={`${adminLabel} Last Name *`}
                value={adminLastName}
                onChange={(e) => setAdminLastName(restrictPersonName(e.target.value))}
              />
              <div className="sm:col-span-2">
                <Input
                  label={`${adminLabel} Email *`}
                  type="email"
                  value={adminEmail}
                  onChange={(e) => setAdminEmail(e.target.value)}
                  placeholder="admin@hospital.org"
                />
              </div>
              <div>
                <label htmlFor="admin-initial-password" className="block text-xs font-medium text-text mb-1">
                  Initial Password (min 8 chars) *
                </label>
                <div className="relative">
                  <input
                    id="admin-initial-password"
                    name="adminInitialPassword"
                    type={showAdminPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    data-preserve-case="true"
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
                <label htmlFor="admin-confirm-password" className="block text-xs font-medium text-text mb-1">
                  Confirm Password *
                </label>
                <div className="relative">
                  <input
                    id="admin-confirm-password"
                    name="adminConfirmPassword"
                    type={showAdminConfirmPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    data-preserve-case="true"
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
            {smallClinic && (
              <div className="space-y-4 border-t border-border pt-4">
                <div>
                  <h3 className="text-sm font-bold text-text">Front desk login</h3>
                  <p className="text-xs text-text-muted">Gets the Receptionist, Nurse, Pharmacist and Billing Clerk roles.</p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <Input
                    label="Front Desk First Name *"
                    value={frontDeskFirstName}
                    onChange={(e) => setFrontDeskFirstName(restrictPersonName(e.target.value))}
                  />
                  <Input
                    label="Front Desk Last Name *"
                    value={frontDeskLastName}
                    onChange={(e) => setFrontDeskLastName(restrictPersonName(e.target.value))}
                  />
                  <Input
                    label="Front Desk Email *"
                    type="email"
                    value={frontDeskEmail}
                    onChange={(e) => setFrontDeskEmail(e.target.value)}
                    placeholder="frontdesk@clinic.org"
                  />
                  <div>
                    <label htmlFor="front-desk-password" className="block text-xs font-medium text-text mb-1">
                      Initial Password (min 8 chars) *
                    </label>
                    <div className="relative">
                      <input
                        id="front-desk-password"
                        name="frontDeskPassword"
                        type={showFrontDeskPassword ? 'text' : 'password'}
                        autoComplete="new-password"
                        data-preserve-case="true"
                        value={frontDeskPassword}
                        onChange={(e) => setFrontDeskPassword(e.target.value)}
                        placeholder="Min 8 characters"
                        className="w-full rounded-lg border border-border bg-surface px-3 py-2 pr-10 text-sm text-text focus:outline-none focus:ring-2 focus:ring-brand/30"
                      />
                      <button
                        type="button"
                        aria-label={showFrontDeskPassword ? 'Hide password' : 'Show password'}
                        onClick={() => setShowFrontDeskPassword((v) => !v)}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-text-muted hover:text-text"
                      >
                        {showFrontDeskPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* STEP 5: LICENSE & ACTIVATION */}
        {step === 5 && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-text">Step 5: Ed25519 License &amp; Activation</h2>
              <Badge variant="info" size="sm">
                Plan: {PLAN_CONFIGS[subscriptionPlan].name}
              </Badge>
            </div>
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
                value={subscriptionPlan === 'STANDARD' ? '1' : maxBranches}
                disabled={subscriptionPlan === 'STANDARD'}
                onChange={(e) => {
                  setMaxBranchesEdited(true);
                  setMaxBranches(restrictDigits(e.target.value, 4));
                }}
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Input
                label="Storage Limit (GB)"
                type="text"
                inputMode="numeric"
                value={storageGb}
                onChange={(e) => setStorageGb(restrictDigits(e.target.value, 5))}
              />
              <Input
                label="Subscription Price (₹ / month)"
                type="text"
                inputMode="numeric"
                value={customPrice}
                disabled={subscriptionPlan !== 'CUSTOM'}
                onChange={(e) => setCustomPrice(restrictDigits(e.target.value, 7))}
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
              <div>
                <span className="text-text-muted">Primary Contact:</span>
                <div className="font-semibold">{contactPerson} &middot; {contactPhone} &middot; {contactEmail}</div>
              </div>
              <div>
                <span className="text-text-muted">Registered Address:</span>
                <div className="font-semibold">{[address, city, state, postalCode, country].filter(Boolean).join(', ')}</div>
              </div>
              <div>
                <span className="text-text-muted">Hospital &amp; Branches:</span>
                <div className="font-semibold">
                  {hospitalName} &middot; {branches.map((b) => `${b.name} (${b.code}${b.city ? `, ${b.city}` : ''})`).join('; ')}
                </div>
              </div>
              <div>
                <span className="text-text-muted">{smallClinic ? 'Doctor (also admin):' : 'Hospital Admin:'}</span>
                <div className="font-semibold">{adminFirstName} {adminLastName} ({adminEmail})</div>
              </div>
              {smallClinic && (
                <div>
                  <span className="text-text-muted">Front Desk:</span>
                  <div className="font-semibold">{frontDeskFirstName} {frontDeskLastName} ({frontDeskEmail})</div>
                </div>
              )}
              <div>
                <span className="text-text-muted">License Validity &amp; Limits:</span>
                <div className="font-semibold">
                  {licenseStartDate} &rarr; {licenseExpiryDate} ({gracePeriodDays}d grace) &middot; {maxUsers || 100} users, {maxBeds || 0} beds, {maxHospitals || 1} hospital(s), {maxBranches || 1} branch(es) (incl. main)
                </div>
              </div>
              <div><span className="text-text-muted">Activation:</span> <div className="font-semibold">{activateImmediately ? 'ACTIVE immediately' : 'INACTIVE (staged)'}</div></div>
              <div className="sm:col-span-2">
                <span className="text-text-muted">
                  Resolved Modules ({resolvedModules.all.filter((m) => m !== 'foundation').length} selected + Core Foundation always included):
                </span>
                <div className="flex flex-wrap gap-1 mt-1">
                  {resolvedModules.all.map((m) => (
                    <Badge key={m} variant={m === 'foundation' ? 'neutral' : 'outline'} size="sm">
                      {m === 'foundation' ? 'foundation (always on)' : m}
                    </Badge>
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
            <Button type="button" data-primary-action="true" variant="primary" onClick={handleNext}>
              Next
              <ArrowRight className="w-4 h-4 ml-1.5" />
            </Button>
          ) : (
            <Button type="button" data-primary-action="true" variant="primary" isLoading={submitting} onClick={handleSubmit}>
              Confirm &amp; Provision Customer
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
