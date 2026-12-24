'use client';

import React, { useState, useEffect, ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  LayoutDashboard,
  Building2,
  PlusCircle,
  Boxes,
  KeyRound,
  GitBranch,
  Activity,
  LogOut,
  Menu,
  X,
  Crown,
  ShieldAlert,
  ShieldCheck,
  Sun,
  Moon,
  HelpCircle,
} from 'lucide-react';
import { useTheme } from 'next-themes';
import { Button } from '@enterprise-hms/ui';
import { useLiveBuildInfo } from '@/lib/buildInfo';
import { KeyboardShortcutsModal, useGlobalKeyboardNavigation } from './KeyboardShortcutsManager';
import { authApi } from '@/lib/api';
import { GuideTour, showGuide } from './GuideTour';
import { PLATFORM_END, PLATFORM_GUIDES, PLATFORM_START } from '@/lib/tour/platformGuides';

// Everyone who can open the platform sees all of it
const GUIDE_CONTEXT = { can: () => true, overview: true, isAdmin: true };

const PLATFORM_NAV = [
  { id: 'overview', label: 'Overview', href: '/platform', icon: LayoutDashboard },
  { id: 'hospitals', label: 'Hospitals & Clinics', href: '/platform/hospitals', icon: Building2 },
  { id: 'onboarding', label: 'Add New Hospital', href: '/platform/onboarding', icon: PlusCircle },
  { id: 'modules', label: 'Module Management', href: '/platform/modules', icon: Boxes },
  { id: 'plans', label: 'Plans & Pricing', href: '/platform/plans', icon: KeyRound },
  { id: 'licenses', label: 'Licenses & Subscriptions', href: '/platform/licenses', icon: KeyRound },
  { id: 'branches', label: 'Branch Management', href: '/platform/branches', icon: GitBranch },
  { id: 'activity', label: 'Activity Logs', href: '/platform/activity', icon: Activity },
  { id: 'privacy', label: 'DPDP Privacy & Breaches', href: '/platform/privacy', icon: ShieldCheck },
];

export function PlatformShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { theme, setTheme, resolvedTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  const { isShortcutsOpen, setIsShortcutsOpen } = useGlobalKeyboardNavigation();
  const buildInfo = useLiveBuildInfo();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [checking, setChecking] = useState(true);
  const [authorized, setAuthorized] = useState(false);
  const [user, setUser] = useState<any>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const rawSessionUser = localStorage.getItem('hms_user');
    if (!rawSessionUser) {
      window.location.href = '/login?redirect=' + encodeURIComponent(pathname);
      return;
    }

    try {
      const cached = JSON.parse(rawSessionUser);
      if (cached && cached.isPlatformTenant) {
        setUser(cached);
        setAuthorized(true);
        setChecking(false);
      }
    } catch {}

    authApi
      .getMe()
      .then((res: any) => {
        const u = res?.data;
        setUser(u);
        setAuthorized(Boolean(u?.isPlatformTenant));
      })
      .catch(() => {
        setAuthorized(false);
      })
      .finally(() => {
        setChecking(false);
      });
  }, [pathname]);

  const handleLogout = async () => {
    await authApi.logout().catch(() => {});
    window.location.href = '/login';
  };

  if (checking) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center text-sm text-text-muted">
        Verifying Atriowings Platform Super Admin session...
      </div>
    );
  }

  if (!authorized) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-surface border border-border rounded-xl p-6 text-center space-y-4 shadow-sm">
          <ShieldAlert className="w-10 h-10 text-critical mx-auto" />
          <h1 className="text-lg font-bold text-text">Atriowings Platform Super Admin Only</h1>
          <p className="text-sm text-text-muted">
            Hospital Admin and clinical accounts cannot access the Atriowings company platform portal.
          </p>
          <div className="flex justify-center gap-2">
            <Link href="/dashboard">
              <Button variant="primary" size="sm">
                Go to Hospital Dashboard
              </Button>
            </Link>
            <Button variant="outline" size="sm" onClick={handleLogout}>
              Sign Out
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const renderNavContent = () => (
    <div className="flex flex-col h-full">
      <div className="h-14 flex items-center justify-between px-4 border-b border-border shrink-0">
        <Link href="/platform" className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-brand text-brand-foreground flex items-center justify-center shrink-0">
            <Crown className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-bold text-text truncate">Atriowings</div>
            <div className="text-[10px] font-semibold uppercase tracking-wider text-brand truncate">
              Platform Super Admin
            </div>
          </div>
        </Link>
        <button
          type="button"
          className="lg:hidden p-1 text-text-muted hover:text-text"
          onClick={() => setDrawerOpen(false)}
          aria-label="Close navigation"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto p-3 space-y-1">
        {PLATFORM_NAV.map((item) => {
          const Icon = item.icon;
          const active =
            item.href === '/platform'
              ? pathname === '/platform'
              : pathname === item.href || pathname.startsWith(item.href + '/');
          return (
            <Link
              key={item.id}
              href={item.href}
              onClick={() => setDrawerOpen(false)}
              className={`flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium transition-colors ${
                active
                  ? 'bg-brand text-brand-foreground shadow-xs'
                  : 'text-text-muted hover:text-text hover:bg-surface-subtle'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span className="truncate">{item.label}</span>
            </Link>
          );
        })}
      </nav>

      <div className="p-3 border-t border-border space-y-2 shrink-0">
        <div className="px-2 py-1.5 rounded-lg bg-surface-subtle text-xs">
          <div className="font-semibold text-text truncate">
            {user?.firstName} {user?.lastName}
          </div>
          <div className="text-[11px] text-text-muted truncate">{user?.email}</div>
        </div>
        <div className="flex items-center gap-2">
          {(['page', 'all'] as const).map((what) => (
            <Button
              key={what}
              variant="outline"
              size="sm"
              className="flex-1 whitespace-nowrap"
              onClick={() => {
                setDrawerOpen(false);
                showGuide(what);
              }}
            >
              {what === 'page' && <HelpCircle className="w-3.5 h-3.5 shrink-0" />}
              {what === 'page' ? 'Guide: this page' : 'Guide: all pages'}
            </Button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          {mounted && (
            <Button
              variant="outline"
              size="sm"
              className="flex-1"
              onClick={() => setTheme((resolvedTheme || theme) === 'dark' ? 'light' : 'dark')}
            >
              {(resolvedTheme || theme) === 'dark' ? (
                <Sun className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <Moon className="w-3.5 h-3.5 shrink-0" />
              )}
              Theme
            </Button>
          )}
          <Link
            href="/platform/account"
            className="flex-1 inline-flex items-center justify-center rounded-md border border-border text-xs font-medium text-text hover:bg-surface-subtle"
          >
            My Account
          </Link>
          <Button variant="outline" size="sm" className="flex-1" onClick={handleLogout}>
            <LogOut className="w-3.5 h-3.5 shrink-0" />
            Sign Out
          </Button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-background text-text flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 bg-surface border-r border-border z-30">
        {renderNavContent()}
      </aside>

      {/* Mobile Drawer */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-background/80 backdrop-blur-xs"
            onClick={() => setDrawerOpen(false)}
          />
          <aside className="relative w-64 max-w-[85vw] bg-surface border-r border-border h-full z-10">
            {renderNavContent()}
          </aside>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0 lg:pl-64">
        <header className="h-14 bg-surface border-b border-border sticky top-0 z-20">
          <div className="h-full max-w-7xl w-full mx-auto px-4 sm:px-6 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                className="lg:hidden p-1.5 rounded-md border border-border text-text"
                onClick={() => setDrawerOpen(true)}
                aria-label="Open menu"
              >
                <Menu className="w-4 h-4" />
              </button>
              <span className="text-xs font-semibold text-text-muted truncate">
                Atriowings Hospital Management Software &mdash; Central Platform Control
              </span>
            </div>
            {!pathname.startsWith('/platform/onboarding') && (
              <Link href="/platform/onboarding" className="shrink-0">
                <Button variant="primary" size="sm" className="h-8 whitespace-nowrap">
                  <PlusCircle className="w-3.5 h-3.5 shrink-0" />
                  Add New Hospital
                </Button>
              </Link>
            )}
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 max-w-7xl w-full mx-auto">{children}</main>
        <footer className="border-t border-border/50">
          <div className="max-w-7xl w-full mx-auto px-4 sm:px-6 py-2 text-[11px] text-text-muted flex items-center justify-between gap-3">
            <span>Atriowings Enterprise HMS</span>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setIsShortcutsOpen(true)}
                className="hidden sm:inline-flex items-center gap-1 hover:text-text transition-colors cursor-pointer"
                title="View keyboard shortcuts (?)"
              >
                <span>Shortcuts</span>
                <kbd className="px-1.5 py-0.5 text-[10px] rounded border border-border bg-surface-subtle font-mono">?</kbd>
              </button>
              <span>Build {buildInfo.displayVersion}{buildInfo.formattedBuildDate ? ` · ${buildInfo.formattedBuildDate}` : ''}</span>
            </div>
          </div>
        </footer>
      </div>
      <KeyboardShortcutsModal isOpen={isShortcutsOpen} onClose={() => setIsShortcutsOpen(false)} />
      <GuideTour
        ready={authorized}
        route={pathname}
        home="/platform"
        start={PLATFORM_START}
        end={PLATFORM_END}
        pages={PLATFORM_GUIDES}
        context={GUIDE_CONTEXT}
        mayOpen={() => true}
        goTo={(route) => router.push(route)}
        prepare={(route) => router.prefetch(route)}
        load={async () => (await authApi.getGuide()).data}
        save={async (event) => (await authApi.saveGuide(event)).data.first}
      />
    </div>
  );
}
