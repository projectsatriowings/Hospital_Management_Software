export interface Breadcrumb {
  label: string;
  /** Left out when the path is only a folder of pages, so there is nothing to open. */
  href?: string;
  isCurrent: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACRONYMS = ['ICU', 'OPD', 'IPD', 'ER', 'OT', 'MAR', 'HR', 'DPDP', 'POS', 'GST'];

// Paths that have pages below them but no page of their own. A value is the list page to open instead.
const PATHS_WITHOUT_PAGE: Record<string, string | undefined> = {
  '/opd/consultation': '/opd',
  '/ipd/chart': '/ipd',
  '/clinical': undefined,
  '/crm': undefined,
  '/doctor': undefined,
  '/finance': undefined,
  '/hr': undefined,
  '/operations': undefined,
  '/settings': undefined,
};

function labelFor(part: string, previous: string): string {
  // Raw record IDs never show on screen
  if (UUID.test(part)) {
    if (previous === 'consultation') return 'Consultation Details';
    return previous === 'patients' ? 'Patient Profile' : 'Record Details';
  }
  return part
    .split('-')
    .map((w) => (ACRONYMS.includes(w.toUpperCase()) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');
}

export function buildBreadcrumbs(pathname: string): Breadcrumb[] {
  const parts = pathname.split('/').filter(Boolean);
  if (parts.length === 0) return [{ label: 'Dashboard', href: '/dashboard', isCurrent: true }];
  return parts.map((part, index) => {
    const path = '/' + parts.slice(0, index + 1).join('/');
    return {
      label: labelFor(part, parts[index - 1] || ''),
      href: path in PATHS_WITHOUT_PAGE ? PATHS_WITHOUT_PAGE[path] : path,
      isCurrent: index === parts.length - 1,
    };
  });
}
