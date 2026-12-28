'use client';

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, Loader2, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { findTarget, isPageLoading } from '@/lib/tour/findTarget';
import { pageFor, stepsFor, type TourContext, type TourPage } from '@/lib/tour/types';

export interface GuideState {
  /** new: start by itself · wait: password must be changed first · off: account older than the guide */
  status: 'new' | 'wait' | 'off' | 'started' | 'finished' | 'skipped';
  seen: string[];
}

export type GuideEvent = { event: 'start' | 'finish' | 'skip' } | { event: 'seen'; page: string };

interface GuideTourProps {
  /** The login is known and its pages are on the screen */
  ready: boolean;
  /** The page now open */
  route: string;
  home: string;
  start: TourPage;
  end: TourPage;
  pages: TourPage[];
  context: TourContext;
  mayOpen: (route: string) => boolean;
  goTo: (route: string) => void;
  /** Load a page ahead, so opening it does not make the guide wait */
  prepare?: (route: string) => void;
  load: () => Promise<GuideState>;
  /** Resolves to false when another tab or device already started the guide */
  save: (event: GuideEvent) => Promise<boolean>;
  /** Look for buttons on the whole screen, not only in the page area */
  wholeScreen?: boolean;
}

interface Run {
  all: boolean;
  pages: TourPage[];
  page: number;
  step: number;
}

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface Spot {
  /** The step this belongs to. While the next one is being found, the last one stays */
  id: string;
  /** The opening in the dimmed screen. null: closed */
  box: Box | null;
  /** Where the card stands beside. Kept while the opening is closed, so the card does not jump */
  anchor: Box | null;
  missing: boolean;
}

const sameBox = (a: Box | null, b: Box | null) =>
  a === b ||
  Boolean(a && b && a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height);

const GUIDE_EVENT = 'hms:guide';
const CARD_WIDTH = 380;
const ARRIVE_LIMIT_MS = 20_000;
const LOADING_LIMIT_MS = 6_000;
const MISSING_AFTER_MS = 2_500;
const GLIDE = '420ms cubic-bezier(0.22, 1, 0.36, 1)';

/**
 * Rest on whole screen pixels. Between two pixels, or kept on its own graphics layer
 * (will-change, translate3d), text looks blurry on screens scaled to 125% or 150%.
 */
function restAt(left: number, top: number) {
  const scale = window.devicePixelRatio || 1;
  const snap = (value: number) => Math.round(value * scale) / scale;
  return `translate(${snap(left)}px, ${snap(top)}px)`;
}

/** Shows the guide again, from a profile menu. */
export function showGuide(what: 'page' | 'all') {
  window.dispatchEvent(new CustomEvent(GUIDE_EVENT, { detail: what }));
}

function placeCard(hole: Box | null, cardHeight: number, view: { w: number; h: number }) {
  const width = Math.min(CARD_WIDTH, view.w - 24);
  const within = (value: number, max: number) => Math.min(Math.max(12, value), Math.max(12, max));
  const maxLeft = view.w - width - 12;
  const maxTop = view.h - cardHeight - 12;
  if (!hole) return { width, left: (view.w - width) / 2, top: within((view.h - cardHeight) / 2, maxTop) };

  const right = hole.left + hole.width;
  const bottom = hole.top + hole.height;
  if (view.w >= 700 && right + 20 <= maxLeft) return { width, left: right + 20, top: within(hole.top, maxTop) };
  if (view.w >= 700 && hole.left - width - 20 >= 12) {
    return { width, left: hole.left - width - 20, top: within(hole.top, maxTop) };
  }
  const left = within(hole.left + hole.width / 2 - width / 2, maxLeft);
  if (bottom + 16 <= maxTop) return { width, left, top: bottom + 16 };
  if (hole.top - cardHeight - 16 >= 12) return { width, left, top: hole.top - cardHeight - 16 };
  return { width, left: maxLeft, top: Math.max(12, maxTop) };
}

/**
 * The first-time guide. It starts by itself once for a new account, walks through every page the
 * login may open, and is remembered on the server, so it never starts by itself again.
 */
export function GuideTour(props: GuideTourProps) {
  const { ready, route, home, pages, context, wholeScreen } = props;
  const [run, setRun] = useState<Run | null>(null);
  const [state, setState] = useState<GuideState | null>(null);
  const [spot, setSpot] = useState<Spot | null>(null);
  const [view, setView] = useState({ w: 1280, h: 800 });
  const [cardHeight, setCardHeight] = useState(260);
  const cardRef = useRef<HTMLDivElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const propsRef = useRef(props);
  const loadingRef = useRef(false);
  const openedRef = useRef({ page: '', at: 0 });

  const known = useMemo(
    () =>
      pages
        .map((page) => ({ ...page, steps: stepsFor(page, context) }))
        .filter((page) => page.steps.length > 0),
    [pages, context]
  );
  const knownRef = useRef(known);
  // Must stay the first effect: the ones below read these
  useLayoutEffect(() => {
    propsRef.current = props;
    knownRef.current = known;
  });

  const begin = useCallback((what: 'page' | 'all') => {
    const { start, end, mayOpen, route: here } = propsRef.current;
    if (what === 'page') {
      const page = pageFor(knownRef.current, here);
      if (page) setRun({ all: false, pages: [page], page: 0, step: 0 });
      return;
    }
    const walk = knownRef.current.filter((page) => !page.fromRecord && mayOpen(page.route));
    const intro = { ...start, steps: stepsFor(start, propsRef.current.context) };
    setRun({ all: true, pages: [intro, ...walk, end], page: 0, step: 0 });
  }, []);

  useEffect(() => {
    const again = (event: Event) => begin((event as CustomEvent<'page' | 'all'>).detail);
    window.addEventListener(GUIDE_EVENT, again);
    return () => window.removeEventListener(GUIDE_EVENT, again);
  }, [begin]);

  // Ask the server whether this account has had its guide. Without an answer nothing starts.
  useEffect(() => {
    if (!ready || loadingRef.current || (state && state.status !== 'wait')) return;
    if (!pageFor(knownRef.current, route)) return;
    loadingRef.current = true;
    propsRef.current
      .load()
      .then(async (loaded) => {
        if (loaded.status !== 'new') return setState(loaded);
        // Remembered before it is shown, so leaving halfway never starts it a second time
        const first = await propsRef.current.save({ event: 'start' });
        setState({ status: 'started', seen: [] });
        if (first) begin('all');
      })
      .catch(() => {})
      .finally(() => {
        loadingRef.current = false;
      });
  }, [ready, route, state, begin]);

  const markSeen = useCallback((page: string) => {
    setState((prev) => {
      if (!prev || prev.seen.includes(page) || !['started', 'finished'].includes(prev.status)) return prev;
      return { ...prev, seen: [...prev.seen, page] };
    });
  }, []);

  // A page not explained yet (left the guide halfway, or a patient record) explains itself once
  useEffect(() => {
    if (!ready || run || !state || !['started', 'finished'].includes(state.status)) return;
    const page = pageFor(known, route);
    if (!page || state.seen.includes(page.route)) return;
    const timer = setTimeout(() => setRun({ all: false, pages: [page], page: 0, step: 0 }), 600);
    return () => clearTimeout(timer);
  }, [ready, route, run, state, known]);

  const page = run?.pages[run.page];
  const step = page?.steps[run?.step ?? 0];
  const id = run ? `${run.page}.${run.step}` : '';
  const fixed = !page || page.route === 'start' || page.route === 'end';
  const arrived = fixed || pageFor([page], route) !== undefined;

  // Open the page of this step
  const wantedRoute = run?.all && page && !fixed ? page.route : null;
  useEffect(() => {
    if (wantedRoute) propsRef.current.goTo(wantedRoute);
  }, [wantedRoute]);

  const seenRoute = arrived && page && !fixed ? page.route : null;
  const saveSeen = Boolean(seenRoute && state && ['started', 'finished'].includes(state.status) && !state.seen.includes(seenRoute));
  useEffect(() => {
    if (!saveSeen || !seenRoute) return;
    markSeen(seenRoute);
    propsRef.current.save({ event: 'seen', page: seenRoute }).catch(() => {});
  }, [saveSeen, seenRoute, markSeen]);

  const upcoming = run?.all ? run.pages[run.page + 1]?.route : undefined;
  useEffect(() => {
    if (upcoming?.startsWith('/')) propsRef.current.prepare?.(upcoming);
  }, [upcoming]);

  // Find what the step points at, then follow it while the page loads, moves or scrolls
  useEffect(() => {
    if (!step) return;
    const pageNumber = id.split('.')[0];
    const pageKey = `${pageNumber}:${arrived}`;
    if (openedRef.current.page !== pageKey) openedRef.current = { page: pageKey, at: Date.now() };
    const opened = openedRef.current.at;
    const choices = step.at === undefined ? [] : Array.isArray(step.at) ? step.at : [step.at];
    const closeSpot = () => setSpot((prev) => (prev?.box && prev.id !== id ? { ...prev, box: null } : prev));
    const show = (box: Box | null, missing: boolean) =>
      setSpot((prev) =>
        prev?.id === id && prev.missing === missing && sameBox(prev.box, box) ? prev : { id, box, anchor: box, missing }
      );
    let target: HTMLElement | null = null;
    let last: Box | null = null;
    let steady = 0;
    let lastSearch = 0;
    let scrolledAt = 0;
    let frame = 0;

    // The old page is going away, so its opening closes first
    setSpot((prev) => (prev?.box && prev.id.split('.')[0] !== pageNumber ? { ...prev, box: null } : prev));

    const search = (w: number, h: number) => {
      const waited = Date.now() - opened;
      if (!arrived) {
        if (waited > ARRIVE_LIMIT_MS) show(null, false);
        return;
      }
      const settled = fixed || (waited > 700 && !isPageLoading()) || waited > LOADING_LIMIT_MS;
      const scope: ParentNode | null = fixed || wholeScreen ? document : document.querySelector('main');
      for (const at of settled ? choices : choices.slice(0, 1)) {
        target = scope && findTarget(at, scope);
        if (target) break;
      }
      if (!target) {
        if (choices.length === 0 || fixed || (settled && waited > MISSING_AFTER_MS)) show(null, choices.length > 0);
        return;
      }
      const box = target.getBoundingClientRect();
      if (box.top >= 70 && box.bottom <= h - 40 && box.right <= w && w >= 700) return;
      const tall = box.height > h * 0.45;
      const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const margin = target.style.scrollMarginTop;
      target.style.scrollMarginTop = '80px';
      target.scrollIntoView({ block: tall ? 'start' : 'center', inline: 'nearest', behavior: calm ? 'auto' : 'smooth' });
      target.style.scrollMarginTop = margin;
      scrolledAt = Date.now();
    };

    const follow = () => {
      frame = requestAnimationFrame(follow);
      const w = window.innerWidth;
      const h = window.innerHeight;
      setView((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
      if (!target?.isConnected || target.getBoundingClientRect().width < 2) {
        target = null;
        // Looking through the whole page is heavier than following, so not on every frame
        if (Date.now() - lastSearch < 100) return;
        lastSearch = Date.now();
        search(w, h);
        if (!target) return;
      }
      const real = (target as HTMLElement).getBoundingClientRect();
      const left = Math.max(6, Math.round(real.left) - 6);
      const top = Math.max(6, Math.round(real.top) - 6);
      const tallest = w < 700 ? h * 0.38 : h - 12;
      const box = {
        left,
        top,
        width: Math.min(Math.round(real.right) + 6, w - 6) - left,
        height: Math.min(Math.round(real.bottom) + 6 - top, h - 6 - top, tallest),
      };
      const still = sameBox(box, last);
      // The page slides away under the old opening, so it closes until the page rests
      if (!still && last && scrolledAt) closeSpot();
      steady = still ? steady + 1 : 0;
      last = box;
      if (steady < 3 || Date.now() - scrolledAt < 150) return;
      show(box.width > 0 && box.height > 0 ? box : null, false);
    };

    follow();
    return () => cancelAnimationFrame(frame);
  }, [step, id, arrived, fixed, wholeScreen]);

  const close = useCallback(
    (how: 'finish' | 'skip') => {
      const whole = run?.all;
      setRun(null);
      setSpot(null);
      const live = state && ['started', 'finished'].includes(state.status);
      // Skipping one page's own guide still means "no more guides"; finishing it only ends that page
      if (live && (whole || how === 'skip')) {
        const status = how === 'skip' ? 'skipped' : 'finished';
        setState({ ...state, status });
        propsRef.current.save({ event: how }).catch(() => {});
      }
      if (whole && how === 'finish') propsRef.current.goTo(home);
    },
    [run?.all, state, home]
  );

  const move = useCallback(
    (by: 'next' | 'back' | 'page') => {
      if (!run) return;
      const steps = run.pages[run.page].steps.length;
      if (by === 'back') {
        if (run.step > 0) setRun({ ...run, step: run.step - 1 });
        else if (run.page > 0) {
          setRun({ ...run, page: run.page - 1, step: run.pages[run.page - 1].steps.length - 1 });
        }
        return;
      }
      if (by === 'next' && run.step + 1 < steps) setRun({ ...run, step: run.step + 1 });
      else if (run.page + 1 < run.pages.length) setRun({ ...run, page: run.page + 1, step: 0 });
      else close('finish');
    },
    [run, close]
  );

  const shown = Boolean(step && spot?.id === id);

  useLayoutEffect(() => {
    if (cardRef.current) setCardHeight(cardRef.current.offsetHeight);
  }, [id, view, spot?.missing]);

  useEffect(() => {
    if (id) nextRef.current?.focus({ preventScroll: true });
  }, [id]);

  // The page behind must not react to keys while the guide is open
  const running = Boolean(run);
  useEffect(() => {
    if (!running) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      event.stopPropagation();
      if (event.key === 'Escape') close('skip');
      else if (event.key === 'ArrowRight') move('next');
      else if (event.key === 'ArrowLeft') move('back');
      else if (event.key === 'Tab') {
        const buttons = Array.from(cardRef.current?.querySelectorAll('button') || []);
        const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
        event.preventDefault();
        buttons[(at + (event.shiftKey ? buttons.length - 1 : 1)) % buttons.length]?.focus();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [running, move, close]);

  if (!run || !page || !step) return <AnimatePresence />;

  const hole = spot?.box ?? null;
  const anchor = spot?.anchor ?? null;
  const missing = shown && Boolean(spot?.missing);
  const card = placeCard(anchor, cardHeight, view);
  const isLast = run.page === run.pages.length - 1 && run.step === page.steps.length - 1;
  const isFirst = run.page === 0 && run.step === 0;
  const pageCount = run.pages.length - 2;
  // Closed, the opening is a point in the middle of the last one (or of the screen)
  const ring = hole || {
    left: anchor ? anchor.left + anchor.width / 2 : view.w / 2,
    top: anchor ? anchor.top + anchor.height / 2 : view.h / 2,
    width: 0,
    height: 0,
  };

  return (
    <AnimatePresence>
      <motion.div
        key="guide"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.25 }}
        data-guide-tour={page.route}
        data-guide-step={shown ? step.title : undefined}
        data-guide-missing={missing ? 'true' : undefined}
        className="fixed inset-0 z-[90] overflow-hidden print:hidden"
        role="dialog"
        aria-modal="true"
        aria-label={`Guide: ${step.title}`}
      >
        <div
          data-guide-ring
          className="pointer-events-none absolute left-0 top-0 rounded-xl motion-reduce:!transition-none"
          style={{
            width: ring.width,
            height: ring.height,
            transform: restAt(ring.left, ring.top),
            transition: `transform ${GLIDE}, width ${GLIDE}, height ${GLIDE}, box-shadow 200ms ease-out`,
            boxShadow: hole
              ? '0 0 0 3px var(--surface), 0 0 0 6px var(--brand), 0 0 0 9999px color-mix(in srgb, var(--color-text) 58%, transparent)'
              : '0 0 0 0 var(--surface), 0 0 0 0 var(--brand), 0 0 0 9999px color-mix(in srgb, var(--color-text) 58%, transparent)',
          }}
        />

        <div
          data-guide-card
          className="absolute left-0 top-0 overflow-x-hidden rounded-2xl border border-border bg-surface-raised text-text shadow-2xl motion-reduce:!transition-none"
          style={{
            width: card.width,
            height: Math.min(cardHeight + 2, view.h - 24),
            overflowY: cardHeight + 2 > view.h - 24 ? 'auto' : 'hidden',
            transform: restAt(card.left, card.top),
            transition: `transform ${GLIDE}, height ${GLIDE}`,
          }}
        >
          <div ref={cardRef} className="p-5">
            <div className="flex items-center justify-between gap-3">
              <span role="status" className="flex items-center gap-2 text-xs font-semibold text-brand">
                {page.label}
                {page.steps.length > 1 && ` · ${run.step + 1} of ${page.steps.length}`}
                {!shown && (
                  <motion.span
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    transition={{ delay: 0.6 }}
                    className="flex items-center gap-1 font-medium text-text-muted"
                  >
                    <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                    Opening
                  </motion.span>
                )}
              </span>
              <button
                type="button"
                onClick={() => close('skip')}
                aria-label="Close the guide"
                className="rounded-md p-1 text-text-muted hover:bg-surface-subtle hover:text-text"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <motion.div
              key={id}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.28, ease: 'easeOut' }}
            >
              <h2 className="mt-2 text-lg font-bold leading-snug">{step.title}</h2>
              <p className="mt-1.5 text-[15px] leading-relaxed text-text">{step.body}</p>
              {step.points && (
                <ul className="mt-3 space-y-1.5">
                  {step.points.map((point) => (
                    <li key={point} className="flex gap-2 text-sm leading-snug">
                      <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand" aria-hidden="true" />
                      <span>{point}</span>
                    </li>
                  ))}
                </ul>
              )}
              {missing && (
                <p className="mt-3 rounded-lg bg-surface-subtle px-3 py-2 text-xs text-text-muted">
                  Not on the page right now. It shows here when there is something to work on.
                </p>
              )}
            </motion.div>

            {run.all && !fixed && (
              <div className="mt-4">
                <div className="h-1.5 overflow-hidden rounded-full bg-surface-subtle">
                  <div
                    className="h-full rounded-full bg-brand transition-[width] duration-500 ease-out motion-reduce:transition-none"
                    style={{ width: `${(run.page / pageCount) * 100}%` }}
                  />
                </div>
                <div className="mt-1.5 flex items-center justify-between text-xs text-text-muted">
                  <span>
                    Page {run.page} of {pageCount}
                  </span>
                  {run.step < page.steps.length - 1 && (
                    <button type="button" onClick={() => move('page')} className="font-medium text-brand hover:underline">
                      Skip this page
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className="mt-4 flex items-center gap-2">
              {!isLast && (
                <button
                  type="button"
                  onClick={() => close('skip')}
                  className="h-9 rounded-lg px-2 text-[13px] font-medium text-text-muted hover:text-text"
                >
                  Skip tour
                </button>
              )}
              <span className="flex-1" />
              {!isFirst && (
                <button
                  type="button"
                  onClick={() => move('back')}
                  className="h-9 rounded-lg border border-border px-4 text-[13px] font-semibold hover:bg-surface-subtle"
                >
                  Back
                </button>
              )}
              <button
                ref={nextRef}
                type="button"
                onClick={() => move('next')}
                className="h-9 rounded-lg bg-brand px-4 text-[13px] font-semibold text-brand-foreground hover:bg-brand-hover"
              >
                {isLast ? (run.all ? 'Finish' : 'Done') : 'Next'}
              </button>
            </div>
          </div>
        </div>
      </motion.div>
    </AnimatePresence>
  );
}
