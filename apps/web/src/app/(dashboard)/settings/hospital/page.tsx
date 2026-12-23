'use client';
import { VitalsWorkflowPanel } from '@/components/vitals/VitalsWorkflowPanel';

import React, { useState, useEffect, useMemo } from 'react';
import Link from 'next/link';
import {
  Building2,
  Receipt,
  Heart,
  ListOrdered,
  Layers,
  Save,
  CheckCircle2,
  ArrowRight,
  ShieldCheck,
  Upload,
  ExternalLink,
  Clock,
} from 'lucide-react';
import { Button, Input, Select, Badge } from '@enterprise-hms/ui';
import { authApi, settingsApi, enterpriseApi, hospitalsApi } from '@/lib/api';
import { notifyHospitalProfileChanged } from '@/lib/hospitalProfile';
import { BUILD_INFO } from '@/lib/buildInfo';
import {
  validateOrgName,
  validatePersonName,
  validateIndianMobile,
  validateEmail,
  validatePinCode,
  validateGstin,
  validatePan,
  validateIfsc,
  validateBankAccount,
  validateFreeText,
  validatePercentage,
  validateMoney,
  validateEstablishedYear,
  focusFirstInvalidField,
} from '@/lib/validation';

function SettingsSection({
  id,
  title,
  description,
  icon,
  keys,
  savedSection,
  savingSection,
  onSave,
  children,
}: {
  id: string;
  title: string;
  description: string;
  icon: React.ReactNode;
  keys: string[];
  savedSection: string | null;
  savingSection: string | null;
  onSave: (section: string, keys: string[]) => void;
  children: React.ReactNode;
}) {
  return (
    <div className="bg-surface border border-border rounded-xl shadow-sm p-6 space-y-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-base font-bold text-text flex items-center gap-2">
            {icon}
            {title}
          </h2>
          <p className="text-xs text-text-muted mt-1">{description}</p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {savedSection === id && (
            <span className="flex items-center gap-1 text-xs font-medium text-stable">
              <CheckCircle2 className="w-4 h-4" /> Saved
            </span>
          )}
          <Button
            size="sm"
            onClick={() => onSave(id, keys)}
            isLoading={savingSection === id}
          >
            <Save className="w-3.5 h-3.5 mr-1" />
            Save
          </Button>
        </div>
      </div>
      {children}
    </div>
  );
}

export default function HospitalSettingsPage() {
  const [values, setValues] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [savingSection, setSavingSection] = useState<string | null>(null);
  const [savedSection, setSavedSection] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [legalError, setLegalError] = useState<string | null>(null);
  const [presets, setPresets] = useState<any[]>([]);
  const [modules, setModules] = useState<any[]>([]);
  const [applyingPreset, setApplyingPreset] = useState<string | null>(null);
  const [isPlatformTenant, setIsPlatformTenant] = useState(false);

  const [legal, setLegal] = useState<any>({});
  const [touchedLegal, setTouchedLegal] = useState<Record<string, boolean>>({});
  const [savingLegal, setSavingLegal] = useState(false);
  const [uploadingDoc, setUploadingDoc] = useState<'reg' | 'gst' | null>(null);
  const [regDocName, setRegDocName] = useState<string | null>(null);
  const [gstDocName, setGstDocName] = useState<string | null>(null);

  const [touchedProfile, setTouchedProfile] = useState<Record<string, boolean>>({});
  const [touchedBilling, setTouchedBilling] = useState<Record<string, boolean>>({});

  const loadAll = async () => {
    setLoading(true);
    try {
      const meRes = await authApi.getMe().catch(() => null);
      const perms: string[] = meRes?.data?.permissions || [];
      const canReadEnterpriseModules =
        meRes?.data?.isPlatformTenant === true ||
        perms.includes('*') ||
        perms.includes('enterprise.modules.read');
      const [settingsRes, modulesRes, hospRes] = await Promise.all([
        settingsApi.getSettings('hospital').catch((err: any) => {
          setError(err?.message || 'Failed to load hospital settings');
          return null;
        }),
        canReadEnterpriseModules ? enterpriseApi.getModules().catch(() => null) : Promise.resolve(null),
        hospitalsApi.getCurrent().catch(() => null),
      ]);
      setIsPlatformTenant(meRes?.data?.isPlatformTenant === true);
      if (settingsRes?.data?.values) setValues(settingsRes.data.values);
      if (modulesRes?.data) {
        setPresets(modulesRes.data.presets || []);
        setModules(modulesRes.data.modules || []);
      }
      if (hospRes?.data) {
        const h = hospRes.data;
        setLegal({
          legalEntityName: h.legalEntityName || h.legalName || h.name || '',
          registrationNumber: h.registrationNumber || '',
          gstNotApplicable: Boolean(h.gstNotApplicable),
          gstNotApplicableReason: h.gstNotApplicableReason || '',
          gstin: h.gstin || '',
          pan: h.pan || '',
          drugLicenseNumber: h.drugLicenseNumber || '',
          labRegistrationNumber: h.labRegistrationNumber || '',
          nabhAccreditation: h.nabhAccreditation || '',
          establishedYear: h.establishedYear ? String(h.establishedYear) : '',
          address: h.address || '',
          area: h.area || '',
          city: h.city || '',
          district: h.district || '',
          state: h.state || '',
          postalCode: h.postalCode || '',
          phone: h.phone || '',
          email: h.email || '',
          authorizedPersonName: h.authorizedPersonName || '',
          authorizedPersonDesignation: h.authorizedPersonDesignation || '',
          authorizedPersonMobile: h.authorizedPersonMobile || '',
          authorizedPersonEmail: h.authorizedPersonEmail || '',
          bankAccountHolder: h.bankAccountHolder || '',
          bankAccountNumber: h.bankAccountNumber || '',
          bankIfsc: h.bankIfsc || '',
          registrationDocKey: h.registrationDocKey || null,
          gstDocKey: h.gstDocKey || null,
          verificationStatus: h.verificationStatus || 'PENDING',
          verificationNote: h.verificationNote || '',
        });
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  useEffect(() => {
    if (!savedSection) return;
    const timer = setTimeout(() => setSavedSection(null), 4000);
    return () => clearTimeout(timer);
  }, [savedSection]);

  const set = (key: string, value: string) => {
    if (savedSection) setSavedSection(null);
    setValues((prev) => ({ ...prev, [key]: value }));
  };

  const profilePhoneErr = values['hospital.phone']
    ? validateIndianMobile(values['hospital.phone'], 'Hospital phone')
    : null;
  const profileEmailErr = values['hospital.email']
    ? validateEmail(values['hospital.email'], false, 'Hospital email')
    : null;
  const gstPercentErr =
    values['billing.gstPercent'] !== undefined && values['billing.gstPercent'] !== ''
      ? validatePercentage(values['billing.gstPercent'], false, 'GST %')
      : null;
  const consultFeeErr =
    values['billing.consultationFee'] !== undefined && values['billing.consultationFee'] !== ''
      ? validateMoney(values['billing.consultationFee'], false, 'Consultation fee')
      : null;

  const legalFieldErrors = useMemo(() => {
    const errs: Record<string, string | null> = {};
    errs.legalEntityName = validateOrgName(legal.legalEntityName || '', 'Legal entity name');
    errs.registrationNumber = validateFreeText(legal.registrationNumber || '', {
      min: 2,
      max: 80,
      required: true,
      label: 'Registration number',
    });
    if (legal.gstNotApplicable) {
      errs.gstNotApplicableReason = validateFreeText(legal.gstNotApplicableReason || '', {
        min: 5,
        max: 200,
        required: true,
        label: 'GST exemption reason',
      });
    } else {
      errs.gstin = validateGstin(legal.gstin || '', true);
    }
    errs.pan = validatePan(legal.pan || '', true);
    errs.establishedYear = validateEstablishedYear(legal.establishedYear || '', false);
    errs.address = validateFreeText(legal.address || '', {
      min: 10,
      max: 300,
      required: true,
      label: 'Street address',
    });
    errs.area = validateFreeText(legal.area || '', { min: 2, max: 120, required: true, label: 'Area' });
    errs.city = validateFreeText(legal.city || '', { min: 2, max: 80, required: true, label: 'City' });
    errs.district = validateFreeText(legal.district || '', {
      min: 2,
      max: 80,
      required: true,
      label: 'District',
    });
    errs.state = validateFreeText(legal.state || '', { min: 2, max: 80, required: true, label: 'State' });
    errs.postalCode = validatePinCode(legal.postalCode || '', true);
    errs.phone = validateIndianMobile(legal.phone || '', 'Official phone');
    errs.email = validateEmail(legal.email || '', true, 'Official email');
    errs.authorizedPersonName = validatePersonName(
      legal.authorizedPersonName || '',
      'Authorized person name'
    );
    errs.authorizedPersonDesignation = validateFreeText(legal.authorizedPersonDesignation || '', {
      min: 2,
      max: 80,
      required: true,
      label: 'Designation',
    });
    errs.authorizedPersonMobile = validateIndianMobile(
      legal.authorizedPersonMobile || '',
      'Authorized person mobile'
    );
    errs.authorizedPersonEmail = validateEmail(
      legal.authorizedPersonEmail || '',
      true,
      'Authorized person email'
    );

    const hasAnyBank = Boolean(
      legal.bankAccountHolder || legal.bankAccountNumber || legal.bankIfsc
    );
    if (hasAnyBank) {
      errs.bankAccountHolder = validatePersonName(legal.bankAccountHolder || '', 'Account holder name');
      errs.bankAccountNumber = validateBankAccount(legal.bankAccountNumber || '', true);
      errs.bankIfsc = validateIfsc(legal.bankIfsc || '', true);
    }

    return errs;
  }, [legal]);

  const markLegalTouched = (field: string) =>
    setTouchedLegal((prev) => (prev[field] ? prev : { ...prev, [field]: true }));

  const showLegalErr = (field: string): string | undefined =>
    touchedLegal[field] ? legalFieldErrors[field] || undefined : undefined;

  const setLegalField = (field: string, value: any) => {
    markLegalTouched(field);
    setLegal((p: any) => ({ ...p, [field]: value }));
  };

  const handleLegalDocUpload = async (kind: 'reg' | 'gst', file?: File | null) => {
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      setLegalError('Document must be 10 MB or smaller (PDF, JPG, or PNG).');
      return;
    }
    try {
      setUploadingDoc(kind);
      setLegalError(null);
      const res = await hospitalsApi.uploadLegalDoc(file);
      if (kind === 'reg') {
        setLegal((p: any) => ({ ...p, registrationDocKey: res.data.fileKey }));
        setRegDocName(res.data.fileName);
      } else {
        setLegal((p: any) => ({ ...p, gstDocKey: res.data.fileKey }));
        setGstDocName(res.data.fileName);
      }
    } catch (err: any) {
      setLegalError(err.message || 'Document upload failed');
    } finally {
      setUploadingDoc(null);
    }
  };

  const handleOpenLegalDoc = async (fileKey: string) => {
    try {
      const url = await enterpriseApi.fetchLegalDocObjectUrl(fileKey);
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (err: any) {
      setLegalError(err.message || 'Could not open uploaded document');
    }
  };

  const saveSection = async (section: string, keys: string[]) => {
    setSavingSection(section);
    setSavedSection(null);
    setError(null);
    try {
      if (section === 'profile') {
        setTouchedProfile({ phone: true, email: true });
        if (profilePhoneErr) throw new Error(profilePhoneErr);
        if (profileEmailErr) throw new Error(profileEmailErr);
      }
      if (section === 'billing') {
        setTouchedBilling({ gstPercent: true, consultationFee: true });
        if (gstPercentErr) throw new Error(gstPercentErr);
        if (consultFeeErr) throw new Error(consultFeeErr);
      }
      const payload: Record<string, string> = {};
      for (const k of keys) payload[k] = values[k] || '';
      await settingsApi.updateSettings(payload, 'hospital');
      notifyHospitalProfileChanged();
      setSavedSection(section);
    } catch (err: any) {
      setError(
        err.message ||
          'Could not save. You may not have permission to change hospital settings.'
      );
    } finally {
      setSavingSection(null);
    }
  };

  const saveLegalDetails = async () => {
    setSavedSection(null);
    setError(null);
    setLegalError(null);

    const allTouched: Record<string, boolean> = {};
    Object.keys(legalFieldErrors).forEach((k) => {
      allTouched[k] = true;
    });
    setTouchedLegal(allTouched);

    const firstErr = Object.values(legalFieldErrors).find(Boolean);
    if (firstErr) {
      focusFirstInvalidField(legalFieldErrors);
      setLegalError(firstErr);
      return;
    }

    setSavingLegal(true);
    try {
      const res = await hospitalsApi.updateLegal({
        ...legal,
        gstin: legal.gstNotApplicable ? '' : (legal.gstin || '').trim().toUpperCase(),
        pan: (legal.pan || '').trim().toUpperCase(),
        bankIfsc: (legal.bankIfsc || '').trim().toUpperCase(),
        establishedYear: legal.establishedYear ? Number(legal.establishedYear) : undefined,
      });
      notifyHospitalProfileChanged();
      if (res?.data) {
        setLegal((prev: any) => ({
          ...prev,
          verificationStatus: res.data.verificationStatus || prev.verificationStatus,
          verificationNote: res.data.verificationNote || '',
        }));
      }
      setSavedSection('legal');
    } catch (err: any) {
      const detailMsg =
        Array.isArray(err?.details) && err.details.length > 0
          ? err.details.map((d: any) => `${d.field ? `${d.field}: ` : ''}${d.message}`).join(' · ')
          : null;
      setLegalError(detailMsg || err.message || 'Could not update legal details');
    } finally {
      setSavingLegal(false);
    }
  };

  const applyPreset = async (presetId: string) => {
    setApplyingPreset(presetId);
    setError(null);
    try {
      await enterpriseApi.applyPreset(presetId);
      await loadAll();
      setSavedSection('modules');
    } catch (err: any) {
      setError(err.message || 'Could not apply the edition preset.');
    } finally {
      setApplyingPreset(null);
    }
  };

  const enabledCount = modules.filter((m) => m.enabled).length;

  if (loading) {
    return (
      <div className="p-8 text-center text-text-muted text-sm">
        Loading hospital settings…
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h1 className="text-2xl font-bold text-text tracking-tight flex items-center gap-2">
          <Building2 className="w-6 h-6 text-info" />
          Hospital Settings
        </h1>
        <p className="text-text-muted mt-1">
          Customize the system for this hospital — name, billing, patient
          experience, tokens and modules. Changes apply immediately.
        </p>
        <div className="mt-2 inline-flex flex-wrap items-center gap-2 px-2.5 py-1 rounded-md bg-surface-subtle border border-border text-xs font-mono text-text-muted" data-testid="settings-build-version">
          <span>Release: <strong className="text-text">{BUILD_INFO.displayVersion}</strong></span>
          {BUILD_INFO.formattedBuildDate && (
            <span>· Deployed {BUILD_INFO.formattedBuildDate}</span>
          )}
        </div>
      </div>

      {error && (
        <p role="alert" className="p-3 rounded-xl bg-critical-bg text-critical-text border border-critical-border text-sm">
          {error}
        </p>
      )}

      {/* Hospital profile */}
      <SettingsSection
        savedSection={savedSection}
        savingSection={savingSection}
        onSave={saveSection}
        id="profile"
        title="Hospital Profile"
        description="Shown on the TV queue display, feedback page and patient messages."
        icon={<Building2 className="w-5 h-5 text-info" />}
        keys={[
          'hospital.displayName',
          'hospital.tagline',
          'hospital.phone',
          'hospital.email',
          'hospital.address',
          'hospital.brandColor',
        ]}
      >
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <Input
            label="Hospital Display Name"
            placeholder="e.g. Sri Care Hospital"
            value={values['hospital.displayName'] || ''}
            onChange={(e) => set('hospital.displayName', e.target.value)}
          />
          <Input
            label="Tagline"
            placeholder="e.g. Care with compassion"
            value={values['hospital.tagline'] || ''}
            onChange={(e) => set('hospital.tagline', e.target.value)}
          />
          <Input
            label="Phone"
            placeholder="e.g. 9876543210"
            value={values['hospital.phone'] || ''}
            onChange={(e) => {
              setTouchedProfile((p) => ({ ...p, phone: true }));
              set('hospital.phone', e.target.value);
            }}
            onBlur={() => setTouchedProfile((p) => ({ ...p, phone: true }))}
            error={touchedProfile.phone ? profilePhoneErr || undefined : undefined}
          />
          <Input
            label="Email"
            placeholder="e.g. care@hospital.in"
            value={values['hospital.email'] || ''}
            onChange={(e) => {
              setTouchedProfile((p) => ({ ...p, email: true }));
              set('hospital.email', e.target.value);
            }}
            onBlur={() => setTouchedProfile((p) => ({ ...p, email: true }))}
            error={touchedProfile.email ? profileEmailErr || undefined : undefined}
          />
          <div className="md:col-span-2">
            <Input
              label="Address"
              placeholder="Full hospital address"
              value={values['hospital.address'] || ''}
              onChange={(e) => set('hospital.address', e.target.value)}
            />
          </div>
          <div>
            <Select
              label="Brand Theme Accent"
              value={values['hospital.brandColor'] || ''}
              onChange={(e) => set('hospital.brandColor', e.target.value)}
              options={[
                { value: '', label: 'Default Atriowings Blue' },
                { value: 'emerald', label: 'Clinical Emerald' },
                { value: 'indigo', label: 'Enterprise Indigo' },
                { value: 'slate', label: 'Neutral Slate' },
              ]}
            />
          </div>
        </div>
      </SettingsSection>

      {/* Billing */}
      <SettingsSection
        savedSection={savedSection}
        savingSection={savingSection}
        onSave={saveSection}
        id="billing"
        title="Billing Defaults"
        description="Default values used when creating bills for this hospital."
        icon={<Receipt className="w-5 h-5 text-info" />}
        keys={['billing.gstPercent', 'billing.consultationFee', 'billing.footerText']}
      >
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <Input
            label="GST %"
            placeholder="e.g. 5"
            value={values['billing.gstPercent'] || ''}
            onChange={(e) => {
              setTouchedBilling((p) => ({ ...p, gstPercent: true }));
              set('billing.gstPercent', e.target.value);
            }}
            onBlur={() => setTouchedBilling((p) => ({ ...p, gstPercent: true }))}
            error={touchedBilling.gstPercent ? gstPercentErr || undefined : undefined}
          />
          <Input
            label="Default Consultation Fee (₹)"
            placeholder="e.g. 300"
            value={values['billing.consultationFee'] || ''}
            onChange={(e) => {
              setTouchedBilling((p) => ({ ...p, consultationFee: true }));
              set('billing.consultationFee', e.target.value);
            }}
            onBlur={() => setTouchedBilling((p) => ({ ...p, consultationFee: true }))}
            error={touchedBilling.consultationFee ? consultFeeErr || undefined : undefined}
          />
          <div className="md:col-span-2">
            <Input
              label="Bill Footer Text"
              placeholder="e.g. Thank you for choosing us. Get well soon!"
              value={values['billing.footerText'] || ''}
              onChange={(e) => set('billing.footerText', e.target.value)}
            />
          </div>
        </div>
      </SettingsSection>

      {/* OPD & Doctor Schedule Defaults */}
      <SettingsSection
        savedSection={savedSection}
        savingSection={savingSection}
        onSave={saveSection}
        id="opd-schedule"
        title="OPD &amp; Doctor Schedule Settings"
        description="Default working hours, slot duration, slot capacity, lunch break, and scheduled leave/holiday dates."
        icon={<Clock className="w-5 h-5 text-info" />}
        keys={[
          'opd.startTime',
          'opd.endTime',
          'opd.slotMinutes',
          'opd.maxOverbooking',
          'opd.breakStart',
          'opd.breakEnd',
          'opd.leaveDates',
        ]}
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
          <Input
            label="OPD Start Time (HH:MM)"
            type="time"
            value={values['opd.startTime'] || '09:00'}
            onChange={(e) => set('opd.startTime', e.target.value)}
          />
          <Input
            label="OPD End Time (HH:MM)"
            type="time"
            value={values['opd.endTime'] || '17:00'}
            onChange={(e) => set('opd.endTime', e.target.value)}
          />
          <Select
            label="Slot Duration"
            value={values['opd.slotMinutes'] || '15'}
            onChange={(e) => set('opd.slotMinutes', e.target.value)}
            options={[
              { value: '10', label: '10 minutes' },
              { value: '15', label: '15 minutes' },
              { value: '20', label: '20 minutes' },
              { value: '30', label: '30 minutes' },
              { value: '45', label: '45 minutes' },
              { value: '60', label: '60 minutes' },
            ]}
          />
          <Input
            label="Extra Overbooking Capacity / Slot"
            type="number"
            min="0"
            max="10"
            placeholder="0 = 1 patient per slot"
            value={values['opd.maxOverbooking'] ?? '0'}
            onChange={(e) => set('opd.maxOverbooking', e.target.value)}
          />
          <Input
            label="Break Start (Optional)"
            type="time"
            value={values['opd.breakStart'] || ''}
            onChange={(e) => set('opd.breakStart', e.target.value)}
          />
          <Input
            label="Break End (Optional)"
            type="time"
            value={values['opd.breakEnd'] || ''}
            onChange={(e) => set('opd.breakEnd', e.target.value)}
          />
          <div className="sm:col-span-2 md:col-span-3">
            <Input
              label="OPD Leave / Holiday Dates (YYYY-MM-DD, comma-separated)"
              placeholder="e.g. 2026-12-25, 2027-01-01"
              value={values['opd.leaveDates'] || ''}
              onChange={(e) => set('opd.leaveDates', e.target.value)}
            />
          </div>
        </div>
      </SettingsSection>

      {/* Patient experience */}
      <SettingsSection
        savedSection={savedSection}
        savingSection={savingSection}
        onSave={saveSection}
        id="experience"
        title="Patient Experience"
        description="Happy patients (4-5 stars) are invited to review you on Google after feedback."
        icon={<Heart className="w-5 h-5 text-info" />}
        keys={['feedback.googleReviewUrl']}
      >
        <Input
          label="Google Review Link"
          placeholder="https://g.page/r/your-hospital/review"
          value={values['feedback.googleReviewUrl'] || ''}
          onChange={(e) => set('feedback.googleReviewUrl', e.target.value)}
        />
        <p className="text-xs text-text-muted">
          Get this link from your Google Business Profile → &ldquo;Ask for reviews&rdquo;.
          Staff send the feedback link to patients on WhatsApp from the
          consultation screen.
        </p>
      </SettingsSection>

      {/* Queue tokens */}
      <SettingsSection
        savedSection={savedSection}
        savingSection={savingSection}
        onSave={saveSection}
        id="queue"
        title="Queue & Tokens"
        description="Token style shown on the waiting-room TV display. Applies to new tokens."
        icon={<ListOrdered className="w-5 h-5 text-info" />}
        keys={['queue.tokenPrefix']}
      >
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <Input
            label="Token Prefix"
            placeholder="e.g. A- or OPD-"
            value={values['queue.tokenPrefix'] || ''}
            onChange={(e) => set('queue.tokenPrefix', e.target.value)}
          />
          <div className="flex items-end pb-1">
            <p className="text-sm text-text-muted">
              Preview:{' '}
              <span className="font-bold text-text">
                {values['queue.tokenPrefix'] || 'T-'}001
              </span>
            </p>
          </div>
        </div>
      </SettingsSection>

      {/* Modules & edition (vendor / platform tenant only) */}
      {isPlatformTenant && (
        <div className="bg-surface border border-border rounded-xl shadow-sm p-6 space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-base font-bold text-text flex items-center gap-2">
                <Layers className="w-5 h-5 text-info" />
                Modules &amp; Edition
              </h2>
              <p className="text-xs text-text-muted mt-1">
                Pick an edition that matches this hospital — a small clinic needs
                fewer modules than a full hospital. {enabledCount} modules
                currently enabled.
              </p>
            </div>
            {savedSection === 'modules' && (
              <span className="flex items-center gap-1 text-xs font-medium text-stable shrink-0">
                <CheckCircle2 className="w-4 h-4" /> Applied
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {presets.map((preset) => (
              <div
                key={preset.id}
                className="p-4 rounded-xl border border-border bg-surface-subtle space-y-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-text text-sm">{preset.name}</span>
                  <Badge variant="neutral" size="sm">
                    {(preset.modules || []).length} modules
                  </Badge>
                </div>
                <p className="text-xs text-text-muted">{preset.description}</p>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => applyPreset(preset.id)}
                  isLoading={applyingPreset === preset.id}
                >
                  Apply this edition
                </Button>
              </div>
            ))}
          </div>

          <Link
            href="/platform/modules"
            className="inline-flex items-center gap-1.5 text-sm font-semibold text-info hover:underline"
          >
            Fine-tune individual modules in Module Manager
            <ArrowRight className="w-4 h-4" />
          </Link>
        </div>
      )}

      {/* Legal & Official Registration Details */}
      <div className="bg-surface border border-border rounded-xl shadow-sm p-6 space-y-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-base font-bold text-text flex items-center gap-2">
              <ShieldCheck className="w-5 h-5 text-info" />
              Legal &amp; Official Registration
              <Badge
                variant={
                  legal.verificationStatus === 'VERIFIED'
                    ? 'stable'
                    : legal.verificationStatus === 'REJECTED'
                    ? 'critical'
                    : 'warning'
                }
                size="sm"
              >
                {legal.verificationStatus || 'PENDING'}
              </Badge>
            </h2>
            <p className="text-xs text-text-muted mt-1">
              Changing GSTIN, PAN, or Registration Number resets verification status to PENDING for provider review.
              {legal.verificationNote ? ` Note: ${legal.verificationNote}` : ''}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {savedSection === 'legal' && (
              <span className="flex items-center gap-1 text-xs font-medium text-stable">
                <CheckCircle2 className="w-4 h-4" /> Saved
              </span>
            )}
            <Button size="sm" onClick={saveLegalDetails} isLoading={savingLegal}>
              <Save className="w-3.5 h-3.5 mr-1" />
              Save Legal Details
            </Button>
          </div>
        </div>

        {legalError && (
          <p role="alert" className="p-3 rounded-xl bg-critical-bg text-critical-text border border-critical-border text-sm">
            {legalError}
          </p>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <Input
            data-field="legalEntityName"
            label="Registered Legal Entity Name *"
            value={legal.legalEntityName || ''}
            onChange={(e) => setLegalField('legalEntityName', e.target.value)}
            onBlur={() => markLegalTouched('legalEntityName')}
            error={showLegalErr('legalEntityName')}
          />
          <Input
            data-field="registrationNumber"
            label="Clinical Establishment Reg. No. *"
            value={legal.registrationNumber || ''}
            onChange={(e) => setLegalField('registrationNumber', e.target.value)}
            onBlur={() => markLegalTouched('registrationNumber')}
            error={showLegalErr('registrationNumber')}
          />
          <Input
            data-field="pan"
            label="PAN (10 chars) *"
            maxLength={10}
            className="font-mono uppercase"
            value={legal.pan || ''}
            onChange={(e) => setLegalField('pan', e.target.value.toUpperCase())}
            onBlur={() => markLegalTouched('pan')}
            error={showLegalErr('pan')}
          />
          <div>
            <label className="flex items-center gap-2 text-xs font-medium text-text mb-1.5">
              <input
                type="checkbox"
                checked={Boolean(legal.gstNotApplicable)}
                onChange={(e) => setLegalField('gstNotApplicable', e.target.checked)}
              />
              GST not applicable
            </label>
            {legal.gstNotApplicable ? (
              <Input
                data-field="gstNotApplicableReason"
                label="GST Exemption Reason *"
                value={legal.gstNotApplicableReason || ''}
                onChange={(e) => setLegalField('gstNotApplicableReason', e.target.value)}
                onBlur={() => markLegalTouched('gstNotApplicableReason')}
                error={showLegalErr('gstNotApplicableReason')}
              />
            ) : (
              <Input
                data-field="gstin"
                label="GSTIN (15 chars) *"
                maxLength={15}
                className="font-mono uppercase"
                value={legal.gstin || ''}
                onChange={(e) => setLegalField('gstin', e.target.value.toUpperCase())}
                onBlur={() => markLegalTouched('gstin')}
                error={showLegalErr('gstin')}
              />
            )}
          </div>
          <Input
            label="Drug License Number"
            value={legal.drugLicenseNumber || ''}
            onChange={(e) => setLegalField('drugLicenseNumber', e.target.value)}
          />
          <Input
            label="Lab Registration Number"
            value={legal.labRegistrationNumber || ''}
            onChange={(e) => setLegalField('labRegistrationNumber', e.target.value)}
          />
          <Input
            data-field="establishedYear"
            label="Established Year"
            inputMode="numeric"
            maxLength={4}
            placeholder="e.g. 2015"
            value={legal.establishedYear || ''}
            onChange={(e) => setLegalField('establishedYear', e.target.value)}
            onBlur={() => markLegalTouched('establishedYear')}
            error={showLegalErr('establishedYear')}
          />
          <Input
            label="NABH Accreditation"
            value={legal.nabhAccreditation || ''}
            onChange={(e) => setLegalField('nabhAccreditation', e.target.value)}
          />
          <Input
            data-field="address"
            label="Street / Door Address *"
            value={legal.address || ''}
            onChange={(e) => setLegalField('address', e.target.value)}
            onBlur={() => markLegalTouched('address')}
            error={showLegalErr('address')}
          />
          <Input
            data-field="area"
            label="Area / Locality *"
            value={legal.area || ''}
            onChange={(e) => setLegalField('area', e.target.value)}
            onBlur={() => markLegalTouched('area')}
            error={showLegalErr('area')}
          />
          <Input
            data-field="city"
            label="City *"
            value={legal.city || ''}
            onChange={(e) => setLegalField('city', e.target.value)}
            onBlur={() => markLegalTouched('city')}
            error={showLegalErr('city')}
          />
          <Input
            data-field="district"
            label="District *"
            value={legal.district || ''}
            onChange={(e) => setLegalField('district', e.target.value)}
            onBlur={() => markLegalTouched('district')}
            error={showLegalErr('district')}
          />
          <Input
            data-field="state"
            label="State *"
            value={legal.state || ''}
            onChange={(e) => setLegalField('state', e.target.value)}
            onBlur={() => markLegalTouched('state')}
            error={showLegalErr('state')}
          />
          <Input
            data-field="postalCode"
            label="PIN Code (6 digits) *"
            inputMode="numeric"
            maxLength={6}
            value={legal.postalCode || ''}
            onChange={(e) => setLegalField('postalCode', e.target.value)}
            onBlur={() => markLegalTouched('postalCode')}
            error={showLegalErr('postalCode')}
          />
          <Input
            data-field="phone"
            label="Official Phone (10 digits) *"
            inputMode="tel"
            maxLength={14}
            value={legal.phone || ''}
            onChange={(e) => setLegalField('phone', e.target.value)}
            onBlur={() => markLegalTouched('phone')}
            error={showLegalErr('phone')}
          />
          <Input
            data-field="email"
            label="Official Email *"
            type="email"
            value={legal.email || ''}
            onChange={(e) => setLegalField('email', e.target.value)}
            onBlur={() => markLegalTouched('email')}
            error={showLegalErr('email')}
          />
          <Input
            data-field="authorizedPersonName"
            label="Authorized Person Name *"
            value={legal.authorizedPersonName || ''}
            onChange={(e) => setLegalField('authorizedPersonName', e.target.value)}
            onBlur={() => markLegalTouched('authorizedPersonName')}
            error={showLegalErr('authorizedPersonName')}
          />
          <Input
            data-field="authorizedPersonDesignation"
            label="Authorized Person Designation *"
            value={legal.authorizedPersonDesignation || ''}
            onChange={(e) => setLegalField('authorizedPersonDesignation', e.target.value)}
            onBlur={() => markLegalTouched('authorizedPersonDesignation')}
            error={showLegalErr('authorizedPersonDesignation')}
          />
          <Input
            data-field="authorizedPersonMobile"
            label="Authorized Person Mobile *"
            inputMode="tel"
            maxLength={14}
            value={legal.authorizedPersonMobile || ''}
            onChange={(e) => setLegalField('authorizedPersonMobile', e.target.value)}
            onBlur={() => markLegalTouched('authorizedPersonMobile')}
            error={showLegalErr('authorizedPersonMobile')}
          />
          <Input
            data-field="authorizedPersonEmail"
            label="Authorized Person Email *"
            type="email"
            value={legal.authorizedPersonEmail || ''}
            onChange={(e) => setLegalField('authorizedPersonEmail', e.target.value)}
            onBlur={() => markLegalTouched('authorizedPersonEmail')}
            error={showLegalErr('authorizedPersonEmail')}
          />
          <Input
            data-field="bankAccountHolder"
            label="Bank Account Holder (Optional)"
            value={legal.bankAccountHolder || ''}
            onChange={(e) => setLegalField('bankAccountHolder', e.target.value)}
            onBlur={() => markLegalTouched('bankAccountHolder')}
            error={showLegalErr('bankAccountHolder')}
          />
          <Input
            data-field="bankAccountNumber"
            label="Bank Account Number (Optional)"
            inputMode="numeric"
            maxLength={18}
            value={legal.bankAccountNumber || ''}
            onChange={(e) => setLegalField('bankAccountNumber', e.target.value)}
            onBlur={() => markLegalTouched('bankAccountNumber')}
            error={showLegalErr('bankAccountNumber')}
          />
          <Input
            data-field="bankIfsc"
            label="Bank IFSC Code (Optional)"
            maxLength={11}
            className="font-mono uppercase"
            value={legal.bankIfsc || ''}
            onChange={(e) => setLegalField('bankIfsc', e.target.value.toUpperCase())}
            onBlur={() => markLegalTouched('bankIfsc')}
            error={showLegalErr('bankIfsc')}
          />
        </div>

        {/* Legal Document Uploads */}
        <div className="pt-3 border-t border-border space-y-2">
          <div className="text-xs font-semibold uppercase tracking-wider text-text-muted">
            Supporting Certificates (PDF, JPG, or PNG — max 10 MB)
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="rounded-lg border border-dashed border-border p-3 space-y-2">
              <div className="text-xs font-medium text-text">Registration Certificate</div>
              <div className="flex items-center justify-between gap-2">
                <label className="inline-flex items-center gap-1.5 text-xs text-brand hover:underline cursor-pointer">
                  <Upload className="w-3.5 h-3.5" />
                  <span>
                    {uploadingDoc === 'reg'
                      ? 'Uploading...'
                      : regDocName || (legal.registrationDocKey ? 'Replace certificate' : 'Upload Registration Certificate')}
                  </span>
                  <input
                    type="file"
                    accept=".pdf,.jpg,.jpeg,.png"
                    className="hidden"
                    onChange={(e) => handleLegalDocUpload('reg', e.target.files?.[0])}
                  />
                </label>
                {legal.registrationDocKey && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => handleOpenLegalDoc(legal.registrationDocKey)}
                  >
                    <ExternalLink className="w-3 h-3 mr-1" />
                    View
                  </Button>
                )}
              </div>
            </div>

            {!legal.gstNotApplicable && (
              <div className="rounded-lg border border-dashed border-border p-3 space-y-2">
                <div className="text-xs font-medium text-text">GST Certificate</div>
                <div className="flex items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-1.5 text-xs text-brand hover:underline cursor-pointer">
                    <Upload className="w-3.5 h-3.5" />
                    <span>
                      {uploadingDoc === 'gst'
                        ? 'Uploading...'
                        : gstDocName || (legal.gstDocKey ? 'Replace certificate' : 'Upload GST Certificate')}
                    </span>
                    <input
                      type="file"
                      accept=".pdf,.jpg,.jpeg,.png"
                      className="hidden"
                      onChange={(e) => handleLegalDocUpload('gst', e.target.files?.[0])}
                    />
                  </label>
                  {legal.gstDocKey && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => handleOpenLegalDoc(legal.gstDocKey)}
                    >
                      <ExternalLink className="w-3 h-3 mr-1" />
                      View
                    </Button>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
      <div className="mt-6">
        <VitalsWorkflowPanel mode="ADMIN" />
      </div>
    </div>
  );
}
