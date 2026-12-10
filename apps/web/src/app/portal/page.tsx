'use client';

import React, { useState } from 'react';
import { ShieldCheck, Calendar, FileText, IndianRupee, LogOut } from 'lucide-react';
import { patientPortalApi } from '@/lib/api';
import { Button, Badge, Input } from '@enterprise-hms/ui';

export default function PatientPortalPage() {
  const [mode, setMode] = useState<'login' | 'activate'>('login');
  const [portalToken, setPortalToken] = useState<string | null>(null);
  const [dashboard, setDashboard] = useState<any | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [tenantCode, setTenantCode] = useState('');
  const [mrn, setMrn] = useState('');
  const [password, setPassword] = useState('');
  const [mobile, setMobile] = useState('');
  const [dob, setDob] = useState('');

  const [supportSubject, setSupportSubject] = useState('');
  const [supportDesc, setSupportDesc] = useState('');

  const loadDashboard = async (token: string) => {
    const res = await patientPortalApi.getDashboard(token);
    setDashboard(res.data || null);
  };

  const handleAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const res =
        mode === 'activate'
          ? await patientPortalApi.activate({ tenantCode, mrn, mobile, dateOfBirth: dob, password })
          : await patientPortalApi.login({ tenantCode, mrn, password });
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
            <h1 className="text-xl font-bold text-text">Patient Self-Service Portal</h1>
          </div>

          <div className="flex gap-2 border-b border-border pb-3">
            <Button
              size="sm"
              variant={mode === 'login' ? 'primary' : 'outline'}
              onClick={() => setMode('login')}
            >
              Sign In
            </Button>
            <Button
              size="sm"
              variant={mode === 'activate' ? 'primary' : 'outline'}
              onClick={() => setMode('activate')}
            >
              Activate Account
            </Button>
          </div>

          {error && (
            <div className="p-3 rounded-lg bg-critical-bg text-critical-text text-xs font-medium">
              {error}
            </div>
          )}

          <form onSubmit={handleAuth} className="space-y-3">
            <div>
              <label className="block text-xs font-semibold text-text mb-1">Hospital Code *</label>
              <Input value={tenantCode} onChange={(e) => setTenantCode(e.target.value)} placeholder="e.g. DEMO-HOSP" required />
            </div>
            <div>
              <label className="block text-xs font-semibold text-text mb-1">Medical Record Number (MRN) *</label>
              <Input value={mrn} onChange={(e) => setMrn(e.target.value)} placeholder="e.g. MRN-10001" required />
            </div>
            {mode === 'activate' && (
              <>
                <div>
                  <label className="block text-xs font-semibold text-text mb-1">Registered Mobile *</label>
                  <Input value={mobile} onChange={(e) => setMobile(e.target.value)} placeholder="10-digit mobile" required />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-text mb-1">Date of Birth *</label>
                  <Input type="date" value={dob} onChange={(e) => setDob(e.target.value)} required />
                </div>
              </>
            )}
            <div>
              <label className="block text-xs font-semibold text-text mb-1">Password *</label>
              <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required />
            </div>
            <Button type="submit" className="w-full" disabled={loading}>
              {loading ? 'Verifying...' : mode === 'activate' ? 'Verify Identity & Activate' : 'Sign In'}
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
