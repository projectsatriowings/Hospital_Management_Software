// Rule-based prescription text parser.
// Turns dictated / OCR'd prescription text into structured prescription items.
// Clinical safety principle: NEVER invent or guess missing dosage, route,
// frequency, duration, or food timing. Missing fields remain empty so the
// doctor sees them as incomplete and completes/verifies them before signing.

export type FoodTiming = 'BEFORE_FOOD' | 'AFTER_FOOD' | 'WITH_FOOD' | '';

export interface ParsedRxItem {
  medicationName: string;
  strength?: string;
  dosage: string;
  route: string;
  frequency: string;
  duration: string;
  durationDays?: number;
  quantity?: number;
  timing: FoodTiming;
  instructions?: string;
  incompleteFields?: string[];
  /** Drafted by voice/AI: only the Sign button may send it, never closing the consultation. */
  fromVoice?: boolean;
  /** Generic name of a recognised brand, for the allergy check. */
  genericName?: string;
  /** Why the doctor must check this line. Cleared when the doctor confirms it. */
  reviewReasons?: string[];
  suggestions?: Array<{ medicationName: string; genericName: string }>;
  heard?: string;
}

/** True while a doubtful dictated line has not been confirmed by the doctor. */
export function rxNeedsCheck(item: Partial<ParsedRxItem>): boolean {
  return Boolean(item.reviewReasons?.length);
}

const FREQUENCY_LABELS: Record<string, string> = {
  '1-0-0': '1-0-0 (Once Daily)',
  '0-1-0': '0-1-0 (Once Daily)',
  '0-0-1': '0-0-1 (At Night)',
  '1-0-1': '1-0-1 (Twice Daily)',
  '1-1-0': '1-1-0 (Twice Daily)',
  '0-1-1': '0-1-1 (Twice Daily)',
  '1-1-1': '1-1-1 (Thrice Daily)',
  '1-1-1-1': '1-1-1-1 (Four Times Daily)',
  '2-0-2': '2-0-2 (Twice Daily)',
  '2-2-2': '2-2-2 (Thrice Daily)',
};

const NON_MEDICINE_CONVERSATION_PATTERNS: RegExp[] = [
  /^(hello|hi|good\s+(morning|afternoon|evening)|thank\s+you|thanks|please\s+sit|how\s+are\s+you|okay|ok|alright|bye)\b/i,
  /^(patient\s+(has|is|complains|reports|feels)|history\s+of|on\s+examination|bp\s+is|temp\s+is|pulse\s+is|spo2\s+is|diagnosis\s+is)/i,
  /^(come\s+back|follow\s+up\s+after|drink\s+plenty|take\s+rest\s+and)/i,
];

function dosesPerDay(frequency: string): number | null {
  const m = frequency.match(/^(\d+(?:-\d+){1,3})/);
  if (!m) return null;
  return m[1].split('-').reduce((sum, n) => sum + parseInt(n, 10), 0);
}

function extractTiming(text: string): { timing: FoodTiming; cleaned: string } {
  const cleaned = text;
  const beforePatterns = [
    /\bbefore\s+(food|meals?|eating|breakfast|lunch|dinner)\b/i,
    /\bbf\b/i,
    /\bon\s+an?\s+empty\s+stomach\b/i,
    /சாப்பாட்டுக்கு\s*முன்/,
    /சாப்பிடுவதற்கு\s*முன்/,
  ];
  const withPatterns = [/\bwith\s+(food|meals?)\b/i, /சாப்பாட்டுடன்/];
  const afterPatterns = [
    /\bafter\s+(food|meals?|eating|breakfast|lunch|dinner)\b/i,
    /\baf\b/i,
    /சாப்பாட்டுக்கு\s*(பின்|பிறகு|அப்புறம்)/,
    /சாப்பிட்ட\s*பிறகு/,
  ];

  for (const p of beforePatterns) {
    if (p.test(cleaned)) return { timing: 'BEFORE_FOOD', cleaned: cleaned.replace(p, ' ') };
  }
  for (const p of withPatterns) {
    if (p.test(cleaned)) return { timing: 'WITH_FOOD', cleaned: cleaned.replace(p, ' ') };
  }
  for (const p of afterPatterns) {
    if (p.test(cleaned)) return { timing: 'AFTER_FOOD', cleaned: cleaned.replace(p, ' ') };
  }
  // Never guess timing if not dictated
  return { timing: '', cleaned };
}

function extractFrequency(text: string): { frequency: string; cleaned: string } {
  const cleaned = text;

  const numeric = cleaned.match(/\b(\d(?:\s*-\s*\d){1,3})\b/);
  if (numeric) {
    const key = numeric[1].replace(/\s+/g, '');
    return {
      frequency: FREQUENCY_LABELS[key] || key,
      cleaned: cleaned.replace(numeric[0], ' '),
    };
  }

  const rules: { pattern: RegExp; frequency: string }[] = [
    { pattern: /\b(once|one\s+time|1\s+time)\s*(a\s+)?(day|daily)\b/i, frequency: '1-0-0 (Once Daily)' },
    { pattern: /\bOD\b/, frequency: '1-0-0 (Once Daily)' },
    { pattern: /ஒரு\s*வேளை/, frequency: '1-0-0 (Once Daily)' },
    { pattern: /\b(twice|two\s+times|2\s+times)\s*(a\s+)?(day|daily)\b/i, frequency: '1-0-1 (Twice Daily)' },
    { pattern: /\b(BD|BID)\b/, frequency: '1-0-1 (Twice Daily)' },
    { pattern: /(இரண்டு|ரெண்டு)\s*வேளை/, frequency: '1-0-1 (Twice Daily)' },
    { pattern: /\b(thrice|three\s+times|3\s+times)\s*(a\s+)?(day|daily)\b/i, frequency: '1-1-1 (Thrice Daily)' },
    { pattern: /\b(TDS|TID)\b/, frequency: '1-1-1 (Thrice Daily)' },
    { pattern: /மூன்று\s*வேளை/, frequency: '1-1-1 (Thrice Daily)' },
    { pattern: /\b(four\s+times|4\s+times)\s*(a\s+)?(day|daily)\b/i, frequency: '1-1-1-1 (Four Times Daily)' },
    { pattern: /\bQID\b/, frequency: '1-1-1-1 (Four Times Daily)' },
    { pattern: /\b(at\s+night|bedtime|night\s+only|HS)\b/i, frequency: '0-0-1 (At Night)' },
    { pattern: /இரவு\s*(மட்டும்|வேளை)/, frequency: '0-0-1 (At Night)' },
    { pattern: /\bmorning\s+only\b/i, frequency: '1-0-0 (Morning)' },
    { pattern: /\b(SOS|when\s+needed|as\s+needed|if\s+needed)\b/i, frequency: 'SOS (When Needed)' },
    { pattern: /தேவைப்படும்\s*போது/, frequency: 'SOS (When Needed)' },
  ];

  for (const rule of rules) {
    if (rule.pattern.test(cleaned)) {
      return { frequency: rule.frequency, cleaned: cleaned.replace(rule.pattern, ' ') };
    }
  }

  const everyHours = cleaned.match(/\bevery\s+(\d+)\s+hours?\b/i);
  if (everyHours) {
    return {
      frequency: `Every ${everyHours[1]} hours`,
      cleaned: cleaned.replace(everyHours[0], ' '),
    };
  }

  // Never guess frequency if not dictated
  return { frequency: '', cleaned };
}

function extractDuration(text: string): { duration: string; durationDays?: number; cleaned: string } {
  const cleaned = text;

  const weeks = cleaned.match(/\b(?:for\s+|x\s*)?(\d+)\s*weeks?\b/i);
  if (weeks) {
    const n = parseInt(weeks[1], 10);
    return {
      duration: `${n} week${n > 1 ? 's' : ''}`,
      durationDays: n * 7,
      cleaned: cleaned.replace(weeks[0], ' '),
    };
  }

  const tamilWeeks = cleaned.match(/(\d+)\s*வாரம்/);
  if (tamilWeeks) {
    const n = parseInt(tamilWeeks[1], 10);
    return {
      duration: `${n} week${n > 1 ? 's' : ''}`,
      durationDays: n * 7,
      cleaned: cleaned.replace(tamilWeeks[0], ' '),
    };
  }

  const months = cleaned.match(/\b(?:for\s+|x\s*)?(\d+)\s*months?\b/i);
  if (months) {
    const n = parseInt(months[1], 10);
    return {
      duration: `${n} month${n > 1 ? 's' : ''}`,
      durationDays: n * 30,
      cleaned: cleaned.replace(months[0], ' '),
    };
  }

  const days = cleaned.match(/\b(?:for\s+|x\s*)?(\d+)\s*days?\b/i);
  if (days) {
    const n = parseInt(days[1], 10);
    return {
      duration: `${n} day${n > 1 ? 's' : ''}`,
      durationDays: n,
      cleaned: cleaned.replace(days[0], ' '),
    };
  }

  const tamilDays = cleaned.match(/(\d+)\s*(நாட்கள்|நாள்கள்)/);
  if (tamilDays) {
    const n = parseInt(tamilDays[1], 10);
    return {
      duration: `${n} day${n > 1 ? 's' : ''}`,
      durationDays: n,
      cleaned: cleaned.replace(tamilDays[0], ' '),
    };
  }

  // Never guess duration if not dictated
  return { duration: '', durationDays: undefined, cleaned };
}

function extractFormAndRoute(text: string): { route: string; hasFormPrefix: boolean; cleaned: string } {
  let cleaned = text;
  let route = '';
  let hasFormPrefix = false;

  // Explicit route phrases anywhere in line
  const explicitRoutes: { pattern: RegExp; route: string }[] = [
    { pattern: /\b(iv|intravenous)\b/i, route: 'IV' },
    { pattern: /\b(im|intramuscular)\b/i, route: 'IM' },
    { pattern: /\b(sublingual|sl)\b/i, route: 'SUBLINGUAL' },
    { pattern: /\b(topical|external\s+use)\b/i, route: 'TOPICAL' },
    { pattern: /\b(inhalation|inhaled)\b/i, route: 'INHALATION' },
    { pattern: /\b(oral|orally|by\s+mouth)\b/i, route: 'ORAL' },
  ];
  for (const r of explicitRoutes) {
    if (r.pattern.test(cleaned)) {
      route = r.route;
      cleaned = cleaned.replace(r.pattern, ' ');
      break;
    }
  }

  // Form prefixes (English & Tamil)
  const forms: { pattern: RegExp; route: string }[] = [
    { pattern: /^(tab\.?|tablet)\s+/i, route: 'ORAL' },
    { pattern: /^(cap\.?|capsule)\s+/i, route: 'ORAL' },
    { pattern: /^(syp\.?|syrup)\s+/i, route: 'ORAL' },
    { pattern: /^(susp\.?|suspension)\s+/i, route: 'ORAL' },
    { pattern: /^(inj\.?|injection)\s+/i, route: 'INJECTION' },
    { pattern: /^(cream|oint\.?|ointment|gel)\s+/i, route: 'TOPICAL' },
    { pattern: /^(drops?|eye\s*drops?|ear\s*drops?|nasal\s*drops?)\s+/i, route: 'TOPICAL' },
    { pattern: /^(inhaler|puff)\s+/i, route: 'INHALATION' },
    { pattern: /^மாத்திரை\s+/, route: 'ORAL' },
    { pattern: /^சிரப்\s+/, route: 'ORAL' },
    { pattern: /^ஊசி\s+/, route: 'INJECTION' },
  ];

  for (const f of forms) {
    if (f.pattern.test(cleaned)) {
      hasFormPrefix = true;
      if (!route) route = f.route;
      cleaned = cleaned.replace(f.pattern, '');
      break;
    }
  }

  // Also strip trailing Tamil form words if spoken after medicine name
  const trailingTamilForms: { pattern: RegExp; route: string }[] = [
    { pattern: /\s+மாத்திரை\b/, route: 'ORAL' },
    { pattern: /\s+சிரப்\b/, route: 'ORAL' },
    { pattern: /\s+ஊசி\b/, route: 'INJECTION' },
  ];
  for (const tf of trailingTamilForms) {
    if (tf.pattern.test(cleaned)) {
      hasFormPrefix = true;
      if (!route) route = tf.route;
      cleaned = cleaned.replace(tf.pattern, ' ');
    }
  }

  return { route, hasFormPrefix, cleaned };
}

function extractDosage(text: string): { dosage: string; cleaned: string } {
  const cleaned = text;
  const m = cleaned.match(
    /\b(\d+(?:\.\d+)?)\s*(tablets?|tabs?|capsules?|caps?|ml|drops?|puffs?|teaspoons?|tsp|spoons?|units?)\b/i
  );
  if (m) {
    const rawUnit = m[2].toLowerCase().replace(/s$/, '');
    const unit =
      rawUnit === 'tab' ? 'tablet' : rawUnit === 'cap' ? 'capsule' : rawUnit;
    const amount = m[1];
    const dosage = unit === 'ml' ? `${amount}ml` : `${amount} ${unit}${amount !== '1' ? 's' : ''}`;
    return { dosage, cleaned: cleaned.replace(m[0], ' ') };
  }
  // Never guess dosage if not dictated
  return { dosage: '', cleaned };
}

function extractStrength(text: string): { strength?: string; cleaned: string } {
  const cleaned = text;
  const conc = cleaned.match(/\b(\d+(?:\.\d+)?\s*(?:mg|mcg|g|iu)\s*\/\s*\d+(?:\.\d+)?\s*ml)\b/i);
  if (conc) {
    return { strength: conc[1].replace(/\s+/g, ''), cleaned: cleaned.replace(conc[0], ' ') };
  }
  const m = cleaned.match(/\b(\d+(?:\.\d+)?)\s*(mg|mcg|g|iu|%)\b/i);
  if (m) {
    return { strength: `${m[1]}${m[2].toLowerCase()}`, cleaned: cleaned.replace(m[0], ' ') };
  }
  return { cleaned };
}

function extractQuantity(text: string): { quantity?: number; cleaned: string } {
  const m = text.match(/(?:#|qty\s*[:=]?\s*|quantity\s*[:=]?\s*)(\d+)\b/i);
  if (m) {
    return { quantity: parseInt(m[1], 10), cleaned: text.replace(m[0], ' ') };
  }
  return { cleaned: text };
}

function extractInstructions(text: string): { instructions?: string; cleaned: string } {
  const patterns = [
    /\b(if\s+fever|for\s+fever|for\s+pain|if\s+pain|with\s+warm\s+water|with\s+plenty\s+of\s+water|apply\s+locally|until\s+finished|do\s+not\s+chew)\b/i,
  ];
  const notes: string[] = [];
  let cleaned = text;
  for (const p of patterns) {
    const m = cleaned.match(p);
    if (m) {
      notes.push(m[1].trim());
      cleaned = cleaned.replace(p, ' ');
    }
  }
  return {
    instructions: notes.length > 0 ? notes.join('; ') : undefined,
    cleaned,
  };
}

function cleanName(text: string): string {
  return text
    .replace(/[,:;•·\-–—.]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(and|also|then|next|with|take|give|rx)\s+/i, '')
    .trim();
}

export function getMissingRxFields(item: Partial<ParsedRxItem>): string[] {
  const missing: string[] = [];
  if (!item.medicationName?.trim()) missing.push('medicationName');
  if (!item.dosage?.trim()) missing.push('dosage');
  if (!item.route?.trim()) missing.push('route');
  if (!item.frequency?.trim()) missing.push('frequency');
  if (!item.duration?.trim()) missing.push('duration');
  return missing;
}

function parseLine(rawLine: string): ParsedRxItem | null {
  let line = rawLine.replace(/\s+/g, ' ').trim();
  if (!line || line.replace(/[^A-Za-z\u0B80-\u0BFF]/g, '').length < 3) return null;

  for (const conv of NON_MEDICINE_CONVERSATION_PATTERNS) {
    if (conv.test(line)) return null;
  }

  const form = extractFormAndRoute(line);
  line = form.cleaned;

  const timing = extractTiming(line);
  line = timing.cleaned;

  const freq = extractFrequency(line);
  line = freq.cleaned;

  const dur = extractDuration(line);
  line = dur.cleaned;

  const qty = extractQuantity(line);
  line = qty.cleaned;

  const instr = extractInstructions(line);
  line = instr.cleaned;

  const strength = extractStrength(line);
  line = strength.cleaned;

  const dosage = extractDosage(line);
  line = dosage.cleaned;

  const name = cleanName(line);
  if (!name || name.replace(/[^A-Za-z\u0B80-\u0BFF]/g, '').length < 3) return null;

  // Guard against unrelated long conversational sentences without any prescription signal
  const hasAnySignal = Boolean(
    form.hasFormPrefix ||
      form.route ||
      strength.strength ||
      dosage.dosage ||
      freq.frequency ||
      dur.duration ||
      timing.timing ||
      qty.quantity
  );
  const wordCount = name.split(/\s+/).length;
  if (!hasAnySignal && wordCount > 3) {
    return null;
  }

  const perDay = freq.frequency ? dosesPerDay(freq.frequency) : null;
  const computedQty =
    qty.quantity ?? (perDay && dur.durationDays ? perDay * dur.durationDays : undefined);

  const item: ParsedRxItem = {
    medicationName: name,
    strength: strength.strength,
    dosage: dosage.dosage,
    route: form.route,
    frequency: freq.frequency,
    duration: dur.duration,
    durationDays: dur.durationDays,
    quantity: computedQty,
    timing: timing.timing,
    instructions: instr.instructions,
  };
  item.incompleteFields = getMissingRxFields(item);
  return item;
}

/**
 * Parse free-form prescription text (dictated or OCR'd) into structured items.
 * Splits on newlines, semicolons, numbered list items, and sentence boundaries.
 */
export function parsePrescriptionText(text: string): ParsedRxItem[] {
  if (!text || !text.trim()) return [];

  const protectedText = text.replace(/\b(Tab|Cap|Syp|Inj|Susp|Oint|Dr|Mr|Mrs|St)\./gi, '$1');

  const lines = protectedText
    .split(/\r?\n|;/)
    .flatMap((line) => line.split(/\b(?:and\s+also|next\s+medicine)\b/i))
    .flatMap((line) => line.split(/(?<=\.)\s+(?=[A-Z])/))
    .map((l) => l.replace(/^\s*\d+[\).\s]+/, '').trim())
    .filter(Boolean);

  const items: ParsedRxItem[] = [];
  for (const line of lines) {
    const item = parseLine(line);
    if (item) items.push(item);
  }
  return items;
}
