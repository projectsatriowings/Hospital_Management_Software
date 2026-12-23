import { readdirSync } from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { buildBreadcrumbs } from '../apps/web/src/lib/breadcrumbs';

const ID = '11111111-1111-4111-8111-111111111111';
const root = path.resolve(__dirname, '../apps/web/src/app/(dashboard)');
const pages = (readdirSync(root, { recursive: true }) as string[])
  .map((f) => f.replace(/\\/g, '/'))
  .filter((f) => f.endsWith('/page.tsx'))
  .map((f) => '/' + f.replace(/\/page\.tsx$/, '').replace(/\[[^\]]+\]/g, ID));

describe('Breadcrumbs', () => {
  it('never links to a page that does not exist', () => {
    expect(pages).toContain(`/opd/consultation/${ID}`);
    const broken = pages.flatMap((page) =>
      buildBreadcrumbs(page)
        .filter((c) => c.href && !pages.includes(c.href))
        .map((c) => `${page} -> ${c.href}`)
    );
    expect(broken).toEqual([]);
  });

  it('opens the consultation list from a consultation', () => {
    expect(buildBreadcrumbs(`/opd/consultation/${ID}`)).toEqual([
      { label: 'OPD', href: '/opd', isCurrent: false },
      { label: 'Consultation', href: '/opd', isCurrent: false },
      { label: 'Consultation Details', href: `/opd/consultation/${ID}`, isCurrent: true },
    ]);
    expect(buildBreadcrumbs('/settings/hospital')[0]).toEqual({ label: 'Settings', href: undefined, isCurrent: false });
  });
});
