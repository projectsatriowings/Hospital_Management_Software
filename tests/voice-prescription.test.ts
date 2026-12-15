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
  const keys = ['NVIDIA_API_KEY', 'NVIDIA_BASE_URL', 'NVIDIA_MODEL', 'VOICE_AI_PROVIDER', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'];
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

import { parseDictatedPrescription, isVoiceAiConfigured } from '../apps/api/src/services/voicePrescriptionService';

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

  it('isVoiceAiConfigured returns true when NVIDIA_API_KEY is set (default provider)', () => {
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

  it('isVoiceAiConfigured returns false when no keys are set', () => {
    delete process.env.VOICE_AI_PROVIDER;
    delete process.env.NVIDIA_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_AUTH_TOKEN;
    expect(isVoiceAiConfigured()).toBe(false);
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
