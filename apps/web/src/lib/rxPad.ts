// The prescription pad's rules: how one medicine line is described, counted and sent to the server.

export type RxForm =
  | 'TABLET'
  | 'CAPSULE'
  | 'SYRUP'
  | 'DROPS'
  | 'INJECTION'
  | 'CREAM'
  | 'INHALER'
  | 'SACHET'
  | 'OTHER';

interface FormRule {
  label: string;
  verb: string;
  units: string[];
  quick: string[];
  routes: string[];
  /** Word for the quantity when it is counted in packs, not in doses. */
  pack?: string;
}

const SLOT_NAMES = ['Morning', 'Afternoon', 'Evening', 'Night'] as const;
export const RX_SLOTS = SLOT_NAMES;

export const RX_FORMS: Record<RxForm, FormRule> = {
  TABLET: { label: 'Tablet', verb: 'Take', units: ['tablet'], quick: ['½', '1', '2'], routes: ['ORAL'] },
  CAPSULE: { label: 'Capsule', verb: 'Take', units: ['capsule'], quick: ['1', '2'], routes: ['ORAL'] },
  SYRUP: { label: 'Syrup', verb: 'Take', units: ['ml'], quick: ['2.5', '5', '10', '15'], routes: ['ORAL'], pack: 'bottle' },
  DROPS: {
    label: 'Drops',
    verb: 'Put',
    units: ['drop'],
    quick: ['1', '2', '3'],
    routes: ['EYE', 'EAR', 'NASAL', 'ORAL'],
    pack: 'bottle',
  },
  INJECTION: {
    label: 'Injection',
    verb: 'Give',
    units: ['ml', 'unit', 'mg', 'vial', 'ampoule'],
    quick: ['1', '2'],
    routes: ['IM', 'IV', 'SC'],
  },
  CREAM: { label: 'Cream / Ointment', verb: 'Apply', units: [''], quick: [], routes: ['TOPICAL'], pack: 'tube' },
  INHALER: { label: 'Inhaler', verb: 'Inhale', units: ['puff'], quick: ['1', '2'], routes: ['INHALATION'], pack: 'inhaler' },
  SACHET: { label: 'Sachet / Powder', verb: 'Take', units: ['sachet'], quick: ['1'], routes: ['ORAL'] },
  OTHER: { label: 'Other', verb: 'Use', units: [''], quick: [], routes: ['ORAL', 'TOPICAL', 'OTHER'], pack: 'pack' },
};

export const RX_ROUTE_LABELS: Record<string, string> = {
  ORAL: 'By mouth',
  SUBLINGUAL: 'Under the tongue',
  EYE: 'Eye',
  EAR: 'Ear',
  NASAL: 'Nose',
  IM: 'IM (muscle)',
  IV: 'IV (vein)',
  SC: 'SC (under the skin)',
  TOPICAL: 'On the skin',
  INHALATION: 'Inhale',
  OTHER: 'Other',
};

export type RxSchedule = 'DAILY' | 'SOS' | 'STAT' | 'Q6H' | 'Q8H' | 'ALTERNATE' | 'WEEKLY';

export const RX_SCHEDULES: Array<{ value: RxSchedule; label: string; frequency: string }> = [
  { value: 'DAILY', label: 'Every day', frequency: '' },
  { value: 'SOS', label: 'Only when needed (SOS)', frequency: 'SOS (When needed)' },
  { value: 'STAT', label: 'One dose now (STAT)', frequency: 'STAT (One dose now)' },
  { value: 'Q8H', label: 'Every 8 hours', frequency: 'Every 8 hours' },
  { value: 'Q6H', label: 'Every 6 hours', frequency: 'Every 6 hours' },
  { value: 'ALTERNATE', label: 'Alternate days', frequency: 'Alternate days' },
  { value: 'WEEKLY', label: 'Once a week', frequency: 'Once a week' },
];

export type RxTiming = '' | 'BEFORE_FOOD' | 'AFTER_FOOD' | 'WITH_FOOD';
const TIMING_TEXT: Record<RxTiming, string> = {
  '': '',
  BEFORE_FOOD: 'before food',
  AFTER_FOOD: 'after food',
  WITH_FOOD: 'with food',
};

export interface RxLine {
  key: string;
  name: string;
  genericName?: string;
  strength: string;
  form: RxForm;
  /** A typed name that does not say what it is: the doctor chooses the type before anything else. */
  askType: boolean;
  /** Picked from this hospital's pharmacy list; its name, form and strength are then fixed. */
  fromPharmacy: boolean;
  stock: number;
  amount: string;
  unit: string;
  /** A different amount at each time of day, e.g. 2 in the morning and 1 at night. */
  varied: boolean;
  amounts: string[];
  slots: boolean[];
  schedule: RxSchedule;
  length: string;
  lengthUnit: 'days' | 'weeks' | 'months';
  /** Empty means: use the counted quantity. */
  quantity: string;
  timing: RxTiming;
  route: string;
  note: string;
}

export interface PharmacyMedicine {
  id: string;
  name: string;
  genericName: string | null;
  strength: string | null;
  dosageForm: string | null;
  stock: number;
}

const FORM_WORDS: Array<[RegExp, RxForm]> = [
  [/\b(syrup|syp|suspension|susp|solution|liquid|linctus|elixir)\b/i, 'SYRUP'],
  [/\b(drops?|eye|ear|nasal)\b/i, 'DROPS'],
  [/\b(inj|injection|vial|ampoule|insulin)\b/i, 'INJECTION'],
  [/\b(cream|ointment|oint|gel|lotion)\b/i, 'CREAM'],
  [/\b(inhaler|rotacaps?|respules?|puff)\b/i, 'INHALER'],
  [/\b(sachet|powder|ors)\b/i, 'SACHET'],
  [/\b(cap|caps|capsules?)\b/i, 'CAPSULE'],
  [/\b(tab|tabs|tablets?)\b/i, 'TABLET'],
];

export function guessForm(text: string): RxForm | null {
  return FORM_WORDS.find(([pattern]) => pattern.test(text))?.[1] ?? null;
}

/** "1/2", "½", "1½" and "2.5" as numbers; null when it is not an amount. */
export function parseAmount(raw: string): number | null {
  const text = raw.trim().replace('¼', '.25').replace('½', '.5').replace('¾', '.75');
  if (/^1\/2$/.test(text)) return 0.5;
  if (/^1\/4$/.test(text)) return 0.25;
  if (!/^\d*\.?\d+$/.test(text)) return null;
  const n = Number(text);
  return n > 0 && n <= 1000 ? n : null;
}

// 0.5 is written ½: a missed decimal point would turn it into 5
function amountText(n: number): string {
  const whole = Math.floor(n);
  const part = ({ 0.25: '¼', 0.5: '½', 0.75: '¾' } as Record<number, string>)[n - whole];
  return part ? `${whole || ''}${part}` : String(n);
}

function withUnit(n: number, unit: string): string {
  if (unit === 'ml' || unit === 'mg') return `${n} ${unit}`;
  return `${amountText(n)} ${unit}${n > 1 ? 's' : ''}`;
}

/** Tablets and the like, where the pharmacy hands out one piece per dose. */
const isCounted = (line: RxLine) => ['tablet', 'capsule', 'sachet', 'vial', 'ampoule'].includes(line.unit);
const isDaily = (line: RxLine) => line.schedule === 'DAILY';
const isVaried = (line: RxLine) => line.varied && isDaily(line) && line.unit !== '';

/** The amount at each time of day; 0 when nothing is taken then, null when not filled in. */
function slotAmounts(line: RxLine): Array<number | null> {
  return line.slots.map((on, i) => (on ? parseAmount(isVaried(line) ? line.amounts[i] : line.amount) : 0));
}

let nextKey = 0;
export function newLine(name: string, medicine?: PharmacyMedicine): RxLine {
  const known = medicine
    ? guessForm(medicine.dosageForm || '') || guessForm(medicine.name)
    : guessForm(name);
  const form = known || 'OTHER';
  return {
    key: `${Date.now()}-${nextKey++}`,
    name: name.trim(),
    genericName: medicine?.genericName || undefined,
    strength: medicine?.strength || '',
    fromPharmacy: Boolean(medicine),
    stock: medicine?.stock || 0,
    slots: [false, false, false, false],
    amounts: ['', '', '', ''],
    varied: false,
    schedule: 'DAILY',
    length: '',
    lengthUnit: 'days',
    quantity: '',
    timing: '',
    note: '',
    ...formDefaults(form),
    askType: !known && !medicine,
  };
}

/** What a dosage form settles by itself. Only a tablet or capsule starts at 1; a liquid dose is always asked. */
export function formDefaults(form: RxForm): Pick<RxLine, 'form' | 'askType' | 'unit' | 'amount' | 'route'> {
  const rule = RX_FORMS[form];
  return {
    form,
    askType: false,
    unit: rule.units[0],
    amount: form === 'TABLET' || form === 'CAPSULE' || form === 'SACHET' ? '1' : '',
    route: rule.routes.length === 1 ? rule.routes[0] : '',
  };
}

export function lengthInDays(line: RxLine): number | null {
  const n = Number(line.length);
  if (!Number.isInteger(n) || n < 1) return null;
  const days = n * { days: 1, weeks: 7, months: 30 }[line.lengthUnit];
  return days <= 366 ? days : null;
}

/** What is still to be filled in, in the doctor's words. */
export function missingFields(line: RxLine): string[] {
  if (line.askType) return ['type of medicine'];
  const missing: string[] = [];
  if (line.name.trim().length < 2) missing.push('medicine name');
  if (line.form === 'OTHER') {
    if (!line.amount.trim()) missing.push('how much');
  } else if (line.form !== 'CREAM') {
    const amounts = isVaried(line) ? slotAmounts(line) : [parseAmount(line.amount)];
    if (amounts.includes(null)) missing.push('how much');
  }
  if (isDaily(line) && !line.slots.some(Boolean)) missing.push('time of day');
  if (!line.route) missing.push('where it is given');
  if (line.schedule !== 'STAT' && !(line.schedule === 'SOS' && !line.length) && !lengthInDays(line)) {
    missing.push('how long');
  }
  if (line.quantity && !(Number.isInteger(Number(line.quantity)) && Number(line.quantity) > 0)) {
    missing.push('a whole number for quantity');
  }
  return missing;
}

/** Applies a change. A quantity typed for the old dose does not survive a new dose that can be counted. */
export function changeLine(line: RxLine, change: Partial<RxLine>): RxLine {
  const next = { ...line, ...change };
  const doseChanged = ['amount', 'amounts', 'unit', 'varied', 'slots', 'schedule', 'length', 'lengthUnit'].some((k) => k in change);
  return doseChanged && countedQuantity({ ...next, quantity: '' }) !== null ? { ...next, quantity: '' } : next;
}

/** Total of all doses in the line's own unit; null when it cannot be counted (SOS, creams). */
export function totalAmount(line: RxLine): number | null {
  if (line.form === 'CREAM' || line.form === 'OTHER') return null;
  if (line.schedule === 'DAILY') {
    const days = lengthInDays(line);
    const amounts = slotAmounts(line);
    if (!days || amounts.includes(null)) return null;
    return (amounts as number[]).reduce((sum, n) => sum + n, 0) * days || null;
  }
  const each = parseAmount(line.amount);
  if (!each || line.schedule === 'SOS') return null;
  if (line.schedule === 'STAT') return each;
  const days = lengthInDays(line);
  if (!days) return null;
  const doses = { Q6H: days * 4, Q8H: days * 3, ALTERNATE: Math.ceil(days / 2), WEEKLY: Math.ceil(days / 7) }[line.schedule];
  return doses * each;
}

/** Tablets are counted. A bottle is counted only when its size is in the name ("100 ml"), else it is one pack. */
export function countedQuantity(line: RxLine): number | null {
  const total = totalAmount(line);
  if (isCounted(line)) return total && Math.ceil(total);
  if (!RX_FORMS[line.form].pack) return null;
  if (line.form !== 'SYRUP' || !total) return 1;
  const size = `${line.name} ${line.strength}`.match(/(?<![\/\d.])(\d{2,4})\s*ml\b/i);
  return size ? Math.ceil(total / Number(size[1])) : 1;
}

export function quantityUnit(line: RxLine): string {
  return RX_FORMS[line.form].pack || line.unit;
}

function dosageText(line: RxLine): string {
  if (line.form === 'CREAM') return 'Thin layer';
  if (line.form === 'OTHER') return line.amount.trim();
  if (isVaried(line)) {
    const amounts = slotAmounts(line);
    if (new Set(amounts.filter(Boolean)).size > 1) {
      return SLOT_NAMES.map((name, i) => (amounts[i] ? `${withUnit(amounts[i]!, line.unit)} ${name.toLowerCase()}` : ''))
        .filter(Boolean)
        .join(', ');
    }
    return withUnit(amounts.find(Boolean) || 0, line.unit);
  }
  return withUnit(parseAmount(line.amount) || 0, line.unit);
}

/** "1-0-1 (Morning, Night)": the pattern doctors write, with the words so nobody has to decode it. */
function frequencyText(line: RxLine): string {
  if (!isDaily(line)) return RX_SCHEDULES.find((s) => s.value === line.schedule)!.frequency;
  const amounts = slotAmounts(line);
  const marks = amounts.map((n) => (!n ? '0' : isCounted(line) ? amountText(n) : '1'));
  const names = SLOT_NAMES.filter((_, i) => line.slots[i]);
  // Without an evening dose it is the usual three-part morning-afternoon-night pattern
  const pattern = line.slots[2] ? marks : [marks[0], marks[1], marks[3]];
  return `${pattern.join('-')} (${names.join(', ')})`;
}

function durationText(line: RxLine): string {
  if (line.schedule === 'STAT') return 'One dose';
  if (!line.length) return 'As needed';
  return `${Number(line.length)} ${Number(line.length) === 1 ? line.lengthUnit.slice(0, -1) : line.lengthUnit}`;
}

/** One plain sentence the doctor can read back before signing. Only for a complete line. */
export function sentence(line: RxLine): string {
  const verb = RX_FORMS[line.form].verb;
  const dose = line.form === 'CREAM' ? 'a thin layer' : dosageText(line);
  const names = SLOT_NAMES.filter((_, i) => line.slots[i]).map((n) => n.toLowerCase());
  const slotsText = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
  const when = {
    DAILY: dose.includes(names[0] || '-') ? '' : slotsText,
    SOS: 'only when needed',
    STAT: 'one dose now',
    Q6H: 'every 6 hours',
    Q8H: 'every 8 hours',
    ALTERNATE: 'on alternate days',
    WEEKLY: 'once a week',
  }[line.schedule];
  const howLong = line.schedule === 'STAT' || !line.length ? '' : `for ${durationText(line)}`;
  return [`${verb} ${dose}`, when, TIMING_TEXT[line.timing], howLong].filter(Boolean).join(', ');
}

/** The line as the server, pharmacy, print-out and patient portal store it. */
export function toPrescriptionItem(line: RxLine) {
  const label = RX_FORMS[line.form].label.split(' ')[0];
  const needsForm = !line.fromPharmacy && line.form !== 'OTHER' && !guessForm(line.name);
  const quantity = line.quantity ? Number(line.quantity) : countedQuantity(line);
  return {
    medicationName: needsForm ? `${line.name.trim()} ${label}` : line.name.trim(),
    genericName: line.genericName,
    strength: line.strength.trim() || undefined,
    dosage: dosageText(line),
    route: line.route || undefined,
    frequency: frequencyText(line),
    duration: durationText(line),
    durationDays: line.schedule === 'STAT' ? undefined : lengthInDays(line) || undefined,
    quantity: quantity || undefined,
    timing: line.timing || undefined,
    instructions: line.note.trim() || undefined,
  };
}

/**
 * Reads a saved draft. Lines from the older form had free-text doses: their medicine name is kept and the
 * dose is asked again. Dictated lines are dropped, because nobody had confirmed them.
 */
export function readDraft(raw: unknown): RxLine[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item: any) => {
    if (item && Array.isArray(item.slots) && Array.isArray(item.amounts) && RX_FORMS[item.form as RxForm]) {
      return [item as RxLine];
    }
    if (!item?.medicationName || item.fromVoice) return [];
    return [{ ...newLine(String(item.medicationName)), strength: item.strength || '', note: item.instructions || '' }];
  });
}
