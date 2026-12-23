import Anthropic from '@anthropic-ai/sdk';
import { AppError } from '../utils/errors';
import { z } from 'zod';

/**
 * Turns a doctor's dictated prescription into structured prescription items.
 *
 * Default provider is VoiceRx, the hospital's own speech service (Tamil + English):
 * it does speech-to-text and item extraction itself, so nothing leaves the hospital's
 * own machines. NVIDIA NIM (OpenAI-compatible) and Anthropic Claude remain available
 * through VOICE_AI_PROVIDER for English transcripts.
 *
 * Clinical safety: the model is told never to guess. Anything not dictated stays
 * empty and is listed in `incompleteFields`, so the doctor completes it before
 * signing. Output is always a draft; nothing is saved here.
 */

const SYSTEM_PROMPT = `You convert a doctor's dictated prescription into structured prescription items for an Indian hospital's OPD software.

The transcript comes from browser speech recognition (or a local STT microservice), so expect recognition errors: fix obvious drug-name mishearings only when the intended drug is clear (for example "para cetamol" -> "Paracetamol", "pan 40" -> "Pantoprazole 40 mg" only if "Pan 40" was clearly the brand). Keep brand names as brand names.

OUTPUT FORMAT — respond with a JSON object with EXACTLY these keys:
{
  "items": [
    {
      "medicationName": "...",
      "strength": "...",
      "dosage": "...",
      "route": "...",
      "frequency": "...",
      "duration": "...",
      "durationDays": 5,
      "timing": "...",
      "instructions": "...",
      "source_snippet": "..."
    }
  ],
  "notes": "..."
}
Use EXACTLY these field names (especially medicationName, timing, source_snippet). Do not rename them.

Rules — this is a medical record, so accuracy matters more than completeness:
- Only output medicines the doctor actually ordered. Ignore greetings, history, examination findings and diagnosis text.
- Never invent a dose, strength, frequency, duration, route or food timing. If something was not said, leave it as an empty string (or null for durationDays). The doctor fills gaps in before signing.
- Route: you may set ORAL when the form is tablet, capsule, syrup or suspension. Otherwise use what was said.
- Map spoken frequencies to the listed options: "once daily"/"OD" -> "1-0-0 (Once Daily)", "twice daily"/"BD" -> "1-0-1 (Twice Daily)", "three times"/"TDS" -> "1-1-1 (Thrice Daily)", "four times"/"QID" -> "1-1-1-1 (Four Times Daily)", "at night"/"HS" -> "0-0-1 (At Night)", "SOS"/"when needed" -> "SOS (When Needed)". Spoken numbers like "one zero one" mean "1-0-1 (Twice Daily)".
- One item per medicine, in the order dictated.
- Put general advice (diet, rest, review after N days) in notes, not in items.
- For each item, include a short source_snippet quoting the exact words from the transcript that produced this item.
`;

export const FREQUENCY_OPTIONS = [
  '1-0-0 (Once Daily)',
  '0-1-0 (Once Daily)',
  '0-0-1 (At Night)',
  '1-0-0 (Morning)',
  '1-0-1 (Twice Daily)',
  '1-1-0 (Twice Daily)',
  '0-1-1 (Twice Daily)',
  '1-1-1 (Thrice Daily)',
  '1-1-1-1 (Four Times Daily)',
  '2-0-2 (Twice Daily)',
  '2-2-2 (Thrice Daily)',
  'SOS (When Needed)',
] as const;

export const ROUTE_OPTIONS = ['ORAL', 'IV', 'IM', 'SUBLINGUAL', 'TOPICAL', 'INHALATION', 'INJECTION'] as const;
const TIMING_OPTIONS = ['BEFORE_FOOD', 'AFTER_FOOD', 'WITH_FOOD', ''] as const;
const REQUIRED_FIELDS = ['medicationName', 'dosage', 'route', 'frequency', 'duration'] as const;

// Provider selection
export type VoiceAIProvider = 'voicerx' | 'nvidia' | 'anthropic';

export function getVoiceAIProvider(): VoiceAIProvider {
  return (process.env.VOICE_AI_PROVIDER as VoiceAIProvider | undefined) || 'voicerx';
}

export function isVoiceAiConfigured(): boolean {
  const provider = getVoiceAIProvider();
  if (provider === 'voicerx') {
    return true; // has a working default address and needs no key on the same machine
  }
  if (provider === 'nvidia') {
    return Boolean(process.env.NVIDIA_API_KEY);
  }
  return Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
}

// ---------------------------------------------------------------------------
// Shared Zod schema for validating AI output (zero breaking changes downstream)
// ---------------------------------------------------------------------------

const VoiceRxItemSchema = z.object({
  medicationName: z.string().min(1),
  strength: z.string().optional(),
  dosage: z.string().optional(),
  route: z.string().optional(),
  frequency: z.string().optional(),
  duration: z.string().optional(),
  durationDays: z.preprocess(
    (v) => (v === '' || v === null || v === undefined ? null : Number(v)),
    z.number().int().nonnegative().nullable()
  ).nullish(),
  timing: z.string().optional(),
  instructions: z.string().optional(),
  source_snippet: z.string().optional(),
});

// Normalize model output variations to the canonical field names before validation.
// Nemotron sometimes emits "medicineName" / "foodTiming" despite the explicit prompt.
function normalizeNvidiaOutput(parsed: any): unknown {
  if (!parsed || typeof parsed !== 'object') return parsed;
  const alias = (obj: any, ...keys: string[]): unknown => {
    for (const k of keys) if (obj && obj[k] !== undefined) return obj[k];
    return undefined;
  };
  const normItem = (item: any): any => {
    if (!item || typeof item !== 'object') return item;
    return {
      medicationName: alias(item, 'medicationName', 'medicineName', 'medicine', 'medication', 'drugName') ?? '',
      strength: alias(item, 'strength', 'doseStrength') ?? '',
      dosage: alias(item, 'dosage', 'dose', 'amount') ?? '',
      route: alias(item, 'route', 'routeOfAdministration') ?? '',
      frequency: alias(item, 'frequency', 'howOften', 'freq') ?? '',
      duration: alias(item, 'duration', 'durationText') ?? '',
      durationDays: alias(item, 'durationDays', 'duration_days', 'days') ?? null,
      timing: alias(item, 'timing', 'foodTiming', 'food_timing', 'relationToFood') ?? '',
      instructions: alias(item, 'instructions', 'instruction', 'advice') ?? '',
      source_snippet: alias(item, 'source_snippet', 'sourceSnippet', 'snippet') ?? '',
    };
  };
  return {
    items: Array.isArray(parsed.items) ? parsed.items.map(normItem) : [],
    notes: typeof parsed.notes === 'string' ? parsed.notes : '',
  };
}

const VoiceRxOutputSchema = z.object({
  items: z.array(VoiceRxItemSchema),
  notes: z.string().optional(),
});

type ValidatedVoiceRxOutput = z.infer<typeof VoiceRxOutputSchema>;

export interface VoiceRxItem {
  medicationName: string;
  strength: string;
  dosage: string;
  route: string;
  frequency: string;
  duration: string;
  durationDays: number | null;
  timing: (typeof TIMING_OPTIONS)[number];
  instructions: string;
  source_snippet?: string;
  incompleteFields: string[];
  quantity?: number;
  /** Generic name of a recognised brand, so "Dolo" is still caught by a paracetamol allergy. */
  genericName?: string;
  /** Why the doctor must check this line before signing. Empty when nothing was doubtful. */
  reviewReasons?: string[];
  /** Other medicines it may have been, best first. */
  suggestions?: Array<{ medicationName: string; genericName: string }>;
}

export interface VoiceRxResult {
  items: VoiceRxItem[];
  /** Spoken content that was not a medicine order (e.g. advice), for the doctor to see. */
  notes: string;
  warnings: string[];
  model: string;
  provider: VoiceAIProvider;
  ai_fallback?: boolean;
}

// ---------------------------------------------------------------------------
// Anthropic Claude implementation (kept intact for VOICE_AI_PROVIDER=anthropic)
// ---------------------------------------------------------------------------

const ANTHROPIC_MODEL = 'claude-opus-5-5';

let anthropicClient: Anthropic | null = null;

function voiceError(status: number, message: string, code: string): AppError {
  return new AppError(status, code, message);
}

function getAnthropicClient(): Anthropic {
  if (!anthropicClient) anthropicClient = new Anthropic();
  return anthropicClient;
}

function computeIncomplete(item: VoiceRxItem): string[] {
  return REQUIRED_FIELDS.filter((f) => !String(item[f] ?? '').trim());
}

function normalizeVoiceRxItem(raw: any): VoiceRxItem {
  const item: VoiceRxItem = {
    medicationName: String(raw.medicationName ?? '').trim(),
    strength: String(raw.strength ?? ''),
    dosage: String(raw.dosage ?? ''),
    route: String(raw.route ?? ''),
    frequency: String(raw.frequency ?? ''),
    duration: String(raw.duration ?? ''),
    durationDays: raw.durationDays == null ? null : Number(raw.durationDays),
    timing: (raw.timing ?? '') as (typeof TIMING_OPTIONS)[number],
    instructions: String(raw.instructions ?? ''),
    source_snippet: raw.source_snippet ? String(raw.source_snippet) : undefined,
    incompleteFields: [],
  };
  item.incompleteFields = computeIncomplete(item);
  return item;
}

async function parseWithAnthropic(transcript: string): Promise<VoiceRxResult> {
  if (!isVoiceAiConfigured()) {
    throw voiceError(503, 'AI voice prescription is not configured on this server.', 'VOICE_AI_NOT_CONFIGURED');
  }

  let response: any;
  try {
    response = await getAnthropicClient().beta.messages.create({
      model: ANTHROPIC_MODEL,
      max_tokens: 4096,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: SYSTEM_PROMPT,
      // Short extraction task: low effort keeps latency down for the doctor.
      output_config: {
        effort: 'low',
        format: { type: 'json_schema', schema: { type: 'object', properties: { items: { type: 'array' }, notes: { type: 'string' } } } as unknown as Record<string, unknown> },
      },
      messages: [
        {
          role: 'user',
          content: `Dictated prescription transcript:\n<transcript>\n${transcript}\n</transcript>`,
        },
      ],
    });
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) {
      throw voiceError(503, 'AI voice prescription API key is invalid.', 'VOICE_AI_AUTH_FAILED');
    }
    if (err instanceof Anthropic.RateLimitError) {
      throw voiceError(429, 'AI voice prescription is busy. Please try again in a moment.', 'VOICE_AI_RATE_LIMITED');
    }
    if (err instanceof Anthropic.APIError) {
      throw voiceError(502, `AI voice prescription failed (${err.status}).`, 'VOICE_AI_UPSTREAM_ERROR');
    }
    throw voiceError(502, 'AI voice prescription service is unreachable.', 'VOICE_AI_UNREACHABLE');
  }

  if (response.stop_reason === 'refusal') {
    throw voiceError(422, 'The AI could not process this dictation. Please type the prescription.', 'VOICE_AI_REFUSED');
  }
  if (response.stop_reason === 'max_tokens') {
    throw voiceError(422, 'Dictation is too long. Please dictate fewer medicines at a time.', 'VOICE_AI_TRUNCATED');
  }

  const text = response.content
    .filter((b: any) => b.type === 'text')
    .map((b: any) => b.text)
    .join('');

  let parsed: { items: unknown[]; notes?: string };
  try {
    parsed = JSON.parse(text);
  } catch {
    throw voiceError(502, 'AI returned an unreadable result. Please try again.', 'VOICE_AI_BAD_OUTPUT');
  }

  const validation = VoiceRxOutputSchema.safeParse(parsed);
  if (!validation.success) {
    throw voiceError(502, 'AI returned an invalid prescription structure. Please try again.', 'VOICE_AI_BAD_OUTPUT');
  }

  const items: VoiceRxItem[] = (validation.data.items || [])
    .filter((i: any) => String(i.medicationName ?? '').trim())
    .map(normalizeVoiceRxItem);

  return {
    items,
    notes: validation.data.notes || '',
    warnings: [],
    model: response.model || ANTHROPIC_MODEL,
    provider: 'anthropic',
  };
}

// ---------------------------------------------------------------------------
// NVIDIA NIM implementation (OpenAI-compatible chat/completions)
// ---------------------------------------------------------------------------

function getNvidiaConfig() {
  const apiKey = process.env.NVIDIA_API_KEY;
  const baseUrl = process.env.NVIDIA_BASE_URL || 'https://integrate.api.nvidia.com/v1';
  const model = process.env.NVIDIA_MODEL || 'nemotron super 120v';
  return { apiKey, baseUrl, model };
}

async function parseWithNvidia(transcript: string): Promise<VoiceRxResult> {
  const { apiKey, baseUrl, model } = getNvidiaConfig();

  if (!apiKey) {
    throw voiceError(503, 'AI voice prescription is not configured on this server. Set NVIDIA_API_KEY or switch VOICE_AI_PROVIDER=anthropic.', 'VOICE_AI_NOT_CONFIGURED');
  }

  const url = `${baseUrl.replace(/\/$/, '')}/chat/completions`;

  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0,
        max_tokens: 8192,
        // Disable chain-of-thought on reasoning models (nemotron) for low latency.
        // NVIDIA NIM accepts this via chat_template_kwargs; non-reasoning models ignore it.
        chat_template_kwargs: { thinking: false },
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: `Dictated prescription transcript:\n<transcript>\n${transcript}\n</transcript>` },
        ],
      }),
    });
  } catch (err) {
    throw voiceError(502, 'AI voice prescription service is unreachable.', 'VOICE_AI_UNREACHABLE');
  }

  if (!res.ok) {
    const status = res.status;
    if (status === 401 || status === 403) {
      throw voiceError(503, 'AI voice prescription API key is invalid.', 'VOICE_AI_AUTH_FAILED');
    }
    if (status === 429) {
      throw voiceError(429, 'AI voice prescription is busy. Please try again in a moment.', 'VOICE_AI_RATE_LIMITED');
    }
    throw voiceError(502, `AI voice prescription failed (${status}).`, 'VOICE_AI_UPSTREAM_ERROR');
  }

  let body: any;
  try {
    body = await res.json();
  } catch {
    throw voiceError(502, 'AI returned an unreadable result. Please try again.', 'VOICE_AI_BAD_OUTPUT');
  }

  const choices = body.choices || body.data || [];
  const first = choices[0] || {};
  const text = first.message?.content || first.content || '';

  let parsed: { items: unknown[]; notes?: string };
  try {
    parsed = JSON.parse(text);
  } catch {
    throw voiceError(502, 'AI returned an unreadable result. Please try again.', 'VOICE_AI_BAD_OUTPUT');
  }

  const validation = VoiceRxOutputSchema.safeParse(normalizeNvidiaOutput(parsed));
  if (!validation.success) {
    throw voiceError(502, 'AI returned an invalid prescription structure. Please try again.', 'VOICE_AI_BAD_OUTPUT');
  }

  const items: VoiceRxItem[] = (validation.data.items || [])
    .filter((i: any) => String(i.medicationName ?? '').trim())
    .map(normalizeVoiceRxItem);

  return {
    items,
    notes: validation.data.notes || '',
    warnings: [],
    model: body.model || model,
    provider: 'nvidia',
  };
}

// ---------------------------------------------------------------------------
// VoiceRx implementation (own speech service, Tamil + English)
// ---------------------------------------------------------------------------

const VOICERX_TIMEOUT_MS = 55_000;

/** One medicine line as VoiceRx returns it. */
interface VoiceRxLine {
  medicine: string | null;
  generic: string | null;
  form: string | null;
  strength: string | null;
  dose: string | null;
  frequency: string | null;
  timing: string | null;
  route: string | null;
  duration: string | null;
  duration_days: number | null;
  quantity: number | null;
  notes: string | null;
  heard: string | null;
  match_score: number;
  needs_review: boolean;
  review: string[];
  alternatives: Array<{ medicine: string; generic: string }>;
}

interface VoiceRxDraft {
  text: string;
  noisy?: boolean;
  items: VoiceRxLine[];
}

const VOICERX_ROUTES: Record<string, string> = { IV: 'IV', IM: 'IM', SC: 'OTHER', topical: 'TOPICAL', oral: 'ORAL' };
// Only forms with a single possible route. Injections and drops are left for the doctor to choose.
const VOICERX_FORM_ROUTES: Record<string, string> = {
  tablet: 'ORAL',
  capsule: 'ORAL',
  syrup: 'ORAL',
  ointment: 'TOPICAL',
  cream: 'TOPICAL',
  gel: 'TOPICAL',
  inhaler: 'INHALATION',
};
const VOICERX_TIMINGS: Record<string, (typeof TIMING_OPTIONS)[number]> = {
  'before food': 'BEFORE_FOOD',
  'empty stomach (before food)': 'BEFORE_FOOD',
  'after food': 'AFTER_FOOD',
  'with food': 'WITH_FOOD',
};

function voiceRxFrequency(code: string | null): string {
  if (!code) return '';
  if (code === 'STAT') return 'STAT (Immediately)';
  const listed = FREQUENCY_OPTIONS.find((option) => option.startsWith(`${code} (`));
  return listed ?? code.charAt(0).toUpperCase() + code.slice(1);
}

function fromVoiceRxLine(line: VoiceRxLine): VoiceRxItem {
  const sublingual = /sublingual/i.test(line.notes ?? '');
  // Typed "1-0-1 x 5 days" leaves the multiplication sign behind as a note.
  const notes = /^[x×*\s]*$/i.test(line.notes ?? '') ? '' : line.notes ?? '';
  const instructions = [line.route === 'SC' ? 'Subcutaneous (SC)' : '', sublingual ? '' : notes]
    .filter(Boolean)
    .join('; ');
  const item: VoiceRxItem = {
    medicationName: line.medicine ?? '',
    genericName: line.generic ?? undefined,
    strength: line.strength ?? '',
    dosage: line.dose ?? '',
    route: sublingual
      ? 'SUBLINGUAL'
      : (line.route && VOICERX_ROUTES[line.route]) || (!line.route && VOICERX_FORM_ROUTES[line.form ?? '']) || '',
    frequency: voiceRxFrequency(line.frequency),
    duration: line.duration ?? '',
    durationDays: line.duration_days,
    quantity: line.quantity ?? undefined,
    timing: VOICERX_TIMINGS[line.timing ?? ''] ?? '',
    instructions,
    source_snippet: line.heard ?? undefined,
    incompleteFields: [],
    reviewReasons: line.review.length > 0 ? line.review : line.needs_review ? ['please check this line'] : [],
    // only when the name itself is in doubt, not for example when just the days were unclear
    suggestions: line.review.some((reason) => /medicine|brand|sounds close/.test(reason))
      ? line.alternatives.map((a) => ({ medicationName: a.medicine, genericName: a.generic }))
      : [],
  };
  item.incompleteFields = computeIncomplete(item);
  return item;
}

async function callVoiceRx(path: string, contentType: string, body: string | Buffer): Promise<VoiceRxDraft> {
  const baseUrl = (process.env.VOICERX_URL || 'http://127.0.0.1:8756').replace(/\/$/, '');
  const headers: Record<string, string> = { 'Content-Type': contentType };
  if (process.env.VOICERX_API_KEY) headers.Authorization = `Bearer ${process.env.VOICERX_API_KEY}`;

  let res: Response;
  try {
    res = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers,
      body: body as any,
      signal: AbortSignal.timeout(VOICERX_TIMEOUT_MS),
    });
  } catch {
    throw voiceError(
      503,
      'The voice service (VoiceRx) is not running or cannot be reached. Start VoiceRx, then dictate again.',
      'VOICE_AI_UNREACHABLE'
    );
  }

  const json: any = await res.json().catch(() => null);
  if (res.ok) {
    if (!json || typeof json.text !== 'string' || !Array.isArray(json.items)) {
      throw voiceError(502, 'The voice service returned an unreadable result. Please try again.', 'VOICE_AI_BAD_OUTPUT');
    }
    return json;
  }
  const reason: string | undefined = json?.error?.message;
  switch (res.status) {
    case 401:
      throw voiceError(503, 'The voice service rejected the API key. Check VOICERX_API_KEY.', 'VOICE_AI_AUTH_FAILED');
    case 402:
    case 403:
      throw voiceError(503, `Voice service: ${reason ?? 'access is blocked'}.`, 'VOICE_AI_AUTH_FAILED');
    case 400:
      throw voiceError(422, `The recording could not be used: ${reason ?? 'unknown format'}.`, 'VOICE_AI_BAD_AUDIO');
    case 413:
      throw voiceError(422, 'The dictation is too long. Please dictate up to 5 minutes at a time.', 'VOICE_AI_TRUNCATED');
    case 429:
      throw voiceError(429, `Voice service: ${reason ?? 'limit reached'}.`, 'VOICE_AI_RATE_LIMITED');
    case 503:
      throw voiceError(429, 'The voice service is busy. Please try again in a moment.', 'VOICE_AI_RATE_LIMITED');
    default:
      throw voiceError(502, `The voice service failed (${res.status}). Please try again.`, 'VOICE_AI_UPSTREAM_ERROR');
  }
}

function fromVoiceRxDraft(draft: VoiceRxDraft): VoiceRxResult {
  // A line whose medicine was not recognised is kept with an empty name: dropping it
  // would hide from the doctor that something was dictated there.
  return { items: draft.items.map(fromVoiceRxLine), notes: '', warnings: [], model: 'voicerx', provider: 'voicerx' };
}

/** Speech straight to draft items with the hospital's own voice service. `wav` must be a WAV file. */
export async function dictateWithVoiceRx(
  wav: Buffer
): Promise<{ transcript: string; noisy: boolean; result: VoiceRxResult }> {
  const draft = await callVoiceRx('/v1/prescription', 'audio/wav', wav);
  return { transcript: draft.text, noisy: Boolean(draft.noisy), result: fromVoiceRxDraft(draft) };
}

// ---------------------------------------------------------------------------
// Unified entry point — picks provider based on VOICE_AI_PROVIDER
// ---------------------------------------------------------------------------

export async function parseDictatedPrescription(transcript: string): Promise<VoiceRxResult> {
  const provider = getVoiceAIProvider();

  if (provider === 'voicerx') {
    return fromVoiceRxDraft(await callVoiceRx('/v1/parse', 'application/json', JSON.stringify({ text: transcript })));
  }

  if (provider === 'nvidia') {
    try {
      return await parseWithNvidia(transcript);
    } catch (err) {
      // If NVIDIA is unconfigured or fails hard, surface the error so the route
      // can decide whether to fall back to rxParser on the frontend.
      if (err instanceof AppError && err.code === 'VOICE_AI_NOT_CONFIGURED') {
        throw err;
      }
      throw err;
    }
  }

  return await parseWithAnthropic(transcript);
}

export { SYSTEM_PROMPT };
