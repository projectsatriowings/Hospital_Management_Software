'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import {
  Activity,
  ShieldCheck,
  Mail,
  Lock,
  Eye,
  EyeOff,
  KeyRound,
  ArrowRight,
  AlertCircle,
  Building2,
  CheckCircle2,
  Crown,
} from 'lucide-react';
import { Button } from '@enterprise-hms/ui';
import { authApi, setSessionAccessToken } from '@/lib/api';
import { BUILD_INFO } from '@/lib/buildInfo';

interface DemoOption {
  type: 'platform_admin' | 'hospital_admin';
  label: string;
  description: string;
  available: boolean;
}

// Copy-pasted passwords often carry a space or zero-width character that cannot be seen even
// with "show password" on. Warn instead of trimming: a password may really contain one.
const HIDDEN_EDGE_CHARS = /^[\s\u200B-\u200D\u2060]|[\s\u200B-\u200D\u2060]$/;

export default function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(false);

  // MFA state
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const [useRecoveryCode, setUseRecoveryCode] = useState(false);
  const isMfaRequired = Boolean(mfaToken);
  const [mfaCode, setMfaCode] = useState('');

  // Forgot / Reset password state
  const [resetMode, setResetMode] = useState<'none' | 'request' | 'verify'>('none');
  const [resetEmail, setResetEmail] = useState('');
  const [resetCode, setResetCode] = useState('');
  const [resetNewPassword, setResetNewPassword] = useState('');
  const [resetConfirmPassword, setResetConfirmPassword] = useState('');

  // Status & error handling
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [subscriptionExpiredMsg, setSubscriptionExpiredMsg] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Environment-gated demo options fetched from backend (no credentials in frontend)
  const [demoEnabled, setDemoEnabled] = useState(false);
  const [demoOptions, setDemoOptions] = useState<DemoOption[]>([]);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      if (params.get('reason') === 'session_expired') {
        setErrorMessage('Your session has expired. Please sign in again to continue.');
      } else if (params.get('reason') === 'session_switched') {
        setErrorMessage('Another account signed in on this browser. Please sign in again or use a separate browser profile for concurrent logins.');
      }
    }
    authApi
      .getDemoStatus()
      .then((res: any) => {
        if (res?.data?.enabled && Array.isArray(res.data.options)) {
          setDemoEnabled(true);
          setDemoOptions(res.data.options);
        }
      })
      .catch(() => {
        setDemoEnabled(false);
      });
  }, []);
  const persistAuthSession = (data: any) => {
    if (!data?.user) return;
    if (data.accessToken) setSessionAccessToken(data.accessToken);
    try {
      if (data.user?.id) sessionStorage.setItem('hms_tab_user_id', data.user.id);
      if (data.user?.tenantId) sessionStorage.setItem('hms_tab_tenant_id', data.user.tenantId);
      sessionStorage.removeItem('hms_tab_branch_id');
    } catch {}
    if (data.user?.tenantId) localStorage.setItem('hms_tenant_id', data.user.tenantId);
    if (data.user) localStorage.setItem('hms_user', JSON.stringify(data.user));
    if (Array.isArray(data.enabledModules)) {
      localStorage.setItem('hms_enabled_modules', JSON.stringify(data.enabledModules));
    } else {
      localStorage.removeItem('hms_enabled_modules');
    }
    localStorage.removeItem('hms_access_token');
    localStorage.removeItem('hms_refresh_token');
    localStorage.removeItem('hms_selected_branch_id');
    localStorage.removeItem('hms_selected_branch');
  };

  const resolveRedirectTarget = (user: any) => {
    const params = new URLSearchParams(window.location.search);
    const explicit = params.get('redirect');
    if (user?.isPlatformTenant) {
      if (explicit && explicit.startsWith('/platform')) return explicit;
      return '/platform';
    }
    if (user?.mustChangePassword) return '/account';
    if (explicit && !explicit.startsWith('/platform')) return explicit;
    return '/dashboard';
  };

  const handleDemoLogin = async (opt: DemoOption) => {
    if (!opt.available) {
      setErrorMessage(
        `${opt.label} is currently unavailable. Please ensure the database has been seeded.`
      );
      return;
    }
    setErrorMessage(null);
    setSuccessMessage(null);
    setIsLoading(true);

    try {
      const res = await authApi.demoLogin(opt.type);
      persistAuthSession(res.data);

      const target = resolveRedirectTarget(res.data?.user);
      setSuccessMessage(
        res.data?.user?.isPlatformTenant
          ? 'Authenticated as Atriowings Platform Super Admin. Opening Platform Portal...'
          : 'Authenticated as Hospital Admin. Loading hospital workspace...'
      );
      setTimeout(() => {
        window.location.href = target;
      }, 450);
    } catch (err: any) {
      setErrorMessage(err.message || 'Unable to authenticate demo account.');
    } finally {
      setIsLoading(false);
    }
  };
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setSuccessMessage(null);
    setIsLoading(true);

    try {
      if (mfaToken) {
        const res = await authApi.verifyMfa({ mfaToken, code: mfaCode });
        persistAuthSession(res.data);
        setSuccessMessage('Authentication verified. Redirecting...');
        const target = resolveRedirectTarget(res.data?.user);
        setTimeout(() => {
          window.location.href = target;
        }, 500);
      } else {
        const res = await authApi.login({ email: email.trim(), password });

        if (res.data?.mfaRequired) {
          setMfaCode('');
          setUseRecoveryCode(false);
          setMfaToken(res.data.mfaToken);
          setIsLoading(false);
          return;
        }

        persistAuthSession(res.data);
        const target = resolveRedirectTarget(res.data?.user);
        setSuccessMessage(
          res.data?.user?.isPlatformTenant
            ? 'Login successful. Opening Atriowings Platform Portal...'
            : 'Login successful. Loading clinical workspace...'
        );
        setTimeout(() => {
          window.location.href = target;
        }, 500);
      }
    } catch (err: any) {
      if (err?.code === 'SUBSCRIPTION_EXPIRED' || err?.code === 'LICENSE_EXPIRED') {
        setSubscriptionExpiredMsg(err.message || "Your hospital's subscription has expired. Please consult management.");
      } else {
        if (err?.code === 'MFA_CHALLENGE_EXPIRED') setMfaToken(null);
        setMfaCode('');
        setErrorMessage(err.message || 'Unable to connect to authentication service.');
      }
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-background text-text flex flex-col justify-center py-12 sm:px-6 lg:px-8">
      <div className="sm:mx-auto sm:w-full sm:max-w-md">
        <div className="flex justify-center items-center gap-2 mb-2">
          <div className="w-10 h-10 rounded-lg bg-brand flex items-center justify-center text-brand-foreground shadow-md">
            <Activity className="w-6 h-6" aria-hidden="true" />
          </div>
          <span className="text-xl font-bold tracking-tight text-text">
            Atriowings <span className="text-brand">HMS</span>
          </span>
        </div>

        <h2 className="text-center text-xl font-semibold text-text">
          Clinical &amp; Platform Portal
        </h2>
        <p className="mt-1 text-center text-xs text-text-muted flex items-center justify-center gap-1">
          <Building2 className="w-3.5 h-3.5 text-text-muted" aria-hidden="true" />
          <span>Atriowings Multi-Tenant Hospital Management Software</span>
        </p>
      </div>

      <div className="mt-6 sm:mx-auto sm:w-full sm:max-w-md px-4">
        <div className="bg-surface py-8 px-6 shadow-sm border border-border rounded-xl sm:px-10">
          {errorMessage && (
            <div
              role="alert"
              className="mb-5 flex items-start gap-2.5 p-3 rounded-lg bg-critical-bg border border-critical-border text-critical-text text-xs"
            >
              <AlertCircle className="w-4 h-4 text-critical shrink-0 mt-0.5" aria-hidden="true" />
              <span>{errorMessage}</span>
            </div>
          )}

          {successMessage && (
            <div
              role="status"
              className="mb-5 flex items-center gap-2 p-3 rounded-lg bg-stable-bg border border-stable-border text-stable-text text-xs"
            >
              <CheckCircle2 className="w-4 h-4 text-stable shrink-0" aria-hidden="true" />
              <span>{successMessage}</span>
            </div>
          )}

          {resetMode !== 'none' ? (
            <div className="space-y-4">
              {resetMode === 'request' ? (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setErrorMessage(null);
                    setSuccessMessage(null);
                    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(resetEmail.trim())) {
                      setErrorMessage('Please enter a valid work email address.');
                      return;
                    }
                    setIsLoading(true);
                    try {
                      const res = await authApi.forgotPassword(resetEmail.trim());
                      setSuccessMessage(
                        res?.message ||
                          'If an active account exists for that email, a 6-digit reset code has been sent.'
                      );
                      setResetMode('verify');
                    } catch (err: any) {
                      setErrorMessage(err?.message || 'Unable to process password reset request.');
                    } finally {
                      setIsLoading(false);
                    }
                  }}
                  className="space-y-4"
                >
                  <div>
                    <label htmlFor="reset-email" className="block text-xs font-semibold text-text mb-1">
                      Work Email <span className="text-critical">*</span>
                    </label>
                    <div className="relative flex items-center">
                      <Mail className="w-4 h-4 absolute left-3 text-text-muted pointer-events-none" aria-hidden="true" />
                      <input
                        id="reset-email"
                        type="email"
                        required
                        value={resetEmail}
                        onChange={(e) => setResetEmail(e.target.value)}
                        placeholder="Enter your registered email"
                        className="w-full text-xs rounded-md border border-border bg-surface pl-9 pr-3 py-2 text-text placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-brand focus:border-brand"
                      />
                    </div>
                  </div>
                  <Button type="submit" variant="primary" size="md" className="w-full" isLoading={isLoading}>
                    Send Reset Code
                  </Button>
                </form>
              ) : (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setErrorMessage(null);
                    setSuccessMessage(null);
                    if (!resetCode.trim() || resetCode.trim().length < 6) {
                      setErrorMessage('Enter the 6-digit reset code.');
                      return;
                    }
                    if (resetNewPassword.length < 8) {
                      setErrorMessage('New password must be at least 8 characters.');
                      return;
                    }
                    if (resetNewPassword !== resetConfirmPassword) {
                      setErrorMessage('Passwords do not match.');
                      return;
                    }
                    setIsLoading(true);
                    try {
                      const res = await authApi.resetPassword({
                        email: resetEmail.trim(),
                        code: resetCode.trim(),
                        newPassword: resetNewPassword,
                      });
                      setSuccessMessage(res?.message || 'Password reset successfully. Please sign in.');
                      setEmail(resetEmail.trim());
                      setPassword('');
                      setResetMode('none');
                    } catch (err: any) {
                      setErrorMessage(err?.message || 'Unable to reset password.');
                    } finally {
                      setIsLoading(false);
                    }
                  }}
                  className="space-y-3"
                >
                  <div>
                    <label htmlFor="reset-code" className="block text-xs font-semibold text-text mb-1">
                      6-Digit Reset Code <span className="text-critical">*</span>
                    </label>
                    <input
                      id="reset-code"
                      type="text"
                      required
                      value={resetCode}
                      onChange={(e) => setResetCode(e.target.value.trim())}
                      placeholder="Enter 6-digit code"
                      className="w-full text-xs rounded-md border border-border bg-surface px-3 py-2 text-text font-mono focus:outline-none focus:ring-2 focus:ring-brand"
                    />
                  </div>
                  <div>
                    <label htmlFor="reset-new-password" className="block text-xs font-semibold text-text mb-1">
                      New Password (min 8 chars) <span className="text-critical">*</span>
                    </label>
                    <input
                      id="reset-new-password"
                      type="password"
                      required
                      value={resetNewPassword}
                      onChange={(e) => setResetNewPassword(e.target.value)}
                      placeholder="Enter new password"
                      className="w-full text-xs rounded-md border border-border bg-surface px-3 py-2 text-text focus:outline-none focus:ring-2 focus:ring-brand"
                    />
                  </div>
                  <div>
                    <label htmlFor="reset-confirm-password" className="block text-xs font-semibold text-text mb-1">
                      Confirm New Password <span className="text-critical">*</span>
                    </label>
                    <input
                      id="reset-confirm-password"
                      type="password"
                      required
                      value={resetConfirmPassword}
                      onChange={(e) => setResetConfirmPassword(e.target.value)}
                      placeholder="Re-enter new password"
                      className="w-full text-xs rounded-md border border-border bg-surface px-3 py-2 text-text focus:outline-none focus:ring-2 focus:ring-brand"
                    />
                  </div>
                  <Button type="submit" variant="primary" size="md" className="w-full" isLoading={isLoading}>
                    Reset Password
                  </Button>
                </form>
              )}
              <div className="flex items-center justify-between pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setErrorMessage(null);
                    setSuccessMessage(null);
                    setResetMode('none');
                  }}
                  className="text-xs font-medium text-brand hover:underline cursor-pointer"
                >
                  &larr; Back to Sign In
                </button>
                {resetMode === 'verify' && (
                  <button
                    type="button"
                    onClick={() => {
                      setErrorMessage(null);
                      setResetMode('request');
                    }}
                    className="text-xs text-text-muted hover:text-text cursor-pointer"
                  >
                    Request new code
                  </button>
                )}
              </div>
            </div>
          ) : (
          <form onSubmit={handleSubmit} autoComplete="off" className="space-y-4">
            {!isMfaRequired ? (
              <>
                <div>
                  <label htmlFor="email" className="block text-xs font-semibold text-text mb-1">
                    Work Email Address <span className="text-critical">*</span>
                  </label>
                  <div className="relative flex items-center">
                    <Mail className="w-4 h-4 absolute left-3 text-text-muted pointer-events-none" aria-hidden="true" />
                    <input
                      id="email"
                      name="email"
                      type="email"
                      autoComplete="off"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="Enter your work email"
                      className="w-full text-xs rounded-md border border-border bg-surface pl-9 pr-3 py-2 text-text placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-brand focus:border-brand"
                    />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label htmlFor="password" className="block text-xs font-semibold text-text">
                      Password <span className="text-critical">*</span>
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setErrorMessage(null);
                        setSuccessMessage(null);
                        setResetEmail(email);
                        setResetCode('');
                        setResetNewPassword('');
                        setResetConfirmPassword('');
                        setResetMode('request');
                      }}
                      className="text-xs text-brand hover:underline cursor-pointer"
                    >
                      Forgot password?
                    </button>
                  </div>
                  <div className="relative flex items-center">
                    <Lock className="w-4 h-4 absolute left-3 text-text-muted pointer-events-none" aria-hidden="true" />
                    <input
                      id="password"
                      name="password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Enter your password"
                      aria-describedby={HIDDEN_EDGE_CHARS.test(password) ? 'password-space-warning' : undefined}
                      className="w-full text-xs rounded-md border border-border bg-surface pl-9 pr-9 py-2 text-text placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-brand focus:border-brand"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-3 text-text-muted hover:text-text cursor-pointer"
                    >
                      {showPassword ? (
                        <EyeOff className="w-4 h-4" aria-hidden="true" />
                      ) : (
                        <Eye className="w-4 h-4" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                  {HIDDEN_EDGE_CHARS.test(password) && (
                    <p id="password-space-warning" role="status" className="mt-1 text-xs text-warning-text">
                      There is a hidden space at the start or end of this password. Remove it if you did not mean to type it.
                    </p>
                  )}
                </div>

                <div className="flex items-center">
                  <input
                    id="remember-me"
                    type="checkbox"
                    checked={rememberMe}
                    onChange={(e) => setRememberMe(e.target.checked)}
                    className="h-4 w-4 rounded border-border text-brand focus:ring-brand"
                  />
                  <label htmlFor="remember-me" className="ml-2 block text-xs text-text-muted cursor-pointer">
                    Remember this workstation for 30 days
                  </label>
                </div>
              </>
            ) : (
              <div className="space-y-4">
                <div className="p-3 bg-info-bg border border-info-border rounded-lg text-xs text-info-text">
                  <div className="font-semibold flex items-center gap-1.5 mb-1">
                    <ShieldCheck className="w-4 h-4 text-brand" aria-hidden="true" />
                    <span>Two-Factor Authentication Required</span>
                  </div>
                  {useRecoveryCode
                    ? 'Enter one of the recovery codes you saved when you turned this on. Each works once.'
                    : 'Enter the 6-digit verification code from your authenticator app.'}
                </div>

                <div>
                  <label htmlFor="mfa-code" className="block text-xs font-semibold text-text mb-1">
                    {useRecoveryCode ? 'Recovery Code' : 'Security Passcode'} <span className="text-critical">*</span>
                  </label>
                  <div className="relative flex items-center">
                    <KeyRound className="w-4 h-4 absolute left-3 text-text-muted pointer-events-none" aria-hidden="true" />
                    <input
                      id="mfa-code"
                      type="text"
                      key={useRecoveryCode ? 'recovery' : 'app'}
                      inputMode={useRecoveryCode ? 'text' : 'numeric'}
                      autoComplete="one-time-code"
                      maxLength={useRecoveryCode ? 11 : 6}
                      pattern={useRecoveryCode ? undefined : '[0-9]{6}'}
                      required
                      autoFocus
                      value={mfaCode}
                      onChange={(e) =>
                        setMfaCode(useRecoveryCode ? e.target.value.trim() : e.target.value.replace(/\D/g, ''))
                      }
                      placeholder={useRecoveryCode ? 'xxxxx-xxxxx' : '123456'}
                      className="w-full text-center tracking-widest text-lg font-mono rounded-md border border-border bg-surface py-2 text-text focus:outline-none focus:ring-2 focus:ring-brand"
                    />
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setUseRecoveryCode((v) => !v);
                    setMfaCode('');
                  }}
                  className="text-xs text-brand hover:underline block text-center w-full"
                >
                  {useRecoveryCode ? 'Use the authenticator app' : 'Lost your phone? Use a recovery code'}
                </button>
                <button
                  type="button"
                  onClick={() => setMfaToken(null)}
                  className="text-xs text-text-muted hover:text-text underline block text-center w-full"
                >
                  &larr; Back to Email and Password
                </button>
              </div>
            )}

            <Button
              type="submit"
              variant="primary"
              size="md"
              isLoading={isLoading}
              rightIcon={<ArrowRight className="w-4 h-4" aria-hidden="true" />}
              className="w-full mt-2"
            >
              {isMfaRequired ? 'Verify & Continue' : 'Sign in'}
            </Button>
          </form>
          )}

          {/* Two Distinct Demo Experiences (environment-gated, no hardcoded credentials) */}
          {demoEnabled && demoOptions.length > 0 && (
            <div className="mt-6 pt-5 border-t border-border space-y-3">
              <p className="text-[11px] font-semibold text-text-muted uppercase tracking-wider">
                Demo Experiences
              </p>
              <div className="grid grid-cols-1 gap-2.5">
                {demoOptions.map((opt) => {
                  const isPlatform = opt.type === 'platform_admin';
                  return (
                    <button
                      key={opt.type}
                      type="button"
                      disabled={isLoading}
                      onClick={() => handleDemoLogin(opt)}
                      className={`flex items-start gap-3 p-3 rounded-lg border text-left transition-all cursor-pointer disabled:opacity-50 ${
                        isPlatform
                          ? 'bg-brand/5 border-brand/30 hover:border-brand hover:bg-brand/10'
                          : 'bg-surface-subtle border-border hover:border-brand hover:bg-surface-raised'
                      }`}
                    >
                      <div
                        className={`w-8 h-8 rounded-md flex items-center justify-center shrink-0 mt-0.5 ${
                          isPlatform
                            ? 'bg-brand text-brand-foreground'
                            : 'bg-surface border border-border text-text'
                        }`}
                      >
                        {isPlatform ? (
                          <Crown className="w-4 h-4" aria-hidden="true" />
                        ) : (
                          <Building2 className="w-4 h-4" aria-hidden="true" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-xs text-text">
                            {opt.label}
                          </span>
                          {!opt.available && (
                            <span className="text-[10px] font-medium text-warning-text">
                              Unavailable
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-text-muted mt-0.5 leading-snug">
                          {opt.description}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          <div className="mt-6 pt-5 border-t border-border text-center space-y-3">
            <div className="text-xs text-text-muted">
              Are you a patient?{' '}
              <Link href="/portal" className="font-semibold text-brand hover:underline">
                Open Patient Portal &rarr;
              </Link>
            </div>
            <div className="flex items-center justify-center gap-1.5 text-[11px] font-medium text-text-muted">
              <ShieldCheck className="w-3.5 h-3.5 text-stable" aria-hidden="true" />
              <span>Protected Health Information (PHI) Secure System</span>
            </div>
            <p className="mt-1 text-[10px] text-text-muted max-w-xs mx-auto leading-relaxed">
              Authorized personnel only. All access and administrative actions are
              cryptographically logged and audited for compliance.
            </p>
            <p className="pt-2 border-t border-border/60 text-[10px] font-mono text-text-muted" data-testid="build-version-footer">
              Build {BUILD_INFO.displayVersion}
              {BUILD_INFO.formattedBuildDate ? ` · Deployed ${BUILD_INFO.formattedBuildDate}` : ''}
            </p>
          </div>
        </div>
      </div>
      {subscriptionExpiredMsg && (
        <div className="fixed inset-0 z-50 bg-text/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-surface border border-critical-border rounded-xl max-w-sm w-full p-6 space-y-4 text-center shadow-xl">
            <h3 className="text-base font-bold text-critical-text">Subscription Expired</h3>
            <p className="text-xs text-text-muted">{subscriptionExpiredMsg}</p>
            <button
              type="button"
              onClick={() => setSubscriptionExpiredMsg(null)}
              className="w-full px-4 py-2 text-xs font-semibold rounded-lg bg-brand text-brand-foreground hover:bg-brand-hover"
            >
              OK
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
