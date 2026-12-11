'use client';

import React, { useEffect, useState } from 'react';
import { ShieldCheck, Calendar, FileText, IndianRupee, LogOut } from 'lucide-react';
import { patientPortalApi } from '@/lib/api';
import { Button, Badge, Input, Select } from '@enterprise-hms/ui';

interface HospitalBranch {
  id: string;
  name: string;
  code: string;
}

export default function PatientPortalPage() {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [portalToken, setPortalToken] = useState<string | null>(null);
  const [dashboard, setDashboard] = useState<any | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [tenantCode, setTenantCode] = useState('');
  const [hospitalName, setHospitalName] = useState<string | null>(null);
  const [branches, setBranches] = useState<HospitalBranch[]>([]);
  const [branchId, setBranchId] = useState('');

  const [identifier, setIdentifier] = useState('');
  const [fullName, setFullName] = useState('');
  const [mobile, setMobile] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  const [supportSubject, setSupportSubject] = useState('');
  const [supportDesc, setSupportDesc] = useState('');

  useEffect(() => {
    let cancelled = false;
    const params = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
    const urlCode = params?.get('hospital') || params?.get('tenant') || undefined;

    (async () => {
      try {
        const res = await patientPortalApi.getHospitalInfo(urlCode || undefined);
        if (cancelled) return;
        const resolvedCode = res.data?.tenantCode || '';
        const fetchedBranches: HospitalBranch[] = res.data?.branches || [];
        setTenantCode(resolvedCode);
        setHospitalName(res.data?.hospitalName || null);
        setBranches(fetchedBranches);
        if (fetchedBranches.length === 1) {
          setBranchId(fetchedBranches[0].id);
        }
      } catch {
        // Ignore if no default hospital is configured yet
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  const loadDashboard = async (token: string) => {
    const res = await patientPortalApi.getDashboard(token);
    setDashboard(res.data || null);
  };

  const handleAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      if (mode === 'register' && branches.length > 1 && !branchId) {
        setError('Please select a branch');
        setLoading(false);
        return;
      }
      const res =
        mode === 'register'
          ? await patientPortalApi.register({
              tenantCode: tenantCode.trim(),
              fullName: fullName.trim(),
              branchId: branchId || undefined,
              mobile: mobile.trim(),
              email: email.trim(),
              password,
            })
          : await patientPortalApi.login({
              tenantCode: tenantCode.trim(),
              identifier: identifier.trim(),
              password,
            });
      const token = res.data?.token;
      if (token) {
        setPortalToken(token);
        await loadDashboard(token);
      }
    } catch (err: any) {
      setError(err?.message || 'Authentication failed');
    } finally {
      setLoading(false);
    }
  };

  const handleSupport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!portalToken) return;
    try {
      await patientPortalApi.submitSupportRequest(portalToken, {
        category: 'GENERAL',
        subject: supportSubject,
        description: supportDesc,
      });
      setSupportSubject('');
      setSupportDesc('');
      setNotice('Support request submitted to hospital administration.');
    } catch (err: any) {
      setError(err?.message || 'Failed to submit support request');
    }
  };

  if (!portalToken || !dashboard) {
    return (
      <div className="min-h-screen bg-surface-subtle flex items-center justify-center p-4">
        <div className="bg-surface border border-border rounded-2xl max-w-md w-full p-6 shadow-sm space-y-5">
          <div className="flex items-center gap-2 text-brand">
            <ShieldCheck className="w-6 h-6" />
            <div>
              <h1 className="text-xl font-bold text-text">Patient Self-Service Portal</h1>
              {hospitalName && <p className="text-xs text-text-muted">{hospitalName}</p>}
            </div>
          </div>

          <div className="flex gap-2 border-b border-border pb-3">
            <Button
              size="sm"
              variant={mode === 'login' ? 'primary' : 'outline'}
              onClick={() => {
                setMode('login');
                setError(null);
              }}
            >
              Sign In
            </Button>
            <Button
              size="sm"
              variant={mode === 'register' ? 'primary' : 'outline'}
              onClick={() => {
                setMode('register');
                setError(null);
              }}
            >
              Create Account
            </Button>
          </div>

          {error && (
            <div className="p-3 rounded-lg bg-critical-bg text-critical-text text-xs font-medium">
              {error}
            </div>
          )}

          <form onSubmit={handleAuth} className="space-y-3">
            {mode === 'register' ? (
              <>
                <div>
                  <label className="block text-xs font-semibold text-text mb-1">Patient Name *</label>
                  <Input
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Enter your full name"
                    required
                  />
                </div>
                {branches.length > 1 && (
                  <Select
                    label="Select Branch *"
                    value={branchId}
                    onChange={(e) => setBranchId(e.target.value)}
                    options={[
                      { value: '', label: 'Choose a branch...' },
                      ...branches.map((b) => ({ value: b.id, label: b.name })),
                    ]}
                    required
                  />
                )}
                <div>
                  <label className="block text-xs font-semibold text-text mb-1">Mobile Number *</label>
                  <Input
                    type="tel"
                    value={mobile}
                    onChange={(e) => setMobile(e.target.value)}
                    placeholder="10-digit mobile number"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-text mb-1">Email *</label>
                  <Input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-text mb-1">Create Password *</label>
                  <Input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Minimum 8 characters"
                    minLength={8}
                    required
                  />
                </div>
              </>
            ) : (
              <>
                <div>
                  <label className="block text-xs font-semibold text-text mb-1">Email, Mobile, or MRN *</label>
                  <Input
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder="e.g. you@example.com or MRN-10001"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-text mb-1">Password *</label>
                  <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required />
                </div>
              </>
            )}

            <Button type="submit" className="w-full" disabled={loading}>
              {loading ? 'Please wait...' : mode === 'register' ? 'Create Account' : 'Sign In'}
            </Button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-surface-subtle p-6">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="flex items-center justify-between bg-surface border border-border rounded-xl p-5">
          <div>
            <h1 className="text-xl font-bold text-text">
              Welcome, {dashboard.patient?.firstName} {dashboard.patient?.lastName}
            </h1>
            <p className="text-xs text-text-muted font-mono">
              MRN: {dashboard.patient?.mrn} · Blood Group: {dashboard.patient?.bloodGroup || 'Not recorded'}
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setPortalToken(null);
              setDashboard(null);
            }}
          >
            <LogOut className="w-4 h-4 mr-1" />
            Sign Out
          </Button>
        </div>

        {notice && (
          <div className="p-3 rounded-lg bg-stable-bg text-stable-text text-xs font-medium">{notice}</div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="bg-surface border border-border rounded-xl p-4 space-y-2">
            <div className="flex items-center gap-2 text-sm font-bold text-text">
              <Calendar className="w-4 h-4 text-brand" />
              Appointments ({dashboard.appointments?.length || 0})
            </div>
            {(dashboard.appointments || []).slice(0, 4).map((a: any) => (
              <div key={a.id} className="text-xs border-t border-border pt-2 flex justify-between">
                <span>{new Date(a.appointmentDate).toLocaleDateString()}</span>
                <Badge variant="neutral" size="sm">{a.status}</Badge>
              </div>
            ))}
          </div>

          <div className="bg-surface border border-border rounded-xl p-4 space-y-2">
            <div className="flex items-center gap-2 text-sm font-bold text-text">
              <FileText className="w-4 h-4 text-brand" />
              Verified Reports ({(dashboard.verifiedLabs?.length || 0) + (dashboard.verifiedRadiology?.length || 0)})
            </div>
            {(dashboard.verifiedLabs || []).slice(0, 3).map((l: any) => (
              <div key={l.id} className="text-xs border-t border-border pt-2 flex justify-between">
                <span>{l.orderItem?.testName || l.sampleId}</span>
                <Badge variant="stable" size="sm">VERIFIED</Badge>
              </div>
            ))}
            {(dashboard.verifiedRadiology || []).slice(0, 2).map((r: any) => (
              <div key={r.id} className="text-xs border-t border-border pt-2 flex justify-between">
                <span>{r.orderItem?.testName || r.studyNumber}</span>
                <Badge variant="stable" size="sm">VERIFIED</Badge>
              </div>
            ))}
          </div>

          <div className="bg-surface border border-border rounded-xl p-4 space-y-2">
            <div className="flex items-center gap-2 text-sm font-bold text-text">
              <IndianRupee className="w-4 h-4 text-brand" />
              Bills ({dashboard.bills?.length || 0})
            </div>
            {(dashboard.bills || []).slice(0, 4).map((b: any) => (
              <div key={b.id} className="text-xs border-t border-border pt-2 flex justify-between">
                <span className="font-mono">{b.billNumber}</span>
                <span className="font-mono font-bold">₹{Number(b.outstandingAmount || 0).toFixed(2)}</span>
              </div>
            ))}
          </div>
        </div>

        <form onSubmit={handleSupport} className="bg-surface border border-border rounded-xl p-5 space-y-3">
          <h2 className="text-sm font-bold text-text">Submit Support / Record Correction Request</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <Input
              value={supportSubject}
              onChange={(e) => setSupportSubject(e.target.value)}
              placeholder="Subject"
              required
            />
            <Input
              value={supportDesc}
              onChange={(e) => setSupportDesc(e.target.value)}
              placeholder="Details"
              required
            />
          </div>
          <Button type="submit" size="sm">Submit Request</Button>
        </form>
      </div>
    </div>
  );
}
