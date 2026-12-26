'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import {
  UserPlus,
  CalendarPlus,
  ListOrdered,
  Stethoscope,
  Video,
  Wallet,
  Receipt,
  Pill,
  FlaskConical,
  BedDouble,
  Siren,
  BarChart3,
  ArrowRight,
  Users,
  Settings,
  ShieldCheck,
  CheckSquare,
} from 'lucide-react';
import { authApi } from '@/lib/api';

interface QuickAction {
  id: string;
  label: string;
  description: string;
  href: string;
  icon: React.ReactNode;
  moduleId: string;
  permissions: string[]; // user needs ANY of these
}

// Daily hospital tasks as big one-tap buttons. Each user only sees the
// actions their role is allowed to do (same permission keys as the menu)
// and whose module is enabled for the hospital.
const ACTIONS: QuickAction[] = [
  {
    id: 'register-patient',
    label: 'Register Patient',
    description: 'New patient or find existing',
    href: '/patients',
    icon: <UserPlus className="w-6 h-6" />,
    moduleId: 'patients',
    permissions: ['patients.create'],
  },
  {
    id: 'book-appointment',
    label: 'Book Appointment',
    description: 'Schedule a visit or follow-up',
    href: '/appointments',
    icon: <CalendarPlus className="w-6 h-6" />,
    moduleId: 'scheduling',
    permissions: ['scheduling.appointments.create'],
  },
  {
    id: 'opd-queue',
    label: 'OPD Queue',
    description: 'Waiting patients and tokens',
    href: '/queue',
    icon: <ListOrdered className="w-6 h-6" />,
    moduleId: 'scheduling',
    permissions: ['scheduling.queue.manage'],
  },
  {
    id: 'consult',
    label: 'Consult Patient',
    description: 'Pick the next patient from queue',
    href: '/queue',
    icon: <Stethoscope className="w-6 h-6" />,
    moduleId: 'opd',
    permissions: ['opd.consultation.create'],
  },
  {
    id: 'telemedicine',
    label: 'Telemedicine',
    description: 'Video consults with patients',
    href: '/telemedicine',
    icon: <Video className="w-6 h-6" />,
    moduleId: 'telemedicine',
    permissions: ['telemedicine.consult', 'telemedicine.create'],
  },
  {
    id: 'collect-payment',
    label: 'Collect Payment',
    description: 'Cash, UPI, card or online',
    href: '/billing/invoices',
    icon: <Wallet className="w-6 h-6" />,
    moduleId: 'billing',
    permissions: ['billing.payments.create'],
  },
  {
    id: 'create-bill',
    label: 'Bills & Invoices',
    description: 'Create and finalise bills',
    href: '/billing/invoices',
    icon: <Receipt className="w-6 h-6" />,
    moduleId: 'billing',
    permissions: ['billing.bills.create'],
  },
  {
    id: 'dispense',
    label: 'Dispense Medicines',
    description: 'Prescriptions waiting in pharmacy',
    href: '/pharmacy/prescriptions',
    icon: <Pill className="w-6 h-6" />,
    moduleId: 'pharmacy',
    permissions: ['pharmacy.dispense', 'pharmacy.pos'],
  },
  {
    id: 'lab-worklist',
    label: 'Lab Worklist',
    description: 'Tests to collect and report',
    href: '/laboratory/worklist',
    icon: <FlaskConical className="w-6 h-6" />,
    moduleId: 'laboratory',
    permissions: ['laboratory.results.enter', 'laboratory.validate'],
  },
  {
    id: 'admit',
    label: 'Admit Patient',
    description: 'IPD admission and beds',
    href: '/ipd/admissions',
    icon: <BedDouble className="w-6 h-6" />,
    moduleId: 'ipd',
    permissions: ['ipd.admissions.create'],
  },
  {
    id: 'emergency',
    label: 'Emergency Board',
    description: 'ER patients and triage',
    href: '/operations/emergency',
    icon: <Siren className="w-6 h-6" />,
    moduleId: 'emergency',
    permissions: ['emergency.triage'],
  },
  {
    id: 'reports',
    label: 'Reports',
    description: 'Hospital performance today',
    href: '/analytics',
    icon: <BarChart3 className="w-6 h-6" />,
    moduleId: 'analytics',
    permissions: ['analytics.view'],
  },
];

// Hospital admin tasks: staff, doctors, settings, privacy, approvals, reports.
const ADMIN_ACTIONS: QuickAction[] = [
  {
    id: 'staff',
    label: 'Staff & Doctors',
    description: 'Add staff, give roles, set doctor schedules',
    href: '/users',
    icon: <Users className="w-5 h-5" />,
    moduleId: 'foundation',
    permissions: ['staff.create', 'roles.assign'],
  },
  {
    id: 'hospital-settings',
    label: 'Hospital Settings',
    description: 'Name, address, departments, branding',
    href: '/settings/hospital',
    icon: <Settings className="w-5 h-5" />,
    moduleId: 'foundation',
    permissions: ['settings.update'],
  },
  {
    id: 'privacy',
    label: 'Privacy & DPDP',
    description: 'Consents, data requests, incidents',
    href: '/settings/privacy',
    icon: <ShieldCheck className="w-5 h-5" />,
    moduleId: 'foundation',
    permissions: ['privacy.requests.read', 'settings.update'],
  },
  {
    id: 'approvals',
    label: 'Approvals',
    description: 'Discounts, refunds and requests waiting',
    href: '/approvals',
    icon: <CheckSquare className="w-5 h-5" />,
    moduleId: 'foundation',
    permissions: ['approvals.decide'],
  },
];

/**
 * `showGreeting` is off where the page already greets the user by name.
 * `showAdminTasks` is off where the admin tasks have a view of their own.
 */
export default function QuickActions({
  showGreeting = true,
  showAdminTasks = true,
}: {
  showGreeting?: boolean;
  showAdminTasks?: boolean;
}) {
  const [user, setUser] = useState<any>(null);
  const [permissions, setPermissions] = useState<string[]>([]);
  const [enabledModules, setEnabledModules] = useState<string[] | null>(null);

  useEffect(() => {
    // Instant: cached user from login
    try {
      const raw = localStorage.getItem('hms_user');
      if (raw) {
        const u = JSON.parse(raw);
        setUser(u);
        if (u.permissions) setPermissions(u.permissions);
      }
      const rawModules = localStorage.getItem('hms_enabled_modules');
      if (rawModules) {
        const parsedModules = JSON.parse(rawModules);
        if (Array.isArray(parsedModules)) setEnabledModules(parsedModules);
      }
    } catch {}

    // Refresh from server
    authApi
      .getMe()
      .then((res: any) => {
        if (res?.data) {
          setUser(res.data);
          if (res.data.permissions) setPermissions(res.data.permissions);
        }
      })
      .catch(() => null);

    authApi
      .getCapabilities()
      .then((res: any) => {
        if (Array.isArray(res?.data?.enabledModules)) {
          setEnabledModules(res.data.enabledModules);
          localStorage.setItem('hms_enabled_modules', JSON.stringify(res.data.enabledModules));
        }
      })
      .catch(() => null);
  }, []);

  const roles: string[] = user?.roles || [];
  const isSuperAdmin =
    roles.includes('System Administrator') ||
    roles.includes('Super Admin') ||
    permissions.includes('*');

  // Admin actions show for anyone who can do them (foundation is always on);
  // daily tasks need their module enabled and the permission to do the task.
  const visible = [...(showAdminTasks ? ADMIN_ACTIONS : []), ...ACTIONS].filter((a) => {
    if (a.moduleId !== 'foundation' && (!enabledModules || !enabledModules.includes(a.moduleId))) {
      return false;
    }
    // "Consult Patient" opens the same page for a doctor
    if (a.id === 'opd-queue' && user?.doctorAccess) return false;
    return isSuperAdmin || a.permissions.some((p) => permissions.includes(p));
  });

  if (visible.length === 0) return null;

  const firstName = user?.firstName || '';
  const roleLabel = roles.join(' + ');

  return (
    <div className="space-y-3">
      {showGreeting && (
        <div className="flex items-end justify-between">
          <div>
            <h2 className="text-base font-bold text-text">
              {firstName ? `Welcome, ${firstName}` : 'Quick Actions'}
            </h2>
            <p className="text-xs text-text-muted mt-0.5">
              {roleLabel ? `${roleLabel} · ` : ''}Tap a task to start — no menus to dig through.
            </p>
          </div>
        </div>
      )}

      <div role="group" aria-label="Quick actions" className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-3">
        {visible.map((action) => (
          <Link
            key={action.id}
            href={action.href}
            className="group flex items-center gap-2 sm:gap-3 p-3 sm:p-4 bg-surface border border-border rounded-xl shadow-sm hover:border-brand hover:shadow transition-all"
          >
            <span className="flex items-center justify-center w-9 h-9 sm:w-11 sm:h-11 rounded-lg bg-surface-subtle text-brand shrink-0">
              {action.icon}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold text-text line-clamp-2">
                {action.label}
              </span>
              <span className="block text-xs text-text-muted line-clamp-2">
                {action.description}
              </span>
            </span>
            <ArrowRight className="hidden sm:block w-4 h-4 text-text-muted shrink-0 group-hover:translate-x-0.5 transition-transform" />
          </Link>
        ))}
      </div>
    </div>
  );
}
