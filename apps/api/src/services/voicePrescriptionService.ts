import Anthropic from '@anthropic-ai/sdk';
import { AppError } from '../utils/errors';

/**
 * Turns a doctor's dictated prescription (English transcript) into structured
 * prescription items using Claude with structured outputs.
 *
 * Clinical safety: the model is told never to guess. Anything not dictated stays
 * empty and is listed in `incompleteFields`, so the doctor completes it before
 * signing. Output is always a draft; nothing is saved here.
 */

const MODEL = 'claude-opus-5-5';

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
  incompleteFields: string[];
}

export interface VoiceRxResult {
  items: VoiceRxItem[];
  /** Spoken content that was not a medicine order (e.g. advice), for the doctor to see. */
  notes: string;
  warnings: string[];
  model: string;
}

const ITEM_SCHEMA = {
  type: 'object',
  properties: {
    medicationName: { type: 'string', description: 'Drug name as dictated, with form prefix if said (e.g. "Tab Paracetamol"). Empty if unclear.' },
    strength: { type: 'string', description: 'Strength such as "650 mg". Empty if not said.' },
    dosage: { type: 'string', description: 'Amount per dose, e.g. "1 tablet", "5 ml". Empty if not said.' },
    route: { type: 'string', enum: [...ROUTE_OPTIONS, ''], description: 'Empty if not said and not obvious from the form (tablet/capsule/syrup = ORAL).' },
    frequency: { type: 'string', description: `One of: ${FREQUENCY_OPTIONS.join(' | ')}; or "Every N hours"; empty if not said.` },
    duration: { type: 'string', description: 'e.g. "5 days", "2 weeks", "1 month". Empty if not said.' },
    durationDays: { type: ['integer', 'null'], description: 'Duration converted to days, or null if no duration was said.' },
    timing: { type: 'string', enum: [...TIMING_OPTIONS], description: 'Relation to food. Empty if not said.' },
    instructions: { type: 'string', description: 'Any extra instruction said for this drug. Empty if none.' },
  },
  required: ['medicationName', 'strength', 'dosage', 'route', 'frequency', 'duration', 'durationDays', 'timing', 'instructions'],
  additionalProperties: false,
} as const;

const OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    items: { type: 'array', items: ITEM_SCHEMA },
    notes: { type: 'string', description: 'Non-medicine advice that was dictated (diet, rest, follow-up). Empty if none.' },
  },
  required: ['items', 'notes'],
  additionalProperties: false,
} as const;

const SYSTEM_PROMPT = `You convert a doctor's dictated prescription into structured prescription items for an Indian hospital's OPD software.

The transcript comes from browser speech recognition, so expect recognition errors: fix obvious drug-name mishearings only when the intended drug is clear (for example "para cetamol" -> "Paracetamol", "pan 40" -> "Pantoprazole 40 mg" only if "Pan 40" was clearly the brand). Keep brand names as brand names.

Rules — this is a medical record, so accuracy matters more than completeness:
- Only output medicines the doctor actually ordered. Ignore greetings, history, examination findings and diagnosis text.
- Never invent a dose, strength, frequency, duration, route or food timing. If something was not said, leave it as an empty string (or null for durationDays). The doctor fills gaps in before signing.
- Route: you may set ORAL when the form is tablet, capsule, syrup or suspension. Otherwise use what was said.
- Map spoken frequencies to the listed options: "once daily"/"OD" -> "1-0-0 (Once Daily)", "twice daily"/"BD" -> "1-0-1 (Twice Daily)", "three times"/"TDS" -> "1-1-1 (Thrice Daily)", "four times"/"QID" -> "1-1-1-1 (Four Times Daily)", "at night"/"HS" -> "0-0-1 (At Night)", "SOS"/"when needed" -> "SOS (When Needed)". Spoken numbers like "one zero one" mean "1-0-1 (Twice Daily)".
- One item per medicine, in the order dictated.
- Put general advice (diet, rest, review after N days) in notes, not in items.`;

let client: Anthropic | null = null;

function voiceError(status: number, message: string, code: string): AppError {
  return new AppError(status, code, message);
}

export function isVoiceAiConfigured(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
}

function getClient(): Anthropic {
  if (!client) client = new Anthropic();
  return client;
}

function computeIncomplete(item: VoiceRxItem): string[] {
  return REQUIRED_FIELDS.filter((f) => !String(item[f] ?? '').trim());
}

export async function parseDictatedPrescription(transcript: string): Promise<VoiceRxResult> {
  if (!isVoiceAiConfigured()) {
    throw voiceError(503, 'AI voice prescription is not configured on this server.', 'VOICE_AI_NOT_CONFIGURED');
  }

  let response;
  try {
    response = await getClient().beta.messages.create({
      model: MODEL,
      max_tokens: 4096,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: SYSTEM_PROMPT,
      // Short extraction task: low effort keeps latency down for the doctor.
      output_config: {
        effort: 'low',
        format: { type: 'json_schema', schema: OUTPUT_SCHEMA as unknown as Record<string, unknown> },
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

  let parsed: { items: Omit<VoiceRxItem, 'incompleteFields'>[]; notes: string };
  try {
    parsed = JSON.parse(text);
  } catch {
    throw voiceError(502, 'AI returned an unreadable result. Please try again.', 'VOICE_AI_BAD_OUTPUT');
  }

  const items: VoiceRxItem[] = (parsed.items || [])
    .filter((i) => i.medicationName?.trim())
    .map((i) => {
      const item: VoiceRxItem = { ...i, incompleteFields: [] };
      item.incompleteFields = computeIncomplete(item);
      return item;
    });

  return {
    items,
    notes: parsed.notes || '',
    warnings: [],
    model: (response as any).model || MODEL,
  };
}
