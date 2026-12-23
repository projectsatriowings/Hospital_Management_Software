import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { HOSPITAL_ADMIN_PERMISSIONS } from '../apps/api/src/utils/hospitalPermissions';
import { ALL_PERMISSION_KEYS } from '../apps/api/src/utils/standardRoles';
import { HOSPITAL_END, HOSPITAL_GUIDES, SHELL_GUIDE } from '../apps/web/src/lib/tour/hospitalGuides';
import { PLATFORM_END, PLATFORM_GUIDES, PLATFORM_START } from '../apps/web/src/lib/tour/platformGuides';
import { PORTAL_END, PORTAL_GUIDES, PORTAL_START } from '../apps/web/src/lib/tour/portalGuides';
import { pageFor, stepsFor, type TourPage } from '../apps/web/src/lib/tour/types';

const SRC = path.resolve(__dirname, '../apps/web/src');
const APP = path.join(SRC, 'app');
// The token screen on the waiting-room TV: nobody works on it, so nothing may cover it
const NO_GUIDE = ['/queue/display'];

const read = (file: string) => fs.readFileSync(file, 'utf8');

function pagesIn(dir: string, route = ''): Array<{ route: string; file: string }> {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return pagesIn(full, entry.name.startsWith('(') ? route : `${route}/${entry.name}`);
    return entry.name === 'page.tsx' ? [{ route, file: full }] : [];
  });
}

/** A page with the components it uses, as plain words */
function wordsOf(file: string, depth = 1): string {
  const source = read(file);
  const parts = [source];
  if (depth > 0) {
    for (const [, from] of source.matchAll(/from '((?:@\/components|\.{1,2})\/[^']+)'/g)) {
      const base = from.startsWith('@/') ? path.join(SRC, from.slice(2)) : path.join(path.dirname(file), from);
      if (fs.existsSync(`${base}.tsx`)) parts.push(wordsOf(`${base}.tsx`, depth - 1));
    }
  }
  return parts.join('\n').replace(/&amp;/g, '&').replace(/&gt;/g, '>').replace(/\s+/g, ' ').toLowerCase();
}

function missingTargets(page: TourPage, words: string): string[] {
  return page.steps
    .flatMap((step) => (Array.isArray(step.at) ? step.at : step.at ? [step.at] : []))
    .filter((at) => !at.startsWith('css:'))
    .map((at) => at.replace(/^(row|card):/, ''))
    .filter((text) => !words.includes(text.toLowerCase()))
    .map((text) => `${page.route}: "${text}"`);
}

const staffPages = [...pagesIn(path.join(APP, '(dashboard)')), ...pagesIn(path.join(APP, '(platform)'))];
const staffGuides = [...HOSPITAL_GUIDES, ...PLATFORM_GUIDES];

describe('First-time guide covers everything', () => {
  it('has a guide for every staff and platform page', () => {
    const without = staffPages
      .map((page) => page.route)
      .filter((route) => !NO_GUIDE.includes(route) && !staffGuides.some((guide) => guide.route === route));
    expect(without).toEqual([]);
  });

  it('has no guide for a page that does not exist', () => {
    const routes = staffPages.map((page) => page.route);
    expect(staffGuides.map((guide) => guide.route).filter((route) => !routes.includes(route))).toEqual([]);
    expect(new Set(staffGuides.map((guide) => guide.route)).size).toBe(staffGuides.length);
  });

  it('has a guide for every menu item', () => {
    const shell = read(path.join(SRC, 'components/AppShell.tsx'));
    const menu = shell.slice(shell.indexOf('NAV_SECTIONS'), shell.indexOf('EXTRA_ROUTE_RULES'));
    const routes = [...menu.matchAll(/\broute: '([^']+)'/g)].map((match) => match[1]);
    const platform = [...read(path.join(SRC, 'components/PlatformShell.tsx')).matchAll(/\bhref: '([^']+)'/g)].map((match) => match[1]);
    expect(routes.length).toBeGreaterThan(40);
    expect(platform.length).toBe(8);
    expect([...routes, ...platform].filter((route) => !pageFor(staffGuides, route))).toEqual([]);
  });

  it('has a guide for every part of the patient portal', () => {
    const type = /type PortalTab = ([^;]+);/.exec(read(path.join(APP, 'portal/page.tsx')))![1];
    const tabs = [...type.matchAll(/'(\w+)'/g)].map((match) => `/portal#${match[1]}`);
    expect(PORTAL_GUIDES.map((guide) => guide.route)).toEqual(tabs);
  });

  it('points only at buttons, tabs and headings that are on the page', () => {
    const missing = staffGuides.flatMap((guide) =>
      missingTargets(guide, wordsOf(staffPages.find((page) => page.route === guide.route)!.file))
    );
    const shell = wordsOf(path.join(SRC, 'components/AppShell.tsx'), 0);
    const platform = wordsOf(path.join(SRC, 'components/PlatformShell.tsx'), 0);
    const portal = wordsOf(path.join(APP, 'portal/page.tsx'), 0);
    missing.push(...[SHELL_GUIDE, HOSPITAL_END].flatMap((guide) => missingTargets(guide, shell)));
    missing.push(...[PLATFORM_START, PLATFORM_END].flatMap((guide) => missingTargets(guide, platform)));
    missing.push(...[PORTAL_START, ...PORTAL_GUIDES, PORTAL_END].flatMap((guide) => missingTargets(guide, portal)));
    expect(missing).toEqual([]);
  });

  it('uses only permissions that exist', () => {
    const known = [...ALL_PERMISSION_KEYS, ...HOSPITAL_ADMIN_PERMISSIONS];
    const unknown = HOSPITAL_GUIDES.flatMap((guide) => {
      const source = read(staffPages.find((page) => page.route === guide.route)!.file);
      const keys = guide.steps.flatMap((step) => step.needs || []);
      return keys.filter((key) => !known.includes(key) && !source.includes(`can('${key}')`));
    });
    expect(unknown).toEqual([]);
  });

  it('still explains the page to a login that may only look', () => {
    const viewer = { can: () => false, overview: false, isAdmin: false };
    expect(HOSPITAL_GUIDES.filter((page) => stepsFor(page, viewer).length === 0).map((page) => page.route)).toEqual([]);
  });

  it('shows a button only to a login that may use it', () => {
    const page = pageFor(HOSPITAL_GUIDES, '/patients')!;
    const titles = (allowed: string[]) =>
      stepsFor(page, { can: (key) => allowed.includes(key), overview: false, isAdmin: false }).map((step) => step.title);
    expect(titles(['patients.create'])).toContain('Register a new patient');
    expect(titles([])).not.toContain('Register a new patient');
  });

  it('matches a record page, but never the waiting-room screen', () => {
    expect(pageFor(HOSPITAL_GUIDES, '/patients/abc-1')?.route).toBe('/patients/[id]');
    expect(pageFor(HOSPITAL_GUIDES, '/patients')?.route).toBe('/patients');
    expect(pageFor(HOSPITAL_GUIDES, '/queue/display')).toBeUndefined();
  });
});
