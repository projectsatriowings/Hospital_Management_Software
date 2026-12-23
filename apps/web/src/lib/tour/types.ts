export interface TourContext {
  /** Same check the page buttons and the API use */
  can: (permission: string) => boolean;
  /** The login gets the hospital-wide dashboard instead of "my day" */
  overview: boolean;
  isAdmin: boolean;
}

export interface TourStep {
  /**
   * What to point at. Plain text finds the button, tab, heading or field with that text.
   * `row:Text` points at the whole row of tabs or buttons it is in, `card:Text` at its card,
   * `css:selector` at a selector. A list is tried in order; with nothing on the screen (an empty
   * list in a new hospital, say) the tip shows in the middle.
   */
  at?: string | string[];
  title: string;
  body: string;
  points?: string[];
  /** Only for a login that has one of these permissions */
  needs?: string | string[];
  when?: (context: TourContext) => boolean;
}

export interface TourPage {
  /** The address, or for a page about one record its pattern, e.g. /patients/[id] */
  route: string;
  label: string;
  steps: TourStep[];
  /** Opens only from a record, so its guide shows the first time the user opens one */
  fromRecord?: boolean;
}

export function stepsFor(page: TourPage, context: TourContext): TourStep[] {
  return page.steps.filter((step) => {
    if (step.when && !step.when(context)) return false;
    if (!step.needs) return true;
    return (Array.isArray(step.needs) ? step.needs : [step.needs]).some(context.can);
  });
}

/** The guide for an address: an exact page first, then a record page such as /patients/123. */
export function pageFor(pages: TourPage[], pathname: string): TourPage | undefined {
  return (
    pages.find((page) => page.route === pathname) ||
    pages.find(
      (page) => page.fromRecord && new RegExp(`^${page.route.replace(/\[id\]/g, '[^/]+')}$`).test(pathname)
    )
  );
}
