'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { KeyRound, ShieldCheck } from 'lucide-react';
import { Button, Input } from '@enterprise-hms/ui';
import { authApi, clearClientSessionState } from '@/lib/api';

interface MfaStatus {
  enabled: boolean;
  recoveryCodesLeft: number;
}

function Message({ tone, children }: { tone: 'error' | 'success' | 'info'; children: React.ReactNode }) {
  const styles = {
    error: 'bg-critical-bg border-critical-border text-critical-text',
    success: 'bg-stable-bg border-stable-border text-stable-text',
    info: 'bg-info-bg border-info-border text-info-text',
  }[tone];
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={`p-3 rounded-lg border text-xs ${styles}`}>
      {children}
    </div>
  );
}

function ChangePasswordCard({ required }: { required: boolean }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (next.length < 8 || !/[A-Z]/.test(next) || !/[0-9]/.test(next)) {
      setError('Use at least 8 characters, with one capital letter and one number.');
      return;
    }
    if (next !== confirm) {
      setError('The two new passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      await authApi.changePassword({ currentPassword: current, newPassword: next });
      setDone(true);
      // The change signs out every device, this one included
      setTimeout(() => {
        clearClientSessionState();
        window.location.href = '/login';
      }, 2000);
    } catch (err: any) {
      setError(err?.message || 'Could not change the password.');
      setBusy(false);
    }
  };

  return (
    <section className="bg-surface border border-border rounded-xl p-5 space-y-4">
      <h2 className="text-sm font-semibold text-text flex items-center gap-2">
        <KeyRound className="w-4 h-4 text-brand" aria-hidden="true" />
        Change password
      </h2>
      {required && !done && (
        <Message tone="info">
          You signed in with a temporary password. Choose your own password to start using HMS.
        </Message>
      )}
      {error && <Message tone="error">{error}</Message>}
      {done ? (
        <Message tone="success">Password changed. Taking you to the login page to sign in with it.</Message>
      ) : (
        <form onSubmit={submit} className="space-y-3 max-w-sm">
          <Input
            label={required ? 'Temporary password' : 'Current password'}
            type="password"
            autoComplete="current-password"
            required
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
          />
          <Input
            label="New password"
            type="password"
            autoComplete="new-password"
            helperText="At least 8 characters, with one capital letter and one number."
            required
            value={next}
            onChange={(e) => setNext(e.target.value)}
          />
          <Input
            label="New password again"
            type="password"
            autoComplete="new-password"
            required
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
          />
          <Button type="submit" variant="primary" size="sm" isLoading={busy}>
            Change password
          </Button>
        </form>
      )}
    </section>
  );
}

function TwoStepLoginCard() {
  const [status, setStatus] = useState<MfaStatus | null>(null);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [setup, setSetup] = useState<{ setupKey: string; qrImage: string } | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadStatus = useCallback(async () => {
    try {
      setStatus((await authApi.getMfaStatus()).data);
    } catch (err: any) {
      setError(err?.message || 'Could not check two-step login.');
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const run = (action: () => Promise<void>) => async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await action();
    } catch (err: any) {
      setError(err?.message || 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const start = run(async () => {
    setSetup((await authApi.setupMfa(password)).data);
    setPassword('');
  });

  const confirm = run(async () => {
    const res = await authApi.enableMfa(code);
    setCode('');
    setSetup(null);
    setRecoveryCodes(res.data.recoveryCodes);
    await loadStatus();
  });

  const turnOff = run(async () => {
    await authApi.disableMfa({ password, code });
    setPassword('');
    setCode('');
    await loadStatus();
  });

  return (
    <section className="bg-surface border border-border rounded-xl p-5 space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-text flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-brand" aria-hidden="true" />
          Two-step login
        </h2>
        {status && (
          <span
            className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border ${
              status.enabled
                ? 'bg-stable-bg border-stable-border text-stable-text'
                : 'bg-surface-subtle border-border text-text-muted'
            }`}
          >
            {status.enabled ? 'On' : 'Off'}
          </span>
        )}
      </div>
      <p className="text-xs text-text-muted">
        After your password, HMS also asks for a 6-digit code from an app on your phone, such as Google
        Authenticator. Someone who knows your password still cannot sign in.
      </p>
      {error && <Message tone="error">{error}</Message>}

      {recoveryCodes ? (
        <div className="space-y-3">
          <Message tone="success">Two-step login is on. Your next login will ask for a code.</Message>
          <p className="text-xs text-text">
            Write these recovery codes down and keep them safe. Each one signs you in once if you lose your
            phone. They will not be shown again.
          </p>
          <ul className="grid grid-cols-2 gap-2 max-w-sm font-mono text-sm text-text">
            {recoveryCodes.map((c) => (
              <li key={c} className="bg-surface-subtle border border-border rounded px-2 py-1 text-center">
                {c}
              </li>
            ))}
          </ul>
          <Button type="button" variant="primary" size="sm" onClick={() => setRecoveryCodes(null)}>
            I have saved them
          </Button>
        </div>
      ) : setup ? (
        <form onSubmit={confirm} className="space-y-3 max-w-sm">
          <p className="text-xs text-text">1. Open the authenticator app, choose Add, and scan this code.</p>
          <img
            src={setup.qrImage}
            alt="QR code for your authenticator app"
            className="bg-surface rounded-lg border border-border p-2 w-48 h-48"
          />
          <p className="text-xs text-text-muted">
            Cannot scan? Type this key into the app:
            <span className="block mt-1 font-mono text-text break-all">{setup.setupKey}</span>
          </p>
          <Input
            label="2. Enter the 6-digit code the app shows"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            required
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
          />
          <div className="flex gap-2">
            <Button type="submit" variant="primary" size="sm" isLoading={busy}>
              Turn on
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => { setSetup(null); setCode(''); setError(null); }}>
              Cancel
            </Button>
          </div>
        </form>
      ) : status?.enabled ? (
        <form onSubmit={turnOff} className="space-y-3 max-w-sm">
          <p className="text-xs text-text-muted">{status.recoveryCodesLeft} recovery codes left.</p>
          <Input
            label="Password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <Input
            label="Code from the app, or a recovery code"
            autoComplete="one-time-code"
            maxLength={11}
            required
            value={code}
            onChange={(e) => setCode(e.target.value.trim())}
          />
          <Button type="submit" variant="outline" size="sm" isLoading={busy}>
            Turn off
          </Button>
        </form>
      ) : status ? (
        <form onSubmit={start} className="space-y-3 max-w-sm">
          <Input
            label="Enter your password to set it up"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <Button type="submit" variant="primary" size="sm" isLoading={busy}>
            Set up two-step login
          </Button>
        </form>
      ) : null}
    </section>
  );
}

/** A user's own login settings. With a temporary password, only the password card is offered. */
export function AccountSecurity() {
  const [mustChange, setMustChange] = useState<boolean | null>(null);

  useEffect(() => {
    authApi
      .getMe()
      .then((res) => setMustChange(Boolean(res.data?.mustChangePassword)))
      .catch(() => setMustChange(false));
  }, []);

  return (
    <div className="space-y-5 max-w-2xl">
      <div>
        <h1 className="text-xl font-bold text-text">My Account</h1>
        <p className="text-xs text-text-muted">Your password and login safety.</p>
      </div>
      {mustChange !== null && <ChangePasswordCard required={mustChange} />}
      {mustChange === false && <TwoStepLoginCard />}
    </div>
  );
}
