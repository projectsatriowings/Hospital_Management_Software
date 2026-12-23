import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const fetchMock = vi.fn();
const anthropicCreateMock = vi.fn();

vi.mock('@anthropic-ai/sdk', () => {
  class APIError extends Error {
    status: number;
    constructor(status = 500) {
      super('api error');
      this.status = status;
    }
  }
  class AuthenticationError extends APIError {}
  class RateLimitError extends APIError {}
  class Anthropic {
    static APIError = APIError;
    static AuthenticationError = AuthenticationError;
    static RateLimitError = RateLimitError;
    beta = { messages: { create: anthropicCreateMock } };
  }
  return { default: Anthropic };
});

// ---------------------------------------------------------------------------
// Environment helpers
// ---------------------------------------------------------------------------

function clearVoiceEnv() {
  const keys = ['NVIDIA_API_KEY', 'NVIDIA_BASE_URL', 'NVIDIA_MODEL', 'VOICE_AI_PROVIDER', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'VOICERX_URL', 'VOICERX_API_KEY'];
  const saved: Record<string, string | undefined> = {};
  for (const k of keys) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  return saved;
}

function restoreVoiceEnv(saved: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

function setNvidiaEnv() {
  process.env.VOICE_AI_PROVIDER = 'nvidia';
  process.env.NVIDIA_API_KEY = 'test-nvidia-key';
  process.env.NVIDIA_BASE_URL = 'https://integrate.api.nvidia.com/v1';
  process.env.NVIDIA_MODEL = 'nemotron super 120v';
}

function setAnthropicEnv() {
  process.env.VOICE_AI_PROVIDER = 'anthropic';
  process.env.ANTHROPIC_API_KEY = 'test-anthropic-key';
}

// ---------------------------------------------------------------------------
// Import after mocks
// ---------------------------------------------------------------------------

import { parseDictatedPrescription, dictateWithVoiceRx, getVoiceAIProvider, isVoiceAiConfigured } from '../apps/api/src/services/voicePrescriptionService';

function nvidiaJsonResponse(payload: unknown, status = 200, model = 'nemotron super 120v') {
  return new Response(JSON.stringify({ model, choices: [{ message: { content: JSON.stringify(payload) } }] }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('voice prescription — provider configuration', () => {
  const saved = clearVoiceEnv();

  afterEach(() => {
    restoreVoiceEnv(saved);
    fetchMock.mockReset();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('isVoiceAiConfigured returns true when NVIDIA_API_KEY is set under nvidia provider', () => {
    setNvidiaEnv();
    expect(isVoiceAiConfigured()).toBe(true);
  });

  it('isVoiceAiConfigured returns false when NVIDIA_API_KEY is missing under nvidia provider', () => {
    setNvidiaEnv();
    delete process.env.NVIDIA_API_KEY;
    expect(isVoiceAiConfigured()).toBe(false);
  });

  it('isVoiceAiConfigured returns true when ANTHROPIC_API_KEY is set under anthropic provider', () => {
    setAnthropicEnv();
    expect(isVoiceAiConfigured()).toBe(true);
  });

  it('isVoiceAiConfigured returns false when no keys are set under anthropic provider', () => {
    process.env.VOICE_AI_PROVIDER = 'anthropic';
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_AUTH_TOKEN;
    expect(isVoiceAiConfigured()).toBe(false);
  });

  it('uses the own VoiceRx service, which needs no key, when no provider is chosen', () => {
    delete process.env.VOICE_AI_PROVIDER;
    delete process.env.NVIDIA_API_KEY;
    expect(getVoiceAIProvider()).toBe('voicerx');
    expect(isVoiceAiConfigured()).toBe(true);
  });
});

function voiceRxLine(over: Record<string, unknown> = {}) {
  return {
    medicine: 'Dolo', generic: 'Paracetamol', form: 'tablet', strength: '650 mg', dose: '1 tablet', frequency: '1-0-1',
    timing: 'after food', route: null, duration: '5 days', duration_days: 5, quantity: 10, notes: null, heard: 'dolo',
    match_score: 1, needs_review: false, review: [], alternatives: [{ medicine: 'Duolin', generic: 'Levosalbutamol', score: 0.6 }],
    ...over,
  };
}

function voiceRxResponse(items: unknown[], extra: Record<string, unknown> = {}) {
  return new Response(JSON.stringify({ status: 'draft', text: 'dolo ...', items, ...extra }), { status: 200 });
}

describe('voice prescription — VoiceRx provider (own model)', () => {
  const saved = clearVoiceEnv();

  beforeEach(() => {
    clearVoiceEnv();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    restoreVoiceEnv(saved);
    fetchMock.mockReset();
    vi.unstubAllGlobals();
  });

  it('sends the recording only to the own service and maps the line to HMS fields', async () => {
    fetchMock.mockResolvedValue(voiceRxResponse([voiceRxLine()], { noisy: false }));
    const { transcript, noisy, result } = await dictateWithVoiceRx(Buffer.from('RIFF'));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, req] = fetchMock.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:8756/v1/prescription');
    expect(req.headers).toEqual({ 'Content-Type': 'audio/wav' });
    expect(transcript).toBe('dolo ...');
    expect(noisy).toBe(false);
    expect(result.provider).toBe('voicerx');
    expect(result.items[0]).toMatchObject({
      medicationName: 'Dolo', genericName: 'Paracetamol', strength: '650 mg', dosage: '1 tablet', route: 'ORAL',
      frequency: '1-0-1 (Twice Daily)', duration: '5 days', durationDays: 5, quantity: 10, timing: 'AFTER_FOOD',
      incompleteFields: [], reviewReasons: [], suggestions: [],
    });
  });

  it('keeps an unrecognised medicine as an empty, flagged line instead of dropping it', async () => {
    fetchMock.mockResolvedValue(
      voiceRxResponse([
        voiceRxLine({ medicine: null, generic: null, form: null, heard: 'xyz', needs_review: true, review: ['medicine not recognised: please choose it'] }),
      ])
    );
    const { items } = await parseDictatedPrescription('xyz twice daily for five days');
    expect(items).toHaveLength(1);
    expect(items[0].medicationName).toBe('');
    expect(items[0].incompleteFields).toContain('medicationName');
    expect(items[0].reviewReasons).toEqual(['medicine not recognised: please choose it']);
    expect(items[0].suggestions).toEqual([{ medicationName: 'Duolin', genericName: 'Levosalbutamol' }]);
  });

  it('never guesses a route, dose or duration that was not said', async () => {
    fetchMock.mockResolvedValue(
      voiceRxResponse([
        voiceRxLine({ form: 'injection', dose: null, duration: null, duration_days: null, timing: null }),
        voiceRxLine({ form: 'drops' }),
        voiceRxLine({ form: 'tablet', notes: 'sublingual' }),
        voiceRxLine({ form: 'injection', route: 'SC' }),
        voiceRxLine({ form: 'injection', route: 'IV' }),
        voiceRxLine({ frequency: 'every 6 hours' }),
        voiceRxLine({ frequency: 'SOS' }),
        voiceRxLine({ frequency: '0.5-0-0.5' }),
        voiceRxLine({ needs_review: true, review: [] }),
        voiceRxLine({ needs_review: true, review: ['number of days was not clear'] }),
      ])
    );
    const { items } = await parseDictatedPrescription('several lines');
    expect(items[0]).toMatchObject({ route: '', dosage: '', duration: '', durationDays: null, timing: '' });
    expect(items[0].incompleteFields).toEqual(['dosage', 'route', 'duration']);
    expect(items[1].route).toBe('');
    expect(items[2].route).toBe('SUBLINGUAL');
    expect(items[3]).toMatchObject({ route: 'OTHER', instructions: 'Subcutaneous (SC)' });
    expect(items[4].route).toBe('IV');
    expect(items.slice(5, 8).map((i) => i.frequency)).toEqual(['Every 6 hours', 'SOS (When Needed)', '0.5-0-0.5']);
    expect(items[8].reviewReasons).toEqual(['please check this line']);
    expect(items[9]).toMatchObject({ reviewReasons: ['number of days was not clear'], suggestions: [] });
  });

  it('does not print the "x" of a typed "1-0-1 x 5 days" as an instruction', async () => {
    fetchMock.mockResolvedValue(
      voiceRxResponse([voiceRxLine({ notes: 'x' }), voiceRxLine({ notes: '×' }), voiceRxLine({ notes: 'with warm water' })])
    );
    const { items } = await parseDictatedPrescription('Tab Dolo 650mg 1 tablet 1-0-1 x 5 days');
    expect(items.map((i) => i.instructions)).toEqual(['', '', 'with warm water']);
  });

  it('sends the API key to a hosted VoiceRx and explains an ended subscription', async () => {
    process.env.VOICERX_URL = 'https://voice.example.test/';
    process.env.VOICERX_API_KEY = 'vrx_test';
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: { code: 'subscription_expired', message: 'Subscription ended on 2026-12-01' } }), { status: 402 })
    );
    await expect(parseDictatedPrescription('dolo')).rejects.toMatchObject({
      code: 'VOICE_AI_AUTH_FAILED',
      message: 'Voice service: Subscription ended on 2026-12-01.',
    });
    const [url, req] = fetchMock.mock.calls[0];
    expect(url).toBe('https://voice.example.test/v1/parse');
    expect(req.headers.Authorization).toBe('Bearer vrx_test');
  });

  it('tells the doctor to start VoiceRx when it is not running', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    await expect(dictateWithVoiceRx(Buffer.from('RIFF'))).rejects.toMatchObject({ statusCode: 503, code: 'VOICE_AI_UNREACHABLE' });
  });
});

describe('voice prescription — NVIDIA NIM provider', () => {
  const saved = clearVoiceEnv();

  beforeEach(() => {
    setNvidiaEnv();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    restoreVoiceEnv(saved);
    fetchMock.mockReset();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('parses structured JSON from NVIDIA NIM and maps Indian frequencies', async () => {
    fetchMock.mockResolvedValue(
      nvidiaJsonResponse({
        items: [
          {
            medicationName: 'Tab Paracetamol',
            strength: '650 mg',
            dosage: '1 tablet',
            route: 'ORAL',
            frequency: '1-0-1 (Twice Daily)',
            duration: '5 days',
            durationDays: 5,
            timing: 'AFTER_FOOD',
            instructions: '',
            source_snippet: 'paracetamol 650 one tablet twice daily after food for 5 days',
          },
          {
            medicationName: 'Tab Pantoprazole',
            strength: '40 mg',
            dosage: '',
            route: 'ORAL',
            frequency: '1-0-0 (Once Daily)',
            duration: '',
            durationDays: null,
            timing: 'BEFORE_FOOD',
            instructions: '',
            source_snippet: 'pantoprazole 40 before breakfast',
          },
        ],
        notes: 'Review after 5 days',
      })
    );

    const result = await parseDictatedPrescription(
      'paracetamol 650 one tablet twice daily after food for 5 days, pantoprazole 40 before breakfast'
    );

    expect(result.provider).toBe('nvidia');
    expect(result.model).toBe('nemotron super 120v');
    expect(result.items).toHaveLength(2);
    expect(result.items[0].incompleteFields).toEqual([]);
    expect(result.items[0].source_snippet).toContain('paracetamol');
    expect(result.items[1].incompleteFields).toEqual(['dosage', 'duration']);
    expect(result.notes).toBe('Review after 5 days');

    const req = fetchMock.mock.calls[0][1];
    expect(req.method).toBe('POST');
    expect(JSON.parse(req.body as string).model).toBe('nemotron super 120v');
    expect(JSON.parse(req.body as string).temperature).toBe(0);
    expect(JSON.parse(req.body as string).response_format).toEqual({ type: 'json_object' });
    expect(JSON.parse(req.body as string).chat_template_kwargs).toEqual({ thinking: false });
    const prompt = JSON.parse(req.body as string).messages[1].content;
    expect(prompt).toContain('<transcript>');
  });

  it('returns VOICE_AI_NOT_CONFIGURED (503) when NVIDIA_API_KEY is missing', async () => {
    delete process.env.NVIDIA_API_KEY;
    await expect(parseDictatedPrescription('tab paracetamol')).rejects.toMatchObject({
      code: 'VOICE_AI_NOT_CONFIGURED',
      statusCode: 503,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('maps OD/BD/TDS/QID/HS/SOS spoken frequencies', async () => {
    fetchMock.mockResolvedValue(
      nvidiaJsonResponse({
        items: [
          { medicationName: 'Tab A', strength: '', dosage: '1 tablet', route: 'ORAL', frequency: '1-0-0 (Once Daily)', duration: '', durationDays: null, timing: '', instructions: '', source_snippet: 'tab a once daily' },
          { medicationName: 'Tab B', strength: '', dosage: '1 tablet', route: 'ORAL', frequency: '1-0-1 (Twice Daily)', duration: '', durationDays: null, timing: '', instructions: '', source_snippet: 'tab b bd' },
          { medicationName: 'Tab C', strength: '', dosage: '1 tablet', route: 'ORAL', frequency: '1-1-1 (Thrice Daily)', duration: '', durationDays: null, timing: '', instructions: '', source_snippet: 'tab c tds' },
          { medicationName: 'Tab D', strength: '', dosage: '1 tablet', route: 'ORAL', frequency: '1-1-1-1 (Four Times Daily)', duration: '', durationDays: null, timing: '', instructions: '', source_snippet: 'tab d qid' },
          { medicationName: 'Tab E', strength: '', dosage: '1 tablet', route: 'ORAL', frequency: '0-0-1 (At Night)', duration: '', durationDays: null, timing: '', instructions: '', source_snippet: 'tab e hs' },
          { medicationName: 'Tab F', strength: '', dosage: '1 tablet', route: 'ORAL', frequency: 'SOS (When Needed)', duration: '', durationDays: null, timing: '', instructions: '', source_snippet: 'tab f sos' },
        ],
        notes: '',
      })
    );

    const result = await parseDictatedPrescription('tab a once daily, tab b bd, tab c tds, tab d qid, tab e hs, tab f sos');
    expect(result.items).toHaveLength(6);
    expect(result.items[0].frequency).toBe('1-0-0 (Once Daily)');
    expect(result.items[1].frequency).toBe('1-0-1 (Twice Daily)');
    expect(result.items[2].frequency).toBe('1-1-1 (Thrice Daily)');
    expect(result.items[3].frequency).toBe('1-1-1-1 (Four Times Daily)');
    expect(result.items[4].frequency).toBe('0-0-1 (At Night)');
    expect(result.items[5].frequency).toBe('SOS (When Needed)');
  });
});

describe('voice prescription — Anthropic provider (fallback)', () => {
  const saved = clearVoiceEnv();

  beforeEach(() => {
    setAnthropicEnv();
    anthropicCreateMock.mockReset();
  });

  afterEach(() => {
    restoreVoiceEnv(saved);
    vi.restoreAllMocks();
  });

  it('uses Anthropic Claude when VOICE_AI_PROVIDER=anthropic', async () => {
    anthropicCreateMock.mockResolvedValue({
      model: 'claude-opus-5-5',
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify({ items: [], notes: '' }) }],
    });

    const result = await parseDictatedPrescription('tab paracetamol 500mg');
    expect(result.provider).toBe('anthropic');
    expect(anthropicCreateMock).toHaveBeenCalled();
  });
});
