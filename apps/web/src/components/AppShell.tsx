'use client';

import { formatDateTimeIN } from '@/lib/dateFormat';
import React, { useState, useEffect, useMemo, useRef, ReactNode, useCallback } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { motion, AnimatePresence } from 'motion/react';
import { useLiveBuildInfo } from '@/lib/buildInfo';
import { KeyboardShortcutsModal, useGlobalKeyboardNavigation } from './KeyboardShortcutsManager';
import {
  Activity,
  LayoutDashboard,
  Users,
  Calendar,
  ListOrdered,
  Stethoscope,
  Bed,
  FileText,
  FlaskConical,
  ScanLine,
  Pill,
  Package,
  CreditCard,
  Receipt,
  FileCheck,
  Siren,
  Scissors,
  HeartPulse,
  Droplets,
  Sparkles,
  UtensilsCrossed,
  ShoppingCart,
  Brush,
  Truck,
  UserCheck,
  Banknote,
  BookOpen,
  Building,
  BarChart3,
  Network,
  ShieldCheck,
  Settings,
  Wrench,
  MessageSquare,
  FileSpreadsheet,
  Video,
  ChevronDown,
  Search,
  Bell,
  LogOut,
  Menu,
  X,
  ChevronRight,
  Home,
  Check,
  Pin,
  PinOff,
  Sun,
  Moon,
  Monitor,
  PanelLeftClose,
  PanelLeftOpen,
  AlertTriangle,
  HelpCircle,
} from 'lucide-react';
import { useTheme } from 'next-themes';
import {
  CommandPalette,
  CommandItem,
  Badge,
  clinicalAlertPulseVariants,
  MOTION_DURATIONS,
  MOTION_EASINGS,
  MOTION_SPRING,
} from '@enterprise-hms/ui';
import { authApi, platformServiceApi, branchesApi, licensingApi, patientsApi, laboratoryApi, clearClientSessionState, invalidateClientGetCache } from '@/lib/api';
import { useHospitalProfile } from '@/lib/hospitalProfile';
import { buildBreadcrumbs } from '@/lib/breadcrumbs';
import { doctorMayOpen, tidyDoctorMenu } from '@/lib/doctorAccess';
import { GuideTour, showGuide } from './GuideTour';
import { HOSPITAL_END, HOSPITAL_GUIDES, SHELL_GUIDE } from '@/lib/tour/hospitalGuides';

// SVG Icon dictionary mapping module manifest icon strings to Lucide components
const ICON_MAP: Record<string, React.ComponentType<{ className?: string }>> = {
  LayoutDashboard,
  Users,
  Calendar,
  ListOrdered,
  Stethoscope,
  Bed,
  FileText,
  FlaskConical,
  ScanLine,
  Pill,
  Package,
  CreditCard,
  Receipt,
  FileCheck,
  Siren,
  Scissors,
  HeartPulse,
  Droplets,
  Sparkles,
  UtensilsCrossed,
  ShoppingCart,
  Brush,
  Truck,
  UserCheck,
  Banknote,
  BookOpen,
  Building,
  BarChart3,
  Network,
  ShieldCheck,
  Settings,
  Wrench,
  MessageSquare,
  FileSpreadsheet,
  Video,
};

export interface NavItemDef {
  id: string;
  label: string;
  route: string;
  icon: string;
  moduleId: string;
  permission?: string;
  permissions?: string[];
  platformOnly?: boolean;
  badgeKey?: 'queue' | 'lab' | 'emergency' | 'criticalAlerts';
  /** A doctor with a doctor type needs one of these work areas (see lib/doctorAccess.ts). */
  doctorAreas?: string[];
}

export interface NavSectionDef {
  title: string;
  items: NavItemDef[];
}

// Module-grouped navigation without any deprecated legacy labels
export const NAV_SECTIONS: NavSectionDef[] = [
  {
    title: 'Core & Overview',
    items: [
      { id: 'dashboard', label: 'Dashboard', route: '/dashboard', icon: 'LayoutDashboard', moduleId: 'foundation' },
      { id: 'my-leaves', label: 'My Leaves', route: '/my-leaves', icon: 'Calendar', moduleId: 'foundation' },
    ],
  },
  {
    title: 'Clinical Services',
    items: [
      { id: 'patients', label: 'Patients', route: '/patients', icon: 'Users', moduleId: 'patients', permissions: ['patients.read', 'patients.create'] },
      { id: 'medical-documents', label: 'Medical Documents', route: '/clinical/documents', icon: 'FileText', moduleId: 'patients', permissions: ['patients.update', 'opd.consultation.read', 'ipd.admissions.read'] },
      { id: 'opd', label: 'OPD Overview', route: '/opd', icon: 'Stethoscope', moduleId: 'opd', permissions: ['opd.consultation.read', 'opd.consultation.create'] },
      { id: 'appointments', label: 'Appointments', route: '/appointments', icon: 'Calendar', moduleId: 'scheduling', permissions: ['scheduling.appointments.read', 'scheduling.appointments.create'] },
      { id: 'doctor-schedule', label: 'My Schedule & Leave', route: '/doctor/schedule', icon: 'Clock', moduleId: 'scheduling', permissions: ['opd.consultation.create'] },
      { id: 'queue', label: 'OPD Queue Board', route: '/queue', icon: 'ListOrdered', moduleId: 'scheduling', permissions: ['scheduling.queue.manage', 'scheduling.queue.read'], badgeKey: 'queue' },
      { id: 'telemedicine', label: 'Video Consultations', route: '/telemedicine', icon: 'Video', moduleId: 'telemedicine', permissions: ['telemedicine.consult', 'telemedicine.create', 'telemedicine.update', 'telemedicine.read'], doctorAreas: ['TELEMEDICINE'] },
      { id: 'emergency', label: 'Emergency (ER)', route: '/operations/emergency', icon: 'Siren', moduleId: 'emergency', permissions: ['emergency.board.view', 'emergency.triage'], badgeKey: 'emergency', doctorAreas: ['EMERGENCY'] },
      { id: 'crm', label: 'Patient Feedback', route: '/crm/feedback', icon: 'MessageSquare', moduleId: 'crm', permissions: ['crm.feedback.view'] },
    ],
  },
  {
    title: 'Inpatient Care',
    items: [
      { id: 'ipd-dash', label: 'IPD Overview', route: '/ipd', icon: 'Bed', moduleId: 'ipd', permissions: ['ipd.admissions.read', 'ipd.beds.read', 'ipd.nursing.read'], doctorAreas: ['INPATIENT'] },
      { id: 'admissions', label: 'Admissions', route: '/ipd/admissions', icon: 'FileText', moduleId: 'ipd', permissions: ['ipd.admissions.read', 'ipd.admissions.create'], doctorAreas: ['INPATIENT'] },
      { id: 'bed-board', label: 'Bed Board', route: '/ipd/bed-board', icon: 'Building', moduleId: 'ipd', permissions: ['ipd.beds.read', 'ipd.wards.read'], doctorAreas: ['INPATIENT'] },
      { id: 'nursing', label: 'Nursing Station & MAR', route: '/ipd/nursing', icon: 'Stethoscope', moduleId: 'ipd', permissions: ['ipd.nursing.read', 'ipd.nursing.create', 'ipd.nursing.administer'], doctorAreas: ['INPATIENT'] },
      { id: 'rounds', label: 'Doctor Rounds', route: '/ipd/rounds', icon: 'FileText', moduleId: 'ipd', permissions: ['ipd.rounds.read', 'ipd.rounds.create'], doctorAreas: ['INPATIENT'] },
      { id: 'icu', label: 'ICU', route: '/icu', icon: 'HeartPulse', moduleId: 'icu', permissions: ['icu.read', 'ipd.admissions.read'], doctorAreas: ['ICU'] },
      { id: 'discharge-summary', label: 'Discharge Summary', route: '/ipd/discharge-summary', icon: 'FileText', moduleId: 'ipd', permissions: ['ipd.admissions.read', 'ipd.rounds.create', 'ipd.nursing.read'], doctorAreas: ['INPATIENT'] },
      { id: 'ot', label: 'Operation Theatre', route: '/operations/ot', icon: 'Scissors', moduleId: 'ot', permissions: ['ot.schedules.read', 'ot.requests.read', 'ot.theatres.read'], doctorAreas: ['OT'] },
    ],
  },
  {
    title: 'Diagnostics',
    items: [
      { id: 'lab', label: 'Laboratory', route: '/laboratory', icon: 'FlaskConical', moduleId: 'laboratory', permissions: ['laboratory.worklist.read', 'laboratory.results.read', 'laboratory.samples.read', 'laboratory.catalog.read'], badgeKey: 'lab', doctorAreas: ['LABORATORY'] },
      { id: 'radiology', label: 'Radiology & Scans', route: '/radiology', icon: 'ScanLine', moduleId: 'radiology', permissions: ['radiology.worklist.read', 'radiology.orders.create', 'radiology.perform'], doctorAreas: ['RADIOLOGY'] },
    ],
  },
  {
    title: 'Pharmacy & Supplies',
    items: [
      { id: 'pharmacy', label: 'Pharmacy', route: '/pharmacy', icon: 'Pill', moduleId: 'pharmacy', permissions: ['pharmacy.dispense', 'pharmacy.pos', 'pharmacy.read'] },
      { id: 'inventory', label: 'Stock & Stores', route: '/inventory', icon: 'Package', moduleId: 'inventory', permissions: ['inventory.view', 'inventory.adjust'] },
      { id: 'cssd', label: 'Sterilization (CSSD)', route: '/operations/cssd', icon: 'Sparkles', moduleId: 'cssd', permissions: ['cssd.cycles.read', 'cssd.cycles.create'] },
      { id: 'dietary', label: 'Diet & Kitchen', route: '/operations/dietary', icon: 'UtensilsCrossed', moduleId: 'dietary', permissions: ['dietary.orders.read', 'dietary.orders.create'] },
    ],
  },
  {
    title: 'Billing',
    items: [
      { id: 'billing', label: 'Billing Summary', route: '/billing', icon: 'CreditCard', moduleId: 'billing', permissions: ['billing.bills.read', 'billing.payments.read', 'billing.cashier'] },
      { id: 'invoices', label: 'Invoices & Tariffs', route: '/billing/invoices', icon: 'Receipt', moduleId: 'billing', permissions: ['billing.bills.read', 'billing.bills.create', 'billing.payments.create'] },
      { id: 'payments', label: 'Payments & Receipts', route: '/billing/payments', icon: 'Banknote', moduleId: 'billing', permissions: ['billing.payments.read', 'billing.payments.create'] },
      { id: 'insurance', label: 'Insurance Claims', route: '/billing/insurance', icon: 'FileCheck', moduleId: 'insurance', permissions: ['insurance.claims.read', 'insurance.policies.read', 'insurance.providers.read'] },
    ],
  },
  {
    title: 'Hospital Operations',
    items: [
      { id: 'bloodbank', label: 'Blood Bank', route: '/operations/blood-bank', icon: 'Droplets', moduleId: 'bloodbank', permissions: ['bloodbank.inventory.read', 'bloodbank.donors.read', 'bloodbank.donations.read', 'bloodbank.issue.read'] },
      { id: 'procurement', label: 'Purchasing', route: '/operations/procurement', icon: 'ShoppingCart', moduleId: 'procurement', permissions: ['procurement.create_po', 'procurement.receive_grn'] },
      { id: 'assets', label: 'Equipment & Maintenance', route: '/finance/assets', icon: 'Wrench', moduleId: 'assets', permissions: ['assets.manage'] },
      { id: 'housekeeping', label: 'Housekeeping', route: '/operations/housekeeping', icon: 'Brush', moduleId: 'housekeeping', permissions: ['housekeeping.tasks.read', 'housekeeping.tasks.create'] },
      { id: 'ambulance', label: 'Ambulance', route: '/operations/ambulance', icon: 'Truck', moduleId: 'ambulance', permissions: ['ambulance.trips.read', 'ambulance.trips.create'] },
    ],
  },
  {
    title: 'Workforce & Administration',
    items: [
      { id: 'hr', label: 'Staff HR & Payroll', route: '/hr/employees', icon: 'UserCheck', moduleId: 'hr', permissions: ['hr.employees.manage', 'hr.roster.manage'] },
      { id: 'approvals', label: 'Approvals Inbox', route: '/approvals', icon: 'FileCheck', moduleId: 'foundation', permissions: ['approvals.view', 'approvals.decide', 'settings.update'] },
      { id: 'finance', label: 'Accounts', route: '/finance/ledger', icon: 'BookOpen', moduleId: 'finance', permissions: ['finance.ledger.view', 'finance.journals.post'] },
      { id: 'analytics', label: 'Reports & Analytics', route: '/analytics', icon: 'BarChart3', moduleId: 'analytics', permissions: ['analytics.view'] },
      { id: 'import', label: 'Import Data (CSV)', route: '/settings/import', icon: 'FileSpreadsheet', moduleId: 'foundation', permissions: ['settings.update'] },
      { id: 'hospital-settings', label: 'Hospital Settings', route: '/settings/hospital', icon: 'Settings', moduleId: 'foundation', permissions: ['settings.update'] },
      { id: 'integrations', label: 'Integrations', route: '/settings/integrations', icon: 'Activity', moduleId: 'foundation', permissions: ['settings.update', 'audit.read'] },
      { id: 'audit-logs', label: 'Audit Logs', route: '/settings/audit', icon: 'ClipboardList', moduleId: 'foundation', permissions: ['audit.read', 'settings.update'] },
      { id: 'privacy-dpdp', label: 'Privacy & DPDP Rights', route: '/settings/privacy', icon: 'ShieldCheck', moduleId: 'foundation', permissions: ['settings.update'] },
      { id: 'hospitals', label: 'Hospital Master', route: '/hospitals', icon: 'Building', moduleId: 'foundation', permissions: ['settings.update'] },
      { id: 'users', label: 'Users & Roles', route: '/users', icon: 'Users', moduleId: 'foundation', permissions: ['roles.assign', 'roles.create', 'roles.update', 'staff.create', 'staff.update'] },
    ],
  },
];

interface RouteAccessRule {
  prefix: string;
  moduleId: string;
  permissions: string[];
  platformOnly?: boolean;
  doctorAreas?: string[];
}

const EXTRA_ROUTE_RULES: RouteAccessRule[] = [
  { prefix: '/opd/consultation', moduleId: 'opd', permissions: ['opd.consultation.create', 'opd.consultation.read', 'opd.consultation.update'] },
  { prefix: '/opd', moduleId: 'opd', permissions: ['opd.consultation.create', 'opd.consultation.read', 'opd.consultation.update'] },
  { prefix: '/ipd/icu', moduleId: 'icu', permissions: ['icu.read', 'ipd.admissions.read'], doctorAreas: ['ICU'] },
  { prefix: '/ipd/chart', moduleId: 'ipd', permissions: ['ipd.admissions.read', 'ipd.nursing.read', 'ipd.rounds.create'], doctorAreas: ['INPATIENT', 'ICU'] },
  { prefix: '/queue/display', moduleId: 'scheduling', permissions: ['scheduling.queue.manage', 'scheduling.queue.read'] },
];

function userHasAnyPermission(
  userPermissions: string[],
  roles: string[] | undefined,
  required: string[]
): boolean {
  const isSuper =
    userPermissions.includes('*') ||
    userPermissions.includes('superadmin') ||
    Boolean(roles?.includes('System Administrator')) ||
    Boolean(roles?.includes('Super Admin'));

  if (isSuper) return true;
  if (required.length === 0) return true;

  return required.some(
    (reqPerm) =>
      userPermissions.includes(reqPerm) ||
      userPermissions.some((p) => p.endsWith('.*') && reqPerm.startsWith(p.slice(0, -1)))
  );
}

interface ContentBoundaryState {
  hasError: boolean;
  message: string;
}

class AppContentErrorBoundary extends React.Component<
  { pathname: string; children: ReactNode },
  ContentBoundaryState
> {
  constructor(props: { pathname: string; children: ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ContentBoundaryState {
    return { hasError: true, message: error?.message || 'Unexpected rendering error' };
  }

  componentDidUpdate(prevProps: { pathname: string }) {
    if (prevProps.pathname !== this.props.pathname && this.state.hasError) {
      this.setState({ hasError: false, message: '' });
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-[50vh] flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-surface border border-border rounded-xl p-6 text-center space-y-4 shadow-sm">
            <AlertTriangle className="w-8 h-8 text-warning mx-auto" />
            <h2 className="text-lg font-bold text-text">Screen Recovery</h2>
            <p className="text-xs text-text-muted break-words">{this.state.message}</p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => this.setState({ hasError: false, message: '' })}
                className="px-4 py-2 rounded-lg bg-brand text-brand-foreground text-xs font-semibold hover:bg-brand-hover cursor-pointer"
              >
                Retry Screen
              </button>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="px-4 py-2 rounded-lg border border-border bg-surface text-text text-xs font-semibold hover:bg-surface-subtle cursor-pointer"
              >
                Reload Page
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

// Helper to determine current active sidebar route (exact match, detail-route mapping, then longest prefix)
export function getActiveRoute(pathname: string, allItems: NavItemDef[]): string | null {
  const cleanPath = (pathname || '/').replace(/\/+$/, '') || '/';
  const exact = allItems.find((item) => item.route === cleanPath);
  if (exact) return exact.route;

  // Detail / sub-flow routes whose URL prefix differs from their parent sidebar item
  const detailParentCandidates: Array<{ prefix: string; routes: string[] }> = [
    { prefix: '/ipd/chart/', routes: ['/ipd/nursing', '/ipd/admissions', '/ipd'] },
    { prefix: '/consultations/', routes: ['/opd', '/appointments'] },
    { prefix: '/opd/encounters/', routes: ['/opd', '/appointments'] },
    { prefix: '/er/', routes: ['/operations/emergency'] },
  ];
  for (const mapping of detailParentCandidates) {
    if (cleanPath.startsWith(mapping.prefix)) {
      for (const candidate of mapping.routes) {
        if (allItems.some((item) => item.route === candidate)) {
          return candidate;
        }
      }
    }
  }

  // Longest-prefix match for nested sub-pages (e.g. /patients/123 -> /patients, /pharmacy/prescriptions -> /pharmacy)
  const prefixMatches = allItems
    .filter((item) => item.route !== '/' && cleanPath.startsWith(item.route + '/'))
    .sort((a, b) => b.route.length - a.route.length);
  return prefixMatches.length > 0 ? prefixMatches[0].route : null;
}

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();

  // User & Capabilities State
  const [currentUser, setCurrentUser] = useState<{
    id?: string;
    firstName?: string;
    lastName?: string;
    email?: string;
    roles?: string[];
    permissions?: string[];
    tenantName?: string;
    tenantCode?: string;
    enabledModules?: string[];
    isPlatformTenant?: boolean;
    doctorAccess?: string[] | null;
  } | null>(null);
  const doctorAccess = currentUser?.doctorAccess ?? null;

  const [enabledModules, setEnabledModules] = useState<string[] | null>(null);
  const [userPermissions, setUserPermissions] = useState<string[]>([]);
  const [isPlatformTenant, setIsPlatformTenant] = useState<boolean>(false);
  const [sessionReady, setSessionReady] = useState<boolean>(false);
  const [copiedPortalLink, setCopiedPortalLink] = useState(false);
  const [qrModalOpen, setQrModalOpen] = useState(false);
  const { theme, setTheme, resolvedTheme } = useTheme();
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  // Sidebar Modes & Layout
  const [isCollapsed, setIsCollapsed] = useState(false); // 72px rail on desktop
  const [isDrawerOpen, setIsDrawerOpen] = useState(false); // Mobile / tablet drawer
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);
  const { isShortcutsOpen, setIsShortcutsOpen } = useGlobalKeyboardNavigation();
  const [paletteQuery, setPaletteQuery] = useState('');
  const [palettePatients, setPalettePatients] = useState<any[]>([]);
  const [isPaletteSearching, setIsPaletteSearching] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  // Dropdown States
  const [isHospitalMenuOpen, setIsHospitalMenuOpen] = useState(false);
  const buildInfo = useLiveBuildInfo();
  const [isNotificationsOpen, setIsNotificationsOpen] = useState(false);
  const [isUserMenuOpen, setIsUserMenuOpen] = useState(false);

  // Customer License Status Banner
  const [licenseStatus, setLicenseStatus] = useState<any>(null);
  const [dismissExpiringBanner, setDismissExpiringBanner] = useState(false);

  // Live Badges State from API
  const [badges, setBadges] = useState<{
    queue: number;
    lab: number;
    emergency: number;
    criticalAlerts: number;
    alertItems?: any[];
  }>({
    queue: 0,
    lab: 0,
    emergency: 0,
    criticalAlerts: 0,
    alertItems: [],
  });
  const [inAppNotifs, setInAppNotifs] = useState<any[]>([]);

  // Active hospital branch state
  const [allowedBranches, setAllowedBranches] = useState<Array<{ id: string; name: string; displayName: string }>>([]);
  const [selectedBranch, setSelectedBranch] = useState<{ id: string; displayName: string }>({
    id: '',
    displayName: '',
  });
  const [branchReady, setBranchReady] = useState(false);

  // Group Open/Closed states (per user)
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});

  // Pinned favorites (up to 6, per user)
  const [pinnedRoutes, setPinnedRoutes] = useState<string[]>([]);

  // Keyboard navigation focus index ref
  const navListRef = useRef<HTMLDivElement>(null);

  // Reduced motion preference
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
      setPrefersReducedMotion(mediaQuery.matches);
      const listener = (e: MediaQueryListEvent) => setPrefersReducedMotion(e.matches);
      mediaQuery.addEventListener('change', listener);
      return () => mediaQuery.removeEventListener('change', listener);
    }
  }, []);

  // Session data (user, modules, branches) is loaded once, then refreshed at most once a minute
  // on navigation or when the tab regains focus, instead of on every page change.
  const lastSessionSyncRef = useRef(0);
  const [sessionSyncTick, setSessionSyncTick] = useState(0);
  useEffect(() => {
    const onFocus = () => {
      if (Date.now() - lastSessionSyncRef.current > 60_000) setSessionSyncTick((t) => t + 1);
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  // 1. Initial Load: Auth, User, Capabilities, Preferences
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const rawSessionUser = localStorage.getItem('hms_user');
    if (!rawSessionUser) {
      window.location.href = '/login?redirect=' + encodeURIComponent(pathname);
      return;
    }
    const isFirstSync = lastSessionSyncRef.current === 0;
    if (!isFirstSync && Date.now() - lastSessionSyncRef.current < 60_000) return;
    lastSessionSyncRef.current = Date.now();

    // Load cached user if available
    let cachedUserId = 'default';
    let cachedIsPlatform = false;
    let hasCachedUserAndModules = false;
    try {
      const rawUser = localStorage.getItem('hms_user');
      let parsedUser: any = null;
      if (rawUser) {
        parsedUser = JSON.parse(rawUser);
        setCurrentUser(parsedUser);
        if (parsedUser.id) cachedUserId = parsedUser.id;
        if (parsedUser.permissions) setUserPermissions(parsedUser.permissions);
        if (typeof parsedUser.isPlatformTenant === 'boolean') {
          cachedIsPlatform = parsedUser.isPlatformTenant;
          setIsPlatformTenant(parsedUser.isPlatformTenant);
        }
      }
      const rawModules = localStorage.getItem('hms_enabled_modules');
      if (rawModules) {
        const parsedModules = JSON.parse(rawModules);
        if (Array.isArray(parsedModules)) {
          setEnabledModules(parsedModules);
          if (parsedUser) hasCachedUserAndModules = true;
        }
      } else if (Array.isArray(parsedUser?.enabledModules)) {
        setEnabledModules(parsedUser.enabledModules);
        hasCachedUserAndModules = true;
      }
    } catch {}

    // If cached user + module list are already available from login/previous load,
    // render the workspace immediately (with page skeletons) while refreshing in background.
    if (hasCachedUserAndModules) {
      setSessionReady(true);
    }

    // Synchronously restore sidebar preferences for cached user to avoid reload race conditions
    try {
      const savedCollapsed = localStorage.getItem(`hms_sidebar_collapsed_${cachedUserId}`);
      if (savedCollapsed !== null) {
        setIsCollapsed(savedCollapsed === 'true');
      }

      const savedPinned = localStorage.getItem(`hms_sidebar_pinned_${cachedUserId}`);
      if (savedPinned) {
        try {
          setPinnedRoutes(JSON.parse(savedPinned));
        } catch {}
      }

      const savedGroups = localStorage.getItem(`hms_sidebar_groups_${cachedUserId}`);
      if (savedGroups) {
        try {
          setOpenGroups(JSON.parse(savedGroups));
        } catch {}
      }
    } catch {}

    // Load active branch from storage or cached user immediately so header & selector never flash "Loading branch..."
    const savedBranchName = localStorage.getItem('hms_selected_branch');
    const savedBranchId = localStorage.getItem('hms_selected_branch_id') || '';
    if (savedBranchId && savedBranchName) {
      setSelectedBranch({ id: savedBranchId, displayName: savedBranchName });
      setBranchReady(true);
    } else if (hasCachedUserAndModules) {
      try {
        const rawUser = localStorage.getItem('hms_user');
        const parsed = rawUser ? JSON.parse(rawUser) : null;
        if (parsed?.branchId) {
          const bName = parsed.branchName || 'Assigned Branch';
          setSelectedBranch({ id: parsed.branchId, displayName: bName });
          setBranchReady(true);
        } else if (
          parsed?.roles?.includes('Hospital Admin') ||
          parsed?.roles?.includes('System Administrator') ||
          parsed?.roles?.includes('Super Admin')
        ) {
          setSelectedBranch({ id: 'all', displayName: 'All Branches' });
          setBranchReady(true);
        }
      } catch {}
    }

    // Fetch user details, capabilities, branches & license status in parallel
    const unlockTimer = setTimeout(() => {
      setBranchReady(true);
      setSessionReady(true);
    }, 5000);

    async function initUserSession() {
      try {
        const [meRes, capRes, branchesRes, licRes] = await Promise.all([
          authApi.getMe().catch(() => null),
          authApi.getCapabilities().catch(() => null),
          branchesApi.getAllowedBranches().catch(() => null),
          !cachedIsPlatform ? licensingApi.getStatus().catch(() => null) : Promise.resolve(null),
        ]);

        const userId = meRes?.data?.id || 'default';

        if (meRes?.data) {
          try {
            const pinnedUserId = sessionStorage.getItem('hms_tab_user_id');
            if (pinnedUserId && meRes.data.id && pinnedUserId !== meRes.data.id) {
              clearClientSessionState();
              window.location.href = '/login?reason=session_switched';
              return;
            }
            if (meRes.data.id) sessionStorage.setItem('hms_tab_user_id', meRes.data.id);
            if (meRes.data.tenantId) sessionStorage.setItem('hms_tab_tenant_id', meRes.data.tenantId);
          } catch {}
          if (meRes.data.mustChangePassword && window.location.pathname !== '/account') {
            window.location.href = '/account';
            return;
          }
          setCurrentUser(meRes.data);
          if (meRes.data.permissions) setUserPermissions(meRes.data.permissions);
          if (typeof meRes.data.isPlatformTenant === 'boolean') {
            setIsPlatformTenant(meRes.data.isPlatformTenant);
          }
          try {
            localStorage.setItem('hms_user', JSON.stringify(meRes.data));
          } catch {}
        }

        if (Array.isArray(capRes?.data?.enabledModules)) {
          setEnabledModules(capRes.data.enabledModules);
          localStorage.setItem('hms_enabled_modules', JSON.stringify(capRes.data.enabledModules));
        } else if (!capRes) {
          // Allow next navigation/focus to retry capabilities fetch if this transient call failed.
          lastSessionSyncRef.current = 0;
        }
        if (typeof capRes?.data?.isPlatformTenant === 'boolean') {
          setIsPlatformTenant(capRes.data.isPlatformTenant);
        }

        const isPlatUser =
          capRes?.data?.isPlatformTenant === true || meRes?.data?.isPlatformTenant === true;
        if (!isPlatUser && licRes?.data) {
          setLicenseStatus(licRes.data);
        }

        const rolesList: string[] = meRes?.data?.roles || [];
        const isBranchAdminUser =
          rolesList.includes('Hospital Admin') ||
          rolesList.includes('System Administrator') ||
          rolesList.includes('Super Admin');

        if (branchesRes?.data && Array.isArray(branchesRes.data) && branchesRes.data.length > 0) {
          setAllowedBranches(branchesRes.data);
          const currentSavedId = localStorage.getItem('hms_selected_branch_id');
          if (currentSavedId === 'all' && isBranchAdminUser) {
            setSelectedBranch({ id: 'all', displayName: 'All Branches' });
            localStorage.setItem('hms_selected_branch', 'All Branches');
          } else {
            const matched = branchesRes.data.find((b: any) => b.id === currentSavedId);
            if (matched) {
              setSelectedBranch(matched);
              localStorage.setItem('hms_selected_branch', matched.displayName);
            } else {
              const defaultBranch =
                branchesRes.data.find((b: any) => b.id === meRes?.data?.branchId) || branchesRes.data[0];
              setSelectedBranch(defaultBranch);
              localStorage.setItem('hms_selected_branch_id', defaultBranch.id);
              localStorage.setItem('hms_selected_branch', defaultBranch.displayName);
            }
          }
        } else if (meRes?.data?.branchId) {
          const fallbackName = meRes.data.branchName || 'Assigned Branch';
          setSelectedBranch({ id: meRes.data.branchId, displayName: fallbackName });
          localStorage.setItem('hms_selected_branch_id', meRes.data.branchId);
          localStorage.setItem('hms_selected_branch', fallbackName);
        } else if (isBranchAdminUser) {
          setSelectedBranch({ id: 'all', displayName: 'All Branches' });
          localStorage.setItem('hms_selected_branch_id', 'all');
          localStorage.setItem('hms_selected_branch', 'All Branches');
        }
        setBranchReady(true);

        // Restore collapsed preference
        const savedCollapsed = localStorage.getItem(`hms_sidebar_collapsed_${userId}`);
        if (savedCollapsed !== null) {
          setIsCollapsed(savedCollapsed === 'true');
        }

        // Restore pinned routes
        const savedPinned = localStorage.getItem(`hms_sidebar_pinned_${userId}`);
        if (savedPinned) {
          try {
            setPinnedRoutes(JSON.parse(savedPinned));
          } catch {}
        }

        // Restore group open states
        const savedGroups = localStorage.getItem(`hms_sidebar_groups_${userId}`);
        if (savedGroups) {
          try {
            setOpenGroups(JSON.parse(savedGroups));
          } catch {}
        }
      } catch {
        // Fallback gracefully to default state
      } finally {
        clearTimeout(unlockTimer);
        setBranchReady(true);
        setSessionReady(true);
      }
    }

    initUserSession();
    return () => clearTimeout(unlockTimer);
  }, [pathname, sessionSyncTick]);

  // 2. Poll / Fetch Live Badges from API
  useEffect(() => {
    let isMounted = true;
    async function fetchBadges() {
      try {
        const [res, notifRes] = await Promise.all([
          platformServiceApi.getSidebarBadges(),
          platformServiceApi.getNotifications().catch(() => null),
        ]);
        if (res?.data && isMounted) {
          const nextBadges = {
            queue: Number(res.data.queue) || 0,
            lab: Number(res.data.lab) || 0,
            emergency: Number(res.data.emergency) || 0,
            criticalAlerts: Number(res.data.criticalAlerts) || 0,
            alertItems: Array.isArray(res.data.alertItems) ? res.data.alertItems : [],
          };
          setBadges((prev) =>
            JSON.stringify(prev) === JSON.stringify(nextBadges) ? prev : nextBadges
          );
        }
        if (Array.isArray(notifRes?.data) && isMounted) {
          setInAppNotifs((prev) =>
            JSON.stringify(prev) === JSON.stringify(notifRes.data) ? prev : notifRes.data
          );
        }
      } catch {}
    }

    fetchBadges();
    const handleRefreshBadges = () => {
      void fetchBadges();
    };
    window.addEventListener('hms:refresh-badges', handleRefreshBadges);
    window.addEventListener('focus', handleRefreshBadges);
    const interval = setInterval(() => document.visibilityState === 'visible' && fetchBadges(), 15000); // 15s refresh
    return () => {
      isMounted = false;
      window.removeEventListener('hms:refresh-badges', handleRefreshBadges);
      window.removeEventListener('focus', handleRefreshBadges);
      clearInterval(interval);
    };
  }, []);

  // A hospital admin does not ask for leave here: no menu item, and the page's own link is closed too
  const isHospitalAdmin = (currentUser?.roles || []).some(
    (r: any) => String(typeof r === 'string' ? r : r?.name || '').toUpperCase() === 'HOSPITAL ADMIN'
  );

  // 3. Filter Nav Sections by Enabled Modules & Permissions (wait until sessionReady to avoid CORE-only flicker)
  const visibleNavSections = useMemo(() => {
    if (!sessionReady) return [];
    const userRoles = (currentUser?.roles || []).map((r: any) => String(typeof r === 'string' ? r : r?.name || '').toUpperCase());
    const isDoctorOnly =
      userRoles.some((r: string) => r.includes('DOCTOR')) &&
      !userRoles.some((r: string) => r.includes('ADMIN') || r.includes('RECEPTION'));
    const sections = NAV_SECTIONS.map((section) => {
      const filteredItems = section.items.filter((item) => {
        if (item.platformOnly && !isPlatformTenant) {
          return false;
        }
        // Foundation and platform-only items are not hidden if enabledModules omits enterprise
        if (!item.platformOnly && item.moduleId !== 'foundation') {
          if (!enabledModules || !enabledModules.includes(item.moduleId)) {
            return false;
          }
        }
        // Permission check
        const reqPerms = item.permissions || (item.permission ? [item.permission] : []);
        if (reqPerms.length > 0 && !userHasAnyPermission(userPermissions, currentUser?.roles, reqPerms)) {
          return false;
        }
        const rolesUpper = (currentUser?.roles || []).map((r: any) => String(typeof r === 'string' ? r : r?.name || '').toUpperCase());
        const isPharmacistOnly =
          rolesUpper.length > 0 && rolesUpper.every((r: string) => r.includes('PHARMACIST') && !r.includes('ADMIN'));
        if (isPharmacistOnly && (item.id === 'patients' || item.id === 'procurement')) {
          return false;
        }
        const isDoctorSidebarOnly =
          rolesUpper.some((r: string) => r.includes('DOCTOR')) &&
          !rolesUpper.some((r: string) => r.includes('ADMIN') || r.includes('RECEPTION') || r.includes('NURSE'));
        if (isDoctorSidebarOnly && item.id === 'medical-documents') {
          return false;
        }
        return doctorMayOpen(doctorAccess, item.doctorAreas);
      });

      return {
        ...section,
        items: filteredItems.map((item) =>
          item.id === 'doctor-schedule'
            ? {
                ...item,
                label: isDoctorOnly || userRoles.includes('DOCTOR') ? 'My Schedule & Leave' : 'Doctor Schedules & Leave',
              }
            : item
        ),
      };
    });
    const visibleIds = sections.flatMap((section) => section.items.map((item) => item.id));
    // A doctor's leave is already on "My Schedule & Leave"
    const hideMyLeaves = isHospitalAdmin || (isDoctorOnly && visibleIds.includes('doctor-schedule'));
    return sections
      .map((section) => ({
        ...section,
        items: tidyDoctorMenu(doctorAccess, section.items, visibleIds).filter(
          (item) => !(hideMyLeaves && item.id === 'my-leaves')
        ),
      }))
      .filter((section) => section.items.length > 0); // Hide groups with 0 visible items!
  }, [sessionReady, enabledModules, userPermissions, currentUser, isPlatformTenant, doctorAccess]);

  // Platform super admins work in the platform portal only: never show them a hospital's
  // patient, billing or clinical screens (the API refuses those calls too).
  useEffect(() => {
    if (sessionReady && isPlatformTenant) router.replace('/platform');
  }, [sessionReady, isPlatformTenant, router]);

  // Route Access Guard for direct URL navigation
  const blockReasonFor = useCallback((path: string): 'platform' | 'module' | 'permission' | null => {
    if (!sessionReady) return null;
    if (path === '/dashboard' || path === '/') return null;
    if (isHospitalAdmin && path === '/my-leaves') return 'permission';

    const allRules: RouteAccessRule[] = [
      ...NAV_SECTIONS.flatMap((s) =>
        s.items.map((item) => ({
          prefix: item.route,
          moduleId: item.moduleId,
          permissions: item.permissions || (item.permission ? [item.permission] : []),
          platformOnly: item.platformOnly,
          doctorAreas: item.doctorAreas,
        }))
      ),
      ...EXTRA_ROUTE_RULES,
    ].sort((a, b) => b.prefix.length - a.prefix.length);

    const matchedRule = allRules.find(
      (r) => path === r.prefix || path.startsWith(r.prefix + '/')
    );
    if (!matchedRule) return null;

    if (matchedRule.platformOnly && !isPlatformTenant) {
      return 'platform';
    }
    if (
      !matchedRule.platformOnly &&
      matchedRule.moduleId !== 'foundation' &&
      (!enabledModules || !enabledModules.includes(matchedRule.moduleId))
    ) {
      return 'module';
    }
    if (
      matchedRule.permissions.length > 0 &&
      !userHasAnyPermission(userPermissions, currentUser?.roles, matchedRule.permissions)
    ) {
      return 'permission';
    }
    if (!doctorMayOpen(doctorAccess, matchedRule.doctorAreas)) {
      return 'permission';
    }
    return null;
  }, [sessionReady, pathname, isPlatformTenant, enabledModules, userPermissions, currentUser, doctorAccess, isHospitalAdmin]);
  const routeBlockReason = blockReasonFor(pathname);

  const guideContext = useMemo(() => {
    const roles = currentUser?.roles;
    const isAdmin =
      userPermissions.includes('*') ||
      ['Hospital Admin', 'System Administrator', 'Super Admin'].some((role) => roles?.includes(role));
    const can = (permission: string) => userHasAnyPermission(userPermissions, roles, [permission]);
    return { can, isAdmin, overview: isAdmin || userPermissions.includes('analytics.view') };
  }, [userPermissions, currentUser?.roles]);

  // Flattened list of all visible items
  const allVisibleItems = useMemo(() => {
    return visibleNavSections.flatMap((s) => s.items);
  }, [visibleNavSections]);

  // Active route (no highlight during loading; exact route match only)
  const activeRoute = useMemo(() => {
    if (!sessionReady) return null;
    return getActiveRoute(pathname, allVisibleItems);
  }, [sessionReady, pathname, allVisibleItems]);

  const isBranchAdmin =
    Boolean(currentUser?.roles?.includes('Hospital Admin')) ||
    Boolean(currentUser?.roles?.includes('System Administrator')) ||
    Boolean(currentUser?.roles?.includes('Super Admin'));
  const resolvedBranchLabel =
    selectedBranch.displayName ||
    (isBranchAdmin ? 'All Branches' : allowedBranches[0]?.displayName || 'Assigned Branch');

  // 4. Auto-open the group that contains the current page, and keep only current group open by default
  useEffect(() => {
    if (!activeRoute) return;

    // Find which section contains the active route
    const currentSection = visibleNavSections.find((sec) =>
      sec.items.some((item) => item.route === activeRoute)
    );

    if (currentSection) {
      setOpenGroups((prev) => {
        // If user has not yet interacted with groups (empty prev), open ONLY current group
        if (Object.keys(prev).length === 0) {
          return { [currentSection.title]: true };
        }
        // Otherwise ensure current section is open
        if (!prev[currentSection.title]) {
          const next = { ...prev, [currentSection.title]: true };
          const userId = currentUser?.id || 'default';
          localStorage.setItem(`hms_sidebar_groups_${userId}`, JSON.stringify(next));
          return next;
        }
        return prev;
      });
    }
  }, [activeRoute, visibleNavSections, currentUser]);

  // Toggle group open/close and persist
  const toggleGroup = useCallback(
    (title: string) => {
      setOpenGroups((prev) => {
        const next = { ...prev, [title]: !prev[title] };
        const userId = currentUser?.id || 'default';
        localStorage.setItem(`hms_sidebar_groups_${userId}`, JSON.stringify(next));
        return next;
      });
    },
    [currentUser]
  );

  // Toggle collapsed rail mode and persist
  const toggleCollapsed = useCallback(() => {
    setIsCollapsed((prev) => {
      const next = !prev;
      let uid = currentUser?.id;
      if (!uid && typeof window !== 'undefined') {
        try {
          const u = JSON.parse(localStorage.getItem('hms_user') || '{}');
          if (u.id) uid = u.id;
        } catch {}
      }
      uid = uid || 'default';
      localStorage.setItem(`hms_sidebar_collapsed_${uid}`, String(next));
      localStorage.setItem('hms_sidebar_collapsed', String(next));
      return next;
    });
  }, [currentUser]);

  // Toggle Pinned / Favorite status (max 6)
  const togglePin = useCallback(
    (route: string, e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();

      setPinnedRoutes((prev) => {
        let next: string[];
        if (prev.includes(route)) {
          next = prev.filter((r) => r !== route);
        } else {
          if (prev.length >= 6) return prev; // max 6 pinned
          next = [...prev, route];
        }
        const userId = currentUser?.id || 'default';
        localStorage.setItem(`hms_sidebar_pinned_${userId}`, JSON.stringify(next));
        return next;
      });
    },
    [currentUser]
  );

  // Theme Cycle (Light -> Dark -> System -> Light)
  const cycleTheme = useCallback(() => {
    if (theme === 'system') setTheme('light');
    else if (theme === 'light') setTheme('dark');
    else setTheme('system');
  }, [theme, setTheme]);

  // Sign out
  const performSignOut = useCallback(async (reason?: string) => {
    if (typeof window !== 'undefined') {
      clearClientSessionState();
      await authApi.logout().catch(() => {});
      window.location.replace(reason ? `/login?reason=${encodeURIComponent(reason)}` : '/login');
    }
  }, []);

  const handleSignOut = () => {
    void performSignOut();
  };

  // Prevent browser Back button (bfcache) from showing patient data after sign-out,
  // and end session automatically after 15 minutes of inactivity.
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted || !localStorage.getItem('hms_user')) {
        if (!localStorage.getItem('hms_user')) {
          window.location.replace('/login');
        }
      }
    };
    window.addEventListener('pageshow', onPageShow);

    const idleMs = Number(process.env.NEXT_PUBLIC_IDLE_TIMEOUT_MS) || 60 * 60 * 1000;
    const ACTIVITY_KEY = 'hms_last_activity_at';
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    let lastWrittenAt = 0;

    const scheduleIdleCheck = (delayMs: number) => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        const lastActive = Number(localStorage.getItem(ACTIVITY_KEY) || 0);
        const elapsed = Date.now() - lastActive;
        if (lastActive > 0 && elapsed < idleMs) {
          scheduleIdleCheck(idleMs - elapsed);
          return;
        }
        void performSignOut('inactivity');
      }, delayMs);
    };

    const resetIdleTimer = () => {
      const now = Date.now();
      if (now - lastWrittenAt > 5000) {
        lastWrittenAt = now;
        try {
          localStorage.setItem(ACTIVITY_KEY, String(now));
        } catch {
          // Ignore storage quota errors
        }
      }
      scheduleIdleCheck(idleMs);
    };

    const onStorage = (e: StorageEvent) => {
      if (e.key === ACTIVITY_KEY && e.newValue) {
        scheduleIdleCheck(idleMs);
      }
    };

    const activityEvents = ['mousemove', 'keydown', 'mousedown', 'touchstart', 'scroll'] as const;
    activityEvents.forEach((ev) => window.addEventListener(ev, resetIdleTimer, { passive: true }));
    window.addEventListener('storage', onStorage);
    resetIdleTimer();

    return () => {
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('storage', onStorage);
      activityEvents.forEach((ev) => window.removeEventListener(ev, resetIdleTimer));
      if (idleTimer) clearTimeout(idleTimer);
    };
  }, [performSignOut]);

  // Keyboard navigation & Ctrl+K
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Ctrl+K or Cmd+K -> Command Palette
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setIsCommandPaletteOpen((prev) => !prev);
      }
      // Escape key closes drawer, search, and menus
      if (e.key === 'Escape') {
        if (isDrawerOpen) setIsDrawerOpen(false);
        if (searchQuery) setSearchQuery('');
        if (isHospitalMenuOpen) setIsHospitalMenuOpen(false);
        if (isNotificationsOpen) setIsNotificationsOpen(false);
        if (isUserMenuOpen) setIsUserMenuOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isDrawerOpen, searchQuery, isHospitalMenuOpen, isNotificationsOpen, isUserMenuOpen]);

  // Close mobile drawer on route change
  useEffect(() => {
    setIsDrawerOpen(false);
  }, [pathname]);

  // Pinned items resolved definitions
  const pinnedItems = useMemo(() => {
    return pinnedRoutes
      .map((route) => allVisibleItems.find((item) => item.route === route))
      .filter((item): item is NavItemDef => Boolean(item));
  }, [pinnedRoutes, allVisibleItems]);

  // Filtered navigation items based on search query (matches label, route, id, moduleId, or section title)
  const searchFilteredItems = useMemo(() => {
    const raw = searchQuery.toLowerCase().trim();
    if (!raw) return null;
    const tokens = raw.split(/\s+/).filter(Boolean);
    const results: NavItemDef[] = [];
    for (const section of visibleNavSections) {
      for (const item of section.items) {
        const haystack = `${item.label} ${item.route} ${item.id} ${item.moduleId} ${section.title}`.toLowerCase();
        if (tokens.every((t) => haystack.includes(t))) {
          results.push(item);
        }
      }
    }
    return results;
  }, [searchQuery, visibleNavSections]);

  // Command palette items (plus live authorised patient search)
  const canReadPatients = sessionReady && userHasAnyPermission(userPermissions, currentUser?.roles, ['patients.read']);
  useEffect(() => {
    if (!isCommandPaletteOpen || !canReadPatients) {
      setPalettePatients([]);
      setIsPaletteSearching(false);
      return;
    }
    const q = paletteQuery.trim();
    if (q.length < 2) {
      setPalettePatients([]);
      setIsPaletteSearching(false);
      return;
    }
    let cancelled = false;
    setIsPaletteSearching(true);
    const timer = setTimeout(async () => {
      try {
        const res = await patientsApi.list({ q, limit: 8 });
        if (!cancelled) setPalettePatients(Array.isArray(res?.data) ? res.data : []);
      } catch {
        if (!cancelled) setPalettePatients([]);
      } finally {
        if (!cancelled) setIsPaletteSearching(false);
      }
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isCommandPaletteOpen, canReadPatients, paletteQuery]);

  const commandItems: CommandItem[] = useMemo(() => {
    const items: CommandItem[] = [];
    for (const p of palettePatients) {
      const mobileStr = String(p.mobile || '').trim();
      const maskedMobile = mobileStr.length >= 4 ? `${'*'.repeat(Math.max(4, mobileStr.length - 4))}${mobileStr.slice(-4)}` : '';
      items.push({
        id: `patient-${p.id}`,
        title: `${p.firstName || ''} ${p.lastName || ''}`.trim() || p.mrn,
        subtitle: `MRN: ${p.mrn}${maskedMobile ? ` • ${maskedMobile}` : ''}`,
        category: 'Patients',
        keywords: [p.mrn, p.firstName, p.lastName, p.email].filter(Boolean),
        href: `/patients/${p.id}`,
      });
    }
    for (const section of visibleNavSections) {
      for (const item of section.items) {
        items.push({
          id: item.id,
          title: item.label,
          subtitle: section.title,
          category: 'Navigation',
          href: item.route,
          keywords: [item.label, section.title, item.route],
        });
      }
    }
    // Add quick clinical actions only when corresponding route is accessible
    if (allVisibleItems.some((i) => i.route === '/patients') && userHasAnyPermission(userPermissions, currentUser?.roles, ['patients.create'])) {
      items.push({
        id: 'quick-patient',
        title: 'Register New Patient',
        subtitle: 'Open patient registration intake',
        category: 'Actions',
        href: '/patients',
      });
    }
    if (allVisibleItems.some((i) => i.route === '/appointments') && userHasAnyPermission(userPermissions, currentUser?.roles, ['scheduling.appointments.create'])) {
      items.push({
        id: 'quick-appointment',
        title: 'Book Appointment',
        subtitle: 'Schedule outpatient slot',
        category: 'Actions',
        href: '/appointments',
      });
    }
    if (allVisibleItems.some((i) => i.route === '/operations/emergency') && userHasAnyPermission(userPermissions, currentUser?.roles, ['emergency.triage', 'emergency.board.view'])) {
      items.push({
        id: 'quick-er',
        title: 'Emergency Triage',
        subtitle: 'Register inbound trauma / ER case',
        category: 'Actions',
        href: '/operations/emergency',
      });
    }
    return items;
  }, [visibleNavSections, allVisibleItems, userPermissions, currentUser, palettePatients]);

  const breadcrumbs = useMemo(() => buildBreadcrumbs(pathname), [pathname]);

  const displayName = currentUser?.firstName
    ? `${currentUser.firstName} ${currentUser.lastName || ''}`.trim()
    : !sessionReady
    ? 'Loading...'
    : 'Staff User';
  const displayEmail = currentUser?.email || '';
  const displayRole = currentUser?.roles?.join(' + ') || 'Staff';
  const hospitalProfile = useHospitalProfile();
  const tenantName = (!isPlatformTenant && hospitalProfile?.name) || currentUser?.tenantName || 'HMS';
  const initials = currentUser?.firstName
    ? `${currentUser.firstName[0]}${currentUser.lastName?.[0] || ''}`.toUpperCase()
    : 'U';

  // Badge rendering helper
  const renderBadge = (item: NavItemDef) => {
    if (!item.badgeKey) return null;
    const count = badges[item.badgeKey];
    if (count === null || count === undefined || count <= 0) return null;

    let tooltip = `${count} items`;
    if (item.badgeKey === 'queue') {
      tooltip = `${count} patient${count === 1 ? '' : 's'} waiting today`;
    } else if (item.badgeKey === 'emergency') {
      tooltip = `${count} active open ER patient${count === 1 ? '' : 's'} (all dates, unadmitted)`;
    } else if (item.badgeKey === 'lab') {
      tooltip = `${count} pending lab test${count === 1 ? '' : 's'}`;
    }

    if (item.badgeKey === 'emergency') {
      return (
        <motion.span
          variants={clinicalAlertPulseVariants}
          initial="initial"
          animate="pulse"
          title={tooltip}
          aria-label={tooltip}
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-critical-bg text-critical-text border border-critical-border shadow-xs tabular-nums cursor-help"
        >
          <AlertTriangle className="w-2.5 h-2.5 text-critical" aria-hidden="true" />
          <span>{count}</span>
        </motion.span>
      );
    }

    if (item.badgeKey === 'lab') {
      return (
        <span
          title={tooltip}
          aria-label={tooltip}
          className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-info-bg text-info-text border border-info-border tabular-nums cursor-help"
        >
          {count}
        </span>
      );
    }

    return (
      <span
        title={tooltip}
        aria-label={tooltip}
        className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-surface-subtle text-text-muted border border-border tabular-nums cursor-help"
      >
        {count}
      </span>
    );
  };

  // Keyboard navigation within nav
  const handleNavKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const focusable = navListRef.current?.querySelectorAll<HTMLElement>(
        'a[role="link"], button[role="button"]'
      );
      if (!focusable || focusable.length === 0) return;

      const currentIdx = Array.from(focusable).indexOf(document.activeElement as HTMLElement);
      let nextIdx = 0;
      if (e.key === 'ArrowDown') {
        nextIdx = currentIdx < focusable.length - 1 ? currentIdx + 1 : 0;
      } else {
        nextIdx = currentIdx > 0 ? currentIdx - 1 : focusable.length - 1;
      }
      focusable[nextIdx]?.focus();
    }
  };

  return (
    <div className="min-h-screen bg-background text-text flex transition-colors duration-200">
      {/* Mobile / Tablet Backdrop */}
      {isDrawerOpen && (
        <div
          className="fixed inset-0 z-40 bg-overlay backdrop-blur-xs lg:hidden"
          onClick={() => setIsDrawerOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Sidebar Navigation */}
      <aside
        aria-label="Application Sidebar"
        className={`fixed top-0 bottom-0 left-0 z-50 flex flex-col bg-surface text-text border-r border-border transition-all duration-200 ${
          isDrawerOpen ? 'translate-x-0 w-64' : '-translate-x-full lg:translate-x-0'
        } ${isCollapsed ? 'lg:w-[72px]' : 'lg:w-64'}`}
      >
        {/* Header: Product Logo & Tenant Info & Close Button */}
        <div className={`h-14 flex items-center border-b border-border shrink-0 justify-between px-3.5 ${isCollapsed ? 'lg:justify-center lg:px-0' : ''}`}>
          <Link
            href="/dashboard"
            className="flex items-center gap-2.5 overflow-hidden focus-visible:ring-2 focus-visible:ring-brand rounded-md py-1"
          >
            <div className="w-8 h-8 rounded-lg bg-brand flex items-center justify-center text-brand-foreground shrink-0 shadow-xs">
              <Activity className="w-5 h-5" aria-hidden="true" />
            </div>
            <div className={`overflow-hidden ${isCollapsed ? 'lg:hidden' : ''}`}>
              <span className="font-bold text-sm tracking-tight text-text whitespace-nowrap block leading-tight">
                Enterprise <span className="text-brand">HMS</span>
              </span>
              <span className="text-[10px] text-text-muted truncate block leading-tight">
                {tenantName}
              </span>
            </div>
          </Link>

          {/* Mobile drawer close button */}
          <button
            type="button"
            onClick={() => setIsDrawerOpen(false)}
            aria-label="Close mobile navigation"
            className="lg:hidden text-text-muted hover:text-text p-1 rounded-md"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        {/* Hospital Branch Selector directly under header */}
        {!isCollapsed && (
          <div className="px-3 pt-2 pb-1.5 border-b border-border shrink-0">
            <div className="relative">
              <button
                type="button"
                onClick={() => setIsHospitalMenuOpen((prev) => !prev)}
                aria-expanded={isHospitalMenuOpen}
                aria-label="Select hospital branch"
                className="w-full flex items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-md bg-surface-subtle hover:bg-surface-raised border border-border text-xs text-text transition-colors focus-visible:ring-2 focus-visible:ring-brand"
              >
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  <Building className="w-3.5 h-3.5 text-brand shrink-0" aria-hidden="true" />
                  {!branchReady ? (
                    <span className="h-3.5 w-28 rounded bg-surface-subtle animate-pulse" aria-hidden="true" />
                  ) : (
                    <span className="truncate text-[11px] font-medium" title={resolvedBranchLabel}>{resolvedBranchLabel}</span>
                  )}
                </div>
                <ChevronDown className="w-3 h-3 text-text-muted shrink-0" aria-hidden="true" />
              </button>

              {isHospitalMenuOpen && (
                <div className="absolute left-0 right-0 mt-1 rounded-md border border-border bg-surface-raised p-1 shadow-xl z-50 space-y-0.5">
                  <div className="px-2 py-1 text-[10px] font-semibold text-text-muted uppercase tracking-wider">
                    Hospital Branches
                  </div>
                  {(currentUser?.roles?.includes('Hospital Admin') ||
                    currentUser?.roles?.includes('System Administrator') ||
                    currentUser?.roles?.includes('Super Admin')) && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedBranch({ id: 'all', displayName: 'All Branches' });
                        setIsHospitalMenuOpen(false);
                        localStorage.setItem('hms_selected_branch', 'All Branches');
                        localStorage.setItem('hms_selected_branch_id', 'all');
                        window.location.reload();
                      }}
                      className="w-full flex items-center justify-between px-2 py-1.5 rounded text-left text-xs text-text hover:bg-surface-subtle hover:text-brand transition-colors"
                    >
                      <span className="truncate text-[11px] font-medium">All Branches</span>
                      {selectedBranch.id === 'all' && (
                        <Check className="w-3 h-3 text-brand" aria-hidden="true" />
                      )}
                    </button>
                  )}
                  {allowedBranches.map((branch) => (
                    <button
                      key={branch.id}
                      type="button"
                      onClick={() => {
                        setSelectedBranch(branch);
                        setIsHospitalMenuOpen(false);
                        localStorage.setItem('hms_selected_branch', branch.displayName);
                        localStorage.setItem('hms_selected_branch_id', branch.id);
                        // Trigger immediate badges update and page refresh
                        window.location.reload();
                      }}
                      className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded text-left text-xs text-text hover:bg-surface-subtle hover:text-brand transition-colors"
                      title={branch.displayName}
                    >
                      <span className="truncate text-[11px] min-w-0 flex-1">{branch.displayName}</span>
                      {selectedBranch.id === branch.id && (
                        <Check className="w-3 h-3 text-brand" aria-hidden="true" />
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Search at top of sidebar */}
        <div className="p-2 border-b border-border shrink-0">
          {!isCollapsed ? (
            <div className="relative flex items-center">
              <Search className="w-3.5 h-3.5 text-text-muted absolute left-2.5 pointer-events-none" aria-hidden="true" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search menu..."
                aria-label="Filter menu items"
                className="w-full pl-8 pr-14 py-1.5 bg-surface-subtle border border-border rounded-md text-xs text-text placeholder:text-text-muted focus:outline-hidden focus:ring-1 focus:ring-brand"
              />
              <button
                type="button"
                onClick={() => setIsCommandPaletteOpen(true)}
                className="absolute right-1.5 text-[10px] font-mono px-1.5 py-0.5 rounded bg-surface border border-border text-text-muted hover:text-text"
                title="Open Command Palette (Ctrl+K)"
              >
                Ctrl K
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setIsCommandPaletteOpen(true)}
              aria-label="Search navigation (Ctrl+K)"
              className="w-full p-2 flex items-center justify-center rounded-md hover:bg-surface-subtle text-text-muted hover:text-text focus-visible:ring-2 focus-visible:ring-brand"
            >
              <Search className="w-4 h-4" aria-hidden="true" />
            </button>
          )}
        </div>

        {/* Scrollable Navigation Area with scroll fade mask and custom scrollbar */}
        <div className="relative flex-1 min-h-0 overflow-hidden">
          {/* Soft top gradient fade mask */}
          <div className="pointer-events-none h-3 bg-gradient-to-b from-surface to-transparent absolute top-0 left-0 right-0 z-10" />

          <nav
            ref={navListRef}
            aria-label="Sidebar Navigation"
            onKeyDown={handleNavKeyDown}
            className="h-full overflow-y-auto custom-scrollbar py-2 px-2 space-y-3 text-xs"
          >
            {/* 1. Live Filtered Search Results View */}
            {searchFilteredItems !== null ? (
              <div className="space-y-1">
                <div className="px-2 py-1 text-[11px] font-semibold text-text-muted uppercase tracking-wider flex items-center justify-between">
                  <span>Filtered ({searchFilteredItems.length})</span>
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="text-[10px] text-brand hover:underline"
                  >
                    Clear
                  </button>
                </div>
                {searchFilteredItems.length === 0 ? (
                  <div className="px-3 py-4 text-center text-text-muted text-xs">
                    No matching pages found
                  </div>
                ) : (
                  searchFilteredItems.map((item) => {
                    const isActive = activeRoute === item.route;
                    const IconComponent = ICON_MAP[item.icon] || FileText;

                    return (
                      <Link
                        key={item.id}
                        href={item.route}
                        role="link"
                        aria-current={isActive ? 'page' : undefined}
                        onClick={() => {
                          setSearchQuery('');
                          setIsDrawerOpen(false);
                        }}
                        className={`relative group flex items-center justify-between px-3 py-2 rounded-md transition-colors font-medium focus-visible:ring-2 focus-visible:ring-brand ${
                          isActive
                            ? 'bg-brand/10 text-brand font-semibold shadow-xs'
                            : 'text-text-muted hover:bg-surface-subtle hover:text-text'
                        }`}
                      >
                        {isActive && (
                          <motion.div
                            layoutId="activeNavIndicator"
                            className="absolute inset-0 bg-brand/10 border-l-2 border-brand rounded-md pointer-events-none"
                            transition={MOTION_SPRING}
                          />
                        )}
                        <div className="flex items-center gap-2.5 truncate">
                          <IconComponent className="w-4 h-4 shrink-0 text-text-muted group-hover:text-brand" />
                          <span className="truncate">{item.label}</span>
                        </div>
                        {renderBadge(item)}
                      </Link>
                    );
                  })
                )}
              </div>
            ) : (
              <>
                {/* 2. Pinned Favorites Section (Max 6) */}
                {pinnedItems.length > 0 && (
                  <div className="space-y-0.5 border-b border-border pb-2 mb-2">
                    {!isCollapsed && (
                      <div className="px-2 py-1 text-[11px] font-semibold text-text-muted uppercase tracking-wider flex items-center gap-1.5">
                        <Pin className="w-3 h-3 text-brand" aria-hidden="true" />
                        <span>Pinned ({pinnedItems.length}/6)</span>
                      </div>
                    )}
                    {pinnedItems.map((item) => {
                      const IconComponent = ICON_MAP[item.icon] || FileText;

                      return (
                        <div key={'pinned-' + item.id} className="relative group flex items-center">
                          <Link
                            href={item.route}
                            role="link"
                            className={`relative flex-1 min-w-0 flex items-center ${
                              isCollapsed ? 'justify-center p-2.5' : 'justify-between pl-3 pr-8 py-2'
                            } rounded-md transition-colors font-medium focus-visible:ring-2 focus-visible:ring-brand text-text-muted hover:bg-surface-subtle hover:text-text`}
                          >
                            <div className="flex items-center gap-2.5 truncate">
                              <IconComponent className="w-4 h-4 shrink-0 text-text-muted group-hover:text-brand" />
                              {!isCollapsed && <span className="truncate">{item.label}</span>}
                            </div>
                            {!isCollapsed && renderBadge(item)}
                          </Link>
                          {!isCollapsed && (
                            <button
                              type="button"
                              onClick={(e) => togglePin(item.route, e)}
                              aria-label={`Unpin ${item.label}`}
                              title={`Unpin ${item.label}`}
                              className="absolute right-2 top-1/2 -translate-y-1/2 z-10 opacity-0 group-hover:opacity-100 focus:opacity-100 p-1 rounded text-text-muted hover:text-warning transition-opacity cursor-pointer"
                            >
                              <PinOff className="w-3 h-3" aria-hidden="true" />
                            </button>
                          )}

                          {/* Accessible tooltip when collapsed */}
                          {isCollapsed && (
                            <div
                              role="tooltip"
                              className="absolute left-[76px] top-1/2 -translate-y-1/2 z-50 px-2.5 py-1 rounded-md bg-surface-raised border border-border text-text text-xs whitespace-nowrap shadow-xl opacity-0 pointer-events-none group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-150"
                            >
                              {item.label}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* 3. Collapsible Navigation Groups (wait for sessionReady so CORE-only never flickers) */}
                {!sessionReady ? (
                  <div className="space-y-2 px-2 py-2" aria-busy="true">
                    {[1, 2, 3, 4, 5].map((i) => (
                      <div key={i} className="h-7 rounded bg-surface-subtle animate-pulse" />
                    ))}
                  </div>
                ) : visibleNavSections.map((section) => {
                  const isOpen = isCollapsed ? false : Boolean(openGroups[section.title]);

                  return (
                    <div key={section.title} className="space-y-0.5">
                      {!isCollapsed ? (
                        <button
                          type="button"
                          role="button"
                          onClick={() => toggleGroup(section.title)}
                          aria-expanded={isOpen}
                          aria-controls={`group-${section.title.replace(/\s+/g, '-')}`}
                          className="w-full flex items-center justify-between px-2.5 py-1.5 rounded text-[11px] font-semibold uppercase tracking-wider text-left transition-colors focus-visible:ring-2 focus-visible:ring-brand text-text-muted hover:text-text hover:bg-surface-subtle"
                        >
                          <span className="truncate">{section.title}</span>
                          <ChevronDown
                            className={`w-3.5 h-3.5 shrink-0 transition-transform duration-200 ${
                              isOpen ? 'transform rotate-180 text-brand' : 'text-text-muted'
                            }`}
                            aria-hidden="true"
                          />
                        </button>
                      ) : null}

                      {/* Group Items (expanded or collapsed rail) */}
                      {isCollapsed ? (
                        <div className="space-y-1">
                          {section.items.map((item) => {
                            const isActive = activeRoute === item.route;
                            const IconComponent = ICON_MAP[item.icon] || FileText;

                            return (
                              <div key={item.id} className="relative group">
                                <Link
                                  href={item.route}
                                  role="link"
                                  aria-current={isActive ? 'page' : undefined}
                                  className={`relative flex items-center justify-center p-2.5 rounded-md transition-colors font-medium focus-visible:ring-2 focus-visible:ring-brand ${
                                    isActive
                                      ? 'bg-brand/10 border-l-2 border-brand text-brand font-semibold shadow-xs'
                                      : 'text-text-muted hover:bg-surface-subtle hover:text-text'
                                  }`}
                                >
                                  <IconComponent className="w-5 h-5 shrink-0 group-hover:text-brand" />
                                </Link>

                                {/* Floating tooltip for icon-rail mode */}
                                <div
                                  role="tooltip"
                                  className="absolute left-[76px] top-1/2 -translate-y-1/2 z-50 px-2.5 py-1 rounded-md bg-surface-raised border border-border text-text text-xs whitespace-nowrap shadow-xl opacity-0 pointer-events-none group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-150 flex items-center gap-2"
                                >
                                  <span>{item.label}</span>
                                  {renderBadge(item)}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <AnimatePresence initial={false}>
                          {isOpen && (
                            <motion.div
                              id={`group-${section.title.replace(/\s+/g, '-')}`}
                              initial={prefersReducedMotion ? { opacity: 0 } : { height: 0, opacity: 0 }}
                              animate={prefersReducedMotion ? { opacity: 1 } : { height: 'auto', opacity: 1 }}
                              exit={prefersReducedMotion ? { opacity: 0 } : { height: 0, opacity: 0 }}
                              transition={{
                                duration: MOTION_DURATIONS.normal,
                                ease: MOTION_EASINGS.standard,
                              }}
                              className="overflow-hidden space-y-0.5 pt-0.5"
                            >
                              {section.items.map((item) => {
                                const isActive = activeRoute === item.route;
                                const isPinned = pinnedRoutes.includes(item.route);
                                const IconComponent = ICON_MAP[item.icon] || FileText;

                                return (
                                  <div key={item.id} className="relative group flex items-center">
                                    <Link
                                      href={item.route}
                                      role="link"
                                      aria-current={isActive ? 'page' : undefined}
                                      className={`relative flex-1 min-w-0 flex items-center justify-between pl-3 pr-8 py-2 rounded-md transition-colors font-medium focus-visible:ring-2 focus-visible:ring-brand ${
                                        isActive
                                          ? 'bg-brand/10 border-l-2 border-brand text-brand font-semibold shadow-xs'
                                          : 'text-text-muted hover:bg-surface-subtle hover:text-text'
                                      }`}
                                    >
                                      <div className="flex items-center gap-2.5 truncate">
                                        <IconComponent className="w-4 h-4 shrink-0 text-text-muted group-hover:text-brand" />
                                        <span className="truncate">{item.label}</span>
                                      </div>
                                      {renderBadge(item)}
                                    </Link>
                                    <button
                                      type="button"
                                      onClick={(e) => togglePin(item.route, e)}
                                      aria-label={isPinned ? `Unpin ${item.label}` : `Pin ${item.label}`}
                                      title={isPinned ? `Unpin ${item.label}` : `Pin ${item.label}`}
                                      className={`absolute right-2 top-1/2 -translate-y-1/2 z-10 p-1 rounded transition-opacity cursor-pointer ${
                                        isPinned
                                          ? 'text-brand opacity-100'
                                          : 'opacity-0 group-hover:opacity-100 focus:opacity-100 text-text-muted hover:text-brand'
                                      }`}
                                    >
                                      <Pin className="w-3 h-3" aria-hidden="true" />
                                    </button>
                                  </div>
                                );
                              })}
                            </motion.div>
                          )}
                        </AnimatePresence>
                      )}
                    </div>
                  );
                })}
              </>
            )}
          </nav>

          {/* Soft bottom gradient fade mask */}
          <div className="pointer-events-none h-4 bg-gradient-to-t from-surface to-transparent absolute bottom-0 left-0 right-0 z-10" />
        </div>

        {/* Footer: User Card & Dropdown Menu */}
        <div className="p-2.5 border-t border-border shrink-0 relative bg-surface z-20">
          <button
            type="button"
            onClick={() => setIsUserMenuOpen((prev) => !prev)}
            aria-expanded={isUserMenuOpen}
            aria-label="User profile and account settings"
            className="w-full flex items-center justify-between p-1.5 rounded-lg hover:bg-surface-subtle transition-colors focus-visible:ring-2 focus-visible:ring-brand text-left cursor-pointer"
          >
            <div className="flex items-center gap-2.5 truncate">
              <div className="w-8 h-8 rounded-full bg-brand text-brand-foreground flex items-center justify-center text-xs font-bold shrink-0">
                {initials}
              </div>
              {!isCollapsed && (
                <div className="overflow-hidden">
                  <div className="text-xs font-semibold text-text truncate">
                    {sessionReady ? displayName : 'Loading...'}
                  </div>
                  <div className="text-[10px] text-text-muted truncate">
                    {sessionReady
                      ? `${displayRole} • ${branchReady ? resolvedBranchLabel : 'Loading branch...'}`
                      : 'Restoring session...'}
                  </div>
                </div>
              )}
            </div>
            {!isCollapsed && (
              <ChevronDown className="w-3.5 h-3.5 text-text-muted shrink-0" aria-hidden="true" />
            )}
          </button>

          {/* User popup dropdown */}
          {isUserMenuOpen && (
            <div
              className={`absolute rounded-lg border border-border bg-surface-raised p-1.5 shadow-2xl z-50 space-y-1 text-xs ${
                isCollapsed ? 'left-full ml-2 bottom-2 w-56' : 'bottom-16 left-2 right-2'
              }`}
            >
              <div className="px-2.5 py-2 border-b border-border">
                <div className="font-semibold text-text">{displayName}</div>
                <div className="text-[11px] text-text-muted truncate">{displayEmail}</div>
                <span className="inline-block mt-1 text-[10px] font-medium px-1.5 py-0.5 rounded bg-brand/10 text-brand border border-brand/20">
                  {displayRole}
                </span>
              </div>

              {userHasAnyPermission(userPermissions, currentUser?.roles, ['roles.assign', 'roles.create', 'roles.update', 'staff.create', 'staff.update']) && (
                <Link
                  href="/users"
                  className="flex items-center gap-2 px-2.5 py-1.5 rounded text-text hover:bg-surface-subtle"
                  onClick={() => setIsUserMenuOpen(false)}
                >
                  <Users className="w-3.5 h-3.5 text-text-muted" aria-hidden="true" />
                  <span>Profile & Roles</span>
                </Link>
              )}

              <Link
                href="/account"
                className="flex items-center gap-2 px-2.5 py-1.5 rounded text-text hover:bg-surface-subtle"
                onClick={() => setIsUserMenuOpen(false)}
              >
                <ShieldCheck className="w-3.5 h-3.5 text-text-muted" aria-hidden="true" />
                <span>My Account</span>
              </Link>

              {(['page', 'all'] as const).map((what) => (
                <button
                  key={what}
                  type="button"
                  onClick={() => {
                    setIsUserMenuOpen(false);
                    setIsDrawerOpen(false);
                    showGuide(what);
                  }}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded text-text hover:bg-surface-subtle text-left cursor-pointer"
                >
                  <HelpCircle className="w-3.5 h-3.5 text-text-muted" aria-hidden="true" />
                  <span>{what === 'page' ? 'Guide: this page' : 'Guide: all pages'}</span>
                </button>
              ))}

              {/* Theme selection */}
              <div className="px-2 py-1.5 space-y-1.5 border-t border-border">
                <div className="flex items-center justify-between text-[11px] font-medium text-text-muted">
                  <span>Theme</span>
                  <span className="capitalize text-[10px] font-semibold text-text">{mounted ? theme : 'system'}</span>
                </div>
                <div className="grid grid-cols-3 gap-1 bg-surface-subtle p-1 rounded-md border border-border">
                  <button
                    type="button"
                    onClick={() => setTheme('light')}
                    className={`flex items-center justify-center gap-1 py-1 px-1 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                      mounted && theme === 'light'
                        ? 'bg-surface text-brand font-semibold shadow-xs'
                        : 'text-text-muted hover:text-text'
                    }`}
                    aria-label="Set light theme"
                  >
                    <Sun className="w-3 h-3 text-warning" aria-hidden="true" />
                    <span>Light</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setTheme('dark')}
                    className={`flex items-center justify-center gap-1 py-1 px-1 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                      mounted && theme === 'dark'
                        ? 'bg-surface text-brand font-semibold shadow-xs'
                        : 'text-text-muted hover:text-text'
                    }`}
                    aria-label="Set dark theme"
                  >
                    <Moon className="w-3 h-3 text-brand" aria-hidden="true" />
                    <span>Dark</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setTheme('system')}
                    className={`flex items-center justify-center gap-1 py-1 px-1 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                      mounted && theme === 'system'
                        ? 'bg-surface text-brand font-semibold shadow-xs'
                        : 'text-text-muted hover:text-text'
                    }`}
                    aria-label="Set system theme"
                  >
                    <Monitor className="w-3 h-3 text-brand" aria-hidden="true" />
                    <span>System</span>
                  </button>
                </div>
              </div>

              {/* Sign out */}
              <button
                type="button"
                onClick={handleSignOut}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded text-critical hover:bg-critical-bg text-left cursor-pointer border-t border-border pt-1.5"
              >
                <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Sign Out</span>
              </button>
            </div>
          )}

          <div
            className={`mt-2 pt-1.5 border-t border-border/60 text-[10px] font-mono text-text-muted ${
              isCollapsed ? 'text-center' : 'px-1.5 flex items-center justify-between gap-1'
            }`}
            title={`Build ${buildInfo.displayVersion}${buildInfo.formattedBuildDate ? ` · ${buildInfo.formattedBuildDate}` : ''}`}
            data-testid="sidebar-build-version"
          >
            {isCollapsed ? (
              <span>v{buildInfo.version}</span>
            ) : (
              <>
                <span className="truncate">{buildInfo.displayVersion}</span>
                {buildInfo.formattedBuildDate && (
                  <span className="truncate opacity-80">{buildInfo.formattedBuildDate.split(',')[0]}</span>
                )}
              </>
            )}
          </div>
        </div>
      </aside>

      {/* Main Layout Area */}
      <div
        className={`flex-1 flex flex-col min-w-0 transition-all duration-200 ${
          isCollapsed ? 'lg:ml-[72px]' : 'lg:ml-64'
        }`}
      >
        {/* Sticky Topbar Header */}
        <header className="h-14 bg-surface border-b border-border sticky top-0 z-30 flex items-center justify-between px-3 sm:px-4 lg:px-6">
          <div className="flex items-center gap-3 min-w-0">
            {/* Mobile / Tablet Drawer Trigger */}
            <button
              type="button"
              onClick={() => setIsDrawerOpen(true)}
              aria-label="Open navigation menu"
              className="p-1.5 rounded-md text-text-muted hover:text-text hover:bg-surface-subtle lg:hidden focus-visible:ring-2 focus-visible:ring-brand"
            >
              <Menu className="w-5 h-5" aria-hidden="true" />
            </button>

            {/* Desktop Collapse Toggle */}
            <button
              type="button"
              onClick={toggleCollapsed}
              aria-label={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              className="hidden lg:flex p-1.5 rounded-md text-text-muted hover:text-text hover:bg-surface-subtle transition-colors focus-visible:ring-2 focus-visible:ring-brand"
            >
              {isCollapsed ? (
                <PanelLeftOpen className="w-5 h-5" aria-hidden="true" />
              ) : (
                <PanelLeftClose className="w-5 h-5" aria-hidden="true" />
              )}
            </button>

            {/* Topbar Hospital Branch Display */}
            <div className="flex items-center gap-1.5 text-xs font-semibold text-text min-w-0">
              <Building className="w-3.5 h-3.5 text-brand shrink-0" aria-hidden="true" />
              {!branchReady ? (
                <span className="h-3.5 w-32 rounded bg-surface-subtle animate-pulse" aria-hidden="true" />
              ) : (
                <span className="truncate max-w-[200px] sm:max-w-none">{resolvedBranchLabel}</span>
              )}
            </div>
          </div>

          {/* Right Header Utilities */}
          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            {/* Global Search / Command Palette Trigger */}
            <button
              type="button"
              onClick={() => setIsCommandPaletteOpen(true)}
              aria-label="Open command search palette (Ctrl+K)"
              className="flex items-center gap-2 text-xs text-text-muted hover:text-text bg-surface-subtle hover:bg-surface-raised border border-border rounded-md px-2.5 py-1.5 transition-colors focus-visible:ring-2 focus-visible:ring-brand cursor-pointer"
            >
              <Search className="w-3.5 h-3.5 text-text-muted" aria-hidden="true" />
              <span className="hidden sm:inline font-medium">Quick jump to module...</span>
              <kbd className="hidden sm:inline-block text-[10px] font-mono px-1.5 py-0.5 rounded bg-surface text-text-muted border border-border">
                Ctrl K
              </kbd>
            </button>

            {/* Notification Center */}
            <div className="relative">
              {(() => {
                const rawAlertItems = Array.isArray(badges.alertItems) ? badges.alertItems : [];
                const seenAlertKeys = new Set<string>();
                const alertItems = rawAlertItems.filter((al: any) => {
                  const key = `${al.sourceType || 'ALERT'}-${al.id}`;
                  if (seenAlertKeys.has(key)) return false;
                  seenAlertKeys.add(key);
                  return true;
                });
                const dedupedInApp = inAppNotifs.filter((n) => {
                  if (alertItems.length > 0 && (n.title?.includes('NEWS2') || n.title?.toLowerCase().includes('critical'))) {
                    return false;
                  }
                  return true;
                });
                const unreadNotifs = dedupedInApp.filter((n) => !n.isRead);
                // Rows that open a page this doctor does not have are left out
                const showEmergencyRow = badges.emergency > 0 && doctorMayOpen(doctorAccess, ['EMERGENCY']);
                const showLabRow = badges.lab > 0 && doctorMayOpen(doctorAccess, ['LABORATORY']);
                const canOpenAlertLink = (link?: string) =>
                  link?.startsWith('/laboratory')
                    ? doctorMayOpen(doctorAccess, ['LABORATORY'])
                    : link?.startsWith('/ipd/')
                      ? doctorMayOpen(doctorAccess, ['INPATIENT', 'ICU'])
                      : true;
                const queueRowsCount =
                  (showEmergencyRow ? 1 : 0) +
                  (showLabRow ? 1 : 0) +
                  (badges.queue > 0 ? 1 : 0);
                const criticalDisplayCount =
                  alertItems.length > 0 ? alertItems.length : badges.criticalAlerts > 0 ? 1 : 0;
                const bellTotalCount = criticalDisplayCount + queueRowsCount + unreadNotifs.length;
                const hasAnyItems = bellTotalCount > 0 || dedupedInApp.length > 0;
                return (
                  <>
              <button
                type="button"
                onClick={() => {
                  setIsNotificationsOpen((prev) => {
                    const next = !prev;
                    if (next) {
                      platformServiceApi
                        .getNotifications()
                        .then((r) => {
                          if (Array.isArray(r?.data)) setInAppNotifs(r.data);
                        })
                        .catch(() => {});
                    }
                    return next;
                  });
                }}
                aria-expanded={isNotificationsOpen}
                aria-label={`View clinical alerts (${bellTotalCount} alerts)`}
                className="relative p-2 rounded-md text-text-muted hover:text-text hover:bg-surface-subtle transition-colors focus-visible:ring-2 focus-visible:ring-brand cursor-pointer"
              >
                <Bell className="w-4 h-4" aria-hidden="true" />
                {bellTotalCount > 0 && (
                  <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full bg-critical text-brand-foreground text-[10px] font-bold flex items-center justify-center leading-none">
                    {bellTotalCount}
                  </span>
                )}
              </button>

              {isNotificationsOpen && (
                <>
                  <div
                    className="fixed inset-0 z-40"
                    aria-hidden="true"
                    onClick={() => setIsNotificationsOpen(false)}
                  />
                  <div className="absolute right-0 mt-1.5 w-[min(22rem,calc(100vw-2rem))] rounded-lg border border-border bg-surface-raised p-3 shadow-xl z-50 space-y-2 max-h-[75vh] overflow-y-auto">
                  <div className="flex items-center justify-between border-b border-border pb-2">
                    <span className="text-xs font-semibold text-text flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 text-critical" aria-hidden="true" />
                      <span>Notifications &amp; Alerts</span>
                    </span>
                    <div className="flex items-center gap-1.5">
                      <Badge variant={criticalDisplayCount > 0 ? 'critical' : 'info'} size="sm">
                        {bellTotalCount} Active
                      </Badge>
                      <button
                        type="button"
                        onClick={() => setIsNotificationsOpen(false)}
                        className="p-0.5 rounded text-text-muted hover:text-text hover:bg-surface-subtle"
                        aria-label="Close notifications"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  <div className="space-y-1.5 text-xs">
                    {!hasAnyItems ? (
                      <div className="p-3 text-center text-text-muted text-xs">
                        All queues and clinical alerts are clear.
                      </div>
                    ) : (
                      <>
                        {alertItems.length > 0 ? (
                          alertItems.map((al: any) => (
                            <div
                              key={`${al.sourceType}-${al.id}`}
                              className="p-2 rounded bg-critical-bg border border-critical-border text-critical-text flex items-start justify-between gap-2"
                            >
                              <Link
                                href={
                                  canOpenAlertLink(al.deepLink)
                                    ? al.deepLink || '/dashboard'
                                    : `/patients/${al.patientId}`
                                }
                                onClick={() => setIsNotificationsOpen(false)}
                                className="flex-1 min-w-0 hover:opacity-90"
                              >
                                <div className="font-semibold flex items-center justify-between gap-1">
                                  <span className="truncate">{al.patientName} ({al.patientMrn})</span>
                                  <span className="text-[10px] font-mono shrink-0">{al.severity}</span>
                                </div>
                                <div className="text-[11px] opacity-90 truncate">{al.title}</div>
                                <div className="text-[10px] opacity-75 mt-0.5">
                                  {al.sourceRecord} &bull; {formatDateTimeIN(al.createdAt)}
                                </div>
                              </Link>
                              {al.sourceType === 'LAB_CRITICAL' && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    void laboratoryApi
                                      .acknowledgeCritical(al.id, {
                                        method: 'PORTAL',
                                        actionTaken: 'Acknowledged via clinical alert bell',
                                      })
                                      .then(() => {
                                        invalidateClientGetCache('/laboratory');
                                        invalidateClientGetCache('/platform/sidebar-badges');
                                        setBadges((prev) => ({
                                          ...prev,
                                          criticalAlerts: Math.max(0, prev.criticalAlerts - 1),
                                          alertItems: (prev.alertItems || []).filter((x: any) => x.id !== al.id),
                                        }));
                                        if (typeof window !== 'undefined') {
                                          window.dispatchEvent(new Event('hms:refresh-badges'));
                                          window.dispatchEvent(new Event('hms:refresh-lab'));
                                        }
                                      })
                                      .catch(() => {});
                                  }}
                                  className="shrink-0 px-2 py-1 rounded bg-critical text-brand-foreground text-[10px] font-semibold hover:opacity-90 cursor-pointer"
                                >
                                  Ack
                                </button>
                              )}
                            </div>
                          ))
                        ) : badges.criticalAlerts > 0 ? (
                          <Link
                            href="/laboratory"
                            onClick={() => setIsNotificationsOpen(false)}
                            className="block p-2 rounded bg-critical-bg border border-critical-border text-critical-text hover:opacity-90"
                          >
                            <div className="font-semibold flex items-center gap-1">
                              <AlertTriangle className="w-3 h-3 text-critical" />
                              <span>{badges.criticalAlerts} Critical Clinical Alert{badges.criticalAlerts === 1 ? '' : 's'}</span>
                            </div>
                            <div className="text-[11px] opacity-90">Click to review &amp; acknowledge.</div>
                          </Link>
                        ) : null}
                        {showEmergencyRow && (
                          <Link
                            href="/operations/emergency"
                            onClick={() => setIsNotificationsOpen(false)}
                            className="block p-2 rounded bg-warning-bg border border-warning-border text-warning-text hover:opacity-90"
                          >
                            <div className="font-semibold">{badges.emergency} Active Emergency Case{badges.emergency === 1 ? '' : 's'}</div>
                            <div className="text-[11px] opacity-90">Open Emergency / Triage Board</div>
                          </Link>
                        )}
                        {showLabRow && (
                          <Link
                            href="/laboratory/worklist"
                            onClick={() => setIsNotificationsOpen(false)}
                            className="block p-2 rounded bg-info-bg border border-info-border text-info-text hover:opacity-90"
                          >
                            <div className="font-semibold">{badges.lab} Pending Lab Order{badges.lab === 1 ? '' : 's'}</div>
                            <div className="text-[11px] opacity-90">Open Laboratory Worklist</div>
                          </Link>
                        )}
                        {badges.queue > 0 && (
                          <Link
                            href="/queue"
                            onClick={() => setIsNotificationsOpen(false)}
                            className="block p-2 rounded bg-surface-subtle border border-border text-text hover:bg-surface"
                          >
                            <div className="font-semibold">{badges.queue} Patient{badges.queue === 1 ? '' : 's'} Waiting in OPD Queue</div>
                            <div className="text-[11px] text-text-muted">Open Live Queue Board</div>
                          </Link>
                        )}
                        {dedupedInApp.slice(0, 6).map((n) => {
                          const link = n.deepLink || n.metadata?.link;
                          const targetHref = link && canOpenAlertLink(link) ? link : '/dashboard';
                          return (
                            <div
                              key={n.id}
                              className={`p-2 rounded border ${
                                n.isRead ? 'bg-surface border-border text-text-muted' : 'bg-info-bg/50 border-info-border text-text'
                              }`}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <Link
                                  href={targetHref}
                                  onClick={() => {
                                    setIsNotificationsOpen(false);
                                    if (!n.isRead) {
                                      void platformServiceApi.markNotificationRead(n.id).catch(() => {});
                                      setInAppNotifs((prev) =>
                                        prev.map((item) => (item.id === n.id ? { ...item, isRead: true } : item))
                                      );
                                    }
                                  }}
                                  className="font-semibold hover:underline flex-1"
                                >
                                  {n.title}
                                </Link>
                                {!n.isRead && (
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      try {
                                        await platformServiceApi.markNotificationRead(n.id);
                                        setInAppNotifs((prev) =>
                                          prev.map((item) => (item.id === n.id ? { ...item, isRead: true } : item))
                                        );
                                      } catch {}
                                    }}
                                    className="text-[10px] text-brand hover:underline shrink-0"
                                  >
                                    Mark read
                                  </button>
                                )}
                              </div>
                              <div className="text-[11px] opacity-90 mt-0.5">{n.message}</div>
                              <div className="text-[10px] opacity-75 mt-0.5">
                                {formatDateTimeIN(n.createdAt)}
                              </div>
                            </div>
                          );
                        })}
                      </>
                    )}
                  </div>
                </div>
                </>
              )}
                  </>
                );
              })()}
            </div>

            {currentUser?.tenantCode &&
              (currentUser?.roles?.includes('Hospital Admin') || currentUser?.roles?.includes('Receptionist')) && (
                <div className="flex items-center gap-1.5">
                  <a
                    href={`/hospital=${encodeURIComponent(currentUser.tenantCode)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={`Open Patient Portal: /hospital=${currentUser.tenantCode}`}
                    className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium text-text-muted hover:text-text bg-surface-subtle hover:bg-surface-raised border border-border transition-colors cursor-pointer"
                  >
                    <span>Patient Portal</span>
                  </a>
                  {currentUser?.roles?.includes('Receptionist') && (
                    <button
                      type="button"
                      onClick={() => setQrModalOpen(true)}
                      title="Print Patient Portal QR Code"
                      className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium text-brand bg-brand/10 hover:bg-brand/20 border border-brand/30 transition-colors cursor-pointer"
                    >
                      <span>Print QR</span>
                    </button>
                  )}
                </div>
              )}

            {/* Theme Toggle in Topbar: Icon + Text label, Keyboard accessible */}
            <button
              type="button"
              onClick={cycleTheme}
              aria-label="Toggle visual theme"
              title={`Current theme: ${mounted ? theme : 'system'}. Click to switch theme`}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium text-text-muted hover:text-text bg-surface-subtle hover:bg-surface-raised border border-border transition-colors focus-visible:ring-2 focus-visible:ring-brand cursor-pointer"
            >
              {(!mounted || theme === 'light') && <Sun className="w-3.5 h-3.5 text-warning" aria-hidden="true" />}
              {mounted && theme === 'dark' && <Moon className="w-3.5 h-3.5 text-brand" aria-hidden="true" />}
              {mounted && theme === 'system' && <Monitor className="w-3.5 h-3.5 text-brand" aria-hidden="true" />}
              <span className="capitalize hidden sm:inline">{mounted ? theme : 'Theme'}</span>
            </button>
          </div>
        </header>

        {/* Breadcrumb Trail */}
        <div className="px-6 py-2 bg-surface-subtle border-b border-border">
          <nav aria-label="Breadcrumb" className="flex items-center text-xs text-text-muted">
            <ol className="flex items-center space-x-1.5 list-none p-0 m-0">
              <li>
                <Link
                  href="/dashboard"
                  className="flex items-center text-text-muted hover:text-text transition-colors focus-visible:ring-2 focus-visible:ring-brand"
                  aria-label="Home Dashboard"
                >
                  <Home className="w-3.5 h-3.5" aria-hidden="true" />
                </Link>
              </li>
              {breadcrumbs.map((item, idx) => (
                <li key={idx} className="flex items-center space-x-1.5">
                  <ChevronRight className="w-3 h-3 text-border-strong shrink-0" aria-hidden="true" />
                  {item.isCurrent ? (
                    <span className="font-semibold text-text" aria-current="page">
                      {item.label}
                    </span>
                  ) : !item.href ? (
                    <span>{item.label}</span>
                  ) : (
                    <Link
                      href={item.href}
                      className="text-text-muted hover:text-text transition-colors focus-visible:ring-2 focus-visible:ring-brand"
                    >
                      {item.label}
                    </Link>
                  )}
                </li>
              ))}
            </ol>
          </nav>
        </div>

        {/* Dynamic Page Content with Fast Page Entrance Transition (<200ms) */}
        <main className="flex-1 min-w-0 p-3 sm:p-4 lg:p-6">
          {licenseStatus && !isPlatformTenant && (
            <>
              {(licenseStatus.revoked ||
                (licenseStatus.isReadOnly && licenseStatus.error !== 'NO_LICENSE_INSTALLED')) && (
                <div className="mb-4 p-3 rounded-xl bg-critical-bg border border-critical-border text-xs text-critical-text flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <div>
                    <span className="font-semibold">
                      {licenseStatus.revoked ? 'License Revoked — Read-Only Mode: ' : 'License Expired — Read-Only Mode: '}
                    </span>
                    {licenseStatus.revokedReason
                      ? `${licenseStatus.revokedReason}. `
                      : 'Your organization license is inactive. '}
                    Existing patient records remain readable, but write operations are disabled. Please contact your platform administrator.
                  </div>
                </div>
              )}
              {!licenseStatus.revoked && licenseStatus.inGracePeriod && (
                <div className="mb-4 p-3 rounded-xl bg-warning-bg border border-warning-border text-xs text-warning-text flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <div>
                    <span className="font-semibold">Clinical Safety Grace Period: </span>
                    Your organization license has expired. You have{' '}
                    <span className="font-semibold">{licenseStatus.graceDaysRemaining ?? 0} day(s)</span> remaining before
                    the system enters read-only mode. Please renew your license.
                  </div>
                </div>
              )}
              {!licenseStatus.revoked &&
                !licenseStatus.inGracePeriod &&
                licenseStatus.isValid &&
                licenseStatus.expiringSoon &&
                !dismissExpiringBanner && (
                  <div className="mb-4 p-3 rounded-xl bg-warning-bg border border-warning-border text-xs text-warning-text flex items-center justify-between gap-2.5">
                    <div className="flex items-start gap-2.5">
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      <div>
                        <span className="font-semibold">License Expiring Soon: </span>
                        Your organization license expires in{' '}
                        <span className="font-semibold">{licenseStatus.daysRemaining} day(s)</span>.
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setDismissExpiringBanner(true)}
                      aria-label="Dismiss license expiry notice"
                      className="p-1 rounded hover:bg-surface/40"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
            </>
          )}
          <motion.div
            key={pathname}
            initial={false}
            animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, y: 0 }}
            transition={{
              duration: prefersReducedMotion ? 0.01 : MOTION_DURATIONS.normal,
              ease: MOTION_EASINGS.decelerate,
            }}
          >
            <AppContentErrorBoundary pathname={pathname}>
            {sessionReady && isPlatformTenant ? null : routeBlockReason ? (
              <div className="max-w-lg mx-auto mt-12 bg-surface border border-border rounded-xl p-6 text-center space-y-3 shadow-xs">
                <ShieldCheck className="w-8 h-8 text-text-muted mx-auto" />
                <h1 className="text-lg font-bold text-text">
                  {routeBlockReason === 'platform'
                    ? 'Provider Only'
                    : routeBlockReason === 'module'
                    ? 'Module Not Enabled'
                    : 'Access Restricted'}
                </h1>
                <p className="text-sm text-text-muted">
                  {routeBlockReason === 'platform'
                    ? 'This area is available only to the software provider (platform owner).'
                    : routeBlockReason === 'module'
                    ? 'This module is not included in your organization’s active edition.'
                    : 'Your role does not have permission to view this page.'}
                </p>
                <div className="pt-1">
                  <Link
                    href="/dashboard"
                    className="inline-flex items-center px-4 py-2 rounded-lg bg-brand text-brand-foreground text-xs font-semibold hover:bg-brand-hover"
                  >
                    Return to Dashboard
                  </Link>
                </div>
              </div>
            ) : !sessionReady ? (
              // Wait for the session before showing a page, so a switched-off module or a page the
              // role cannot use never flashes its content (or fires its API calls) first
              <div className="flex items-center justify-center py-24 text-sm text-text-muted" aria-busy="true">
                Loading…
              </div>
            ) : (
              children
            )}
            </AppContentErrorBoundary>
          </motion.div>
        </main>
        <footer className="px-3 sm:px-4 lg:px-6 py-2 text-[11px] text-text-muted border-t border-border/50 flex items-center justify-between gap-2">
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
        </footer>
      </div>

      <KeyboardShortcutsModal isOpen={isShortcutsOpen} onClose={() => setIsShortcutsOpen(false)} />

      <GuideTour
        ready={sessionReady && branchReady && !isPlatformTenant && !routeBlockReason}
        route={pathname}
        home="/dashboard"
        start={SHELL_GUIDE}
        end={HOSPITAL_END}
        pages={HOSPITAL_GUIDES}
        context={guideContext}
        mayOpen={(route) => blockReasonFor(route) === null}
        goTo={(route) => router.push(route)}
        prepare={(route) => router.prefetch(route)}
        load={async () => (await authApi.getGuide()).data}
        save={async (event) => (await authApi.saveGuide(event)).data.first}
      />

      {/* Global Command Palette (Ctrl+K) */}
      <CommandPalette
        isOpen={isCommandPaletteOpen}
        onClose={() => setIsCommandPaletteOpen(false)}
        items={commandItems}
        onQueryChange={setPaletteQuery}
        isSearching={isPaletteSearching}
        placeholder={canReadPatients ? 'Search pages or patient MRN, name, mobile...' : 'Jump to a page or quick action...'}
      />
      {qrModalOpen && currentUser?.tenantCode && (
        <div className="fixed inset-0 z-50 bg-text/40 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-surface border border-border rounded-xl max-w-sm w-full p-6 space-y-4 text-center shadow-xl">
            <h3 className="text-base font-bold text-text">Patient Portal QR Code</h3>
            <p className="text-xs text-text-muted font-mono break-all">
              {typeof window !== 'undefined' ? `${window.location.origin}/hospital=${currentUser.tenantCode}` : `/hospital=${currentUser.tenantCode}`}
            </p>
            <div className="flex justify-center p-3 bg-surface rounded-lg border border-border">
              <img
                src={`https://api.qrserver.com/v1/create-qr-code/?size=220x220&data=${encodeURIComponent(
                  typeof window !== 'undefined'
                    ? `${window.location.origin}/hospital=${currentUser.tenantCode}`
                    : `/hospital=${currentUser.tenantCode}`
                )}`}
                alt="Patient Portal QR"
                className="w-48 h-48"
              />
            </div>
            <div className="flex justify-center gap-2 pt-2">
              <button
                type="button"
                onClick={() => setQrModalOpen(false)}
                className="px-3 py-1.5 text-xs font-medium rounded-lg border border-border text-text hover:bg-surface-subtle"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="px-3 py-1.5 text-xs font-medium rounded-lg bg-brand text-brand-foreground hover:bg-brand-hover"
              >
                Print QR
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
