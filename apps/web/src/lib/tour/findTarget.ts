const FINDABLE =
  'button, a, input, select, textarea, label, summary, h1, h2, h3, h4, [role=tab], [role=button], [aria-label]';

// Some boxes have a plain-text heading. Only for `card:` and `row:`: a plain word such as "Call"
// in a sentence is not the Call button
const PLAIN = 'div, span, p, h5, h6, th, strong';

const clean = (value: string | null | undefined) =>
  (value || '').replace(/\s+/g, ' ').trim().toLowerCase();

function isShown(element: HTMLElement): boolean {
  if (element.closest('[data-guide-tour]')) return false;
  const box = element.getBoundingClientRect();
  if (box.width < 2 || box.height < 2) return false;
  if (getComputedStyle(element).visibility === 'hidden') return false;
  // A closed side menu is moved off the screen, not removed
  return !element.closest('aside') || (box.right > 0 && box.left < window.innerWidth);
}

function ownText(element: HTMLElement): string[] {
  const text = Array.from(element.childNodes)
    .filter((node) => node.nodeType === Node.TEXT_NODE)
    .map((node) => node.textContent)
    .join('');
  return [clean(text)].filter(Boolean);
}

/** All text inside, with a space between parts: "Legal details" + "PENDING" are two words */
function innerWords(element: HTMLElement): string {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const parts: string[] = [];
  while (walker.nextNode() && parts.length < 60) parts.push(walker.currentNode.textContent || '');
  return parts.join(' ');
}

function names(element: HTMLElement): string[] {
  const field = element as HTMLInputElement;
  // The text of a drop-down is all its choices, which name other things
  const text = element.tagName === 'SELECT' ? '' : innerWords(element);
  return [element.getAttribute('aria-label'), field.placeholder, element.title, text]
    .map(clean)
    .filter((name) => name && name.length < 200);
}

/** Whole words only: "Resolve" is not "Unresolved", "Approve" is not "Approved" */
function wordsAt(name: string, wanted: string): number {
  const at = name.indexOf(wanted);
  const letter = /[a-z0-9]/;
  if (at < 0 || letter.test(name[at + wanted.length] || '') || letter.test(name[at - 1] || '')) return -1;
  return at;
}

function bestMatch(
  text: string,
  scope: ParentNode,
  selector: string,
  namesOf: (element: HTMLElement) => string[],
  lowestRank: number
): HTMLElement | null {
  const wanted = clean(text);
  let best: HTMLElement | null = null;
  let bestRank = lowestRank - 1;
  for (const element of Array.from(scope.querySelectorAll<HTMLElement>(selector))) {
    let rank = 0;
    for (const name of namesOf(element)) {
      const at = wordsAt(name, wanted);
      if (name === wanted) rank = Math.max(rank, 3);
      else if (at === 0) rank = Math.max(rank, 2);
      else if (at > 0 && wanted.length > 6) rank = Math.max(rank, 1);
    }
    if (rank > bestRank && isShown(element)) {
      best = element;
      bestRank = rank;
      if (rank === 3) break;
    }
  }
  return best;
}

/** The row of tabs or buttons this one belongs to */
function rowOf(element: HTMLElement): HTMLElement {
  let parent = element.parentElement;
  while (parent && parent.tagName !== 'MAIN' && parent !== document.body) {
    if (parent.querySelectorAll('button, a, select, input').length > 1) return parent;
    parent = parent.parentElement;
  }
  return element;
}

/** The bordered box this heading belongs to */
function cardOf(element: HTMLElement): HTMLElement {
  let parent = element.parentElement;
  while (parent && parent.tagName !== 'MAIN' && parent !== document.body) {
    const style = getComputedStyle(parent);
    if (parseFloat(style.borderTopWidth) > 0 && parseFloat(style.borderTopLeftRadius) >= 6) return parent;
    parent = parent.parentElement;
  }
  return element;
}

export function findTarget(at: string, scope: ParentNode): HTMLElement | null {
  if (at.startsWith('css:')) {
    return Array.from(document.querySelectorAll<HTMLElement>(at.slice(4))).find(isShown) || null;
  }
  const [, area, text] = /^(row|card):(.*)$/.exec(at) || [null, '', at];
  const element =
    bestMatch(text as string, scope, FINDABLE, names, 1) ||
    (area ? bestMatch(text as string, scope, PLAIN, ownText, 2) : null);
  if (!element) return null;
  // The name of a field stands above it: show both
  if (element.tagName === 'LABEL' && element.parentElement) return element.parentElement;
  return area === 'row' ? rowOf(element) : area === 'card' ? cardOf(element) : element;
}

/** Grey loading blocks still on the page */
export function isPageLoading(): boolean {
  return Array.from(document.querySelectorAll<HTMLElement>('main .animate-pulse, main .animate-spin')).some(
    (element) => {
      const box = element.getBoundingClientRect();
      return box.width >= 14 && box.height >= 12 && isShown(element);
    }
  );
}
