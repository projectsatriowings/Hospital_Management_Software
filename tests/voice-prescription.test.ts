import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const createMock = vi.fn();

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
    beta = { messages: { create: createMock } };
  }
  return { default: Anthropic };
});

import { parseDictatedPrescription } from '../apps/api/src/services/voicePrescriptionService';

function textResponse(payload: unknown, stop_reason = 'end_turn') {
  return {
    model: 'claude-opus-5-5',
    stop_reason,
    content: [{ type: 'text', text: JSON.stringify(payload) }],
  };
}

describe('voice prescription parsing', () => {
  const savedKey = process.env.ANTHROPIC_API_KEY;
  beforeEach(() => {
    process.env.ANTHROPIC_API_KEY = 'test-key';
    createMock.mockReset();
  });
  afterEach(() => {
    if (savedKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = savedKey;
  });

  it('returns items and marks fields the doctor did not dictate', async () => {
    createMock.mockResolvedValue(
      textResponse({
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
          },
        ],
        notes: 'Review after 5 days',
      })
    );

    const result = await parseDictatedPrescription(
      'paracetamol 650 one tablet twice daily after food for 5 days, pantoprazole 40 before breakfast'
    );

    expect(result.items).toHaveLength(2);
    expect(result.items[0].incompleteFields).toEqual([]);
    expect(result.items[1].incompleteFields).toEqual(['dosage', 'duration']);
    expect(result.notes).toBe('Review after 5 days');

    // Request uses structured outputs with the transcript wrapped as data.
    const req = createMock.mock.calls[0][0];
    expect(req.model).toBe('claude-opus-5-5');
    expect(req.output_config.format.type).toBe('json_schema');
    expect(req.messages[0].content).toContain('<transcript>');
  });

  it('drops items without a medicine name', async () => {
    createMock.mockResolvedValue(
      textResponse({
        items: [
          { medicationName: '', strength: '', dosage: '', route: '', frequency: '', duration: '', durationDays: null, timing: '', instructions: '' },
        ],
        notes: '',
      })
    );
    const result = await parseDictatedPrescription('good morning, please sit');
    expect(result.items).toEqual([]);
  });

  it('reports a clear error when the AI refuses', async () => {
    createMock.mockResolvedValue({ model: 'claude-opus-5-5', stop_reason: 'refusal', content: [] });
    await expect(parseDictatedPrescription('some text here')).rejects.toMatchObject({
      code: 'VOICE_AI_REFUSED',
      statusCode: 422,
    });
  });

  it('reports not-configured when no API key is set', async () => {
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_AUTH_TOKEN;
    await expect(parseDictatedPrescription('tab paracetamol')).rejects.toMatchObject({
      code: 'VOICE_AI_NOT_CONFIGURED',
      statusCode: 503,
    });
    expect(createMock).not.toHaveBeenCalled();
  });
});
