'use client';

import React, { useState, useRef, useEffect } from 'react';
import { Button, Badge } from '@enterprise-hms/ui';
import {
  Mic,
  MicOff,
  Camera,
  Sparkles,
  AlertTriangle,
  Loader2,
  Wand2,
  ShieldCheck,
} from 'lucide-react';
import { parsePrescriptionText, ParsedRxItem, getMissingRxFields } from '@/lib/rxParser';
import { opdApi, ApiClientError } from '@/lib/api';

interface AiPrescriptionPanelProps {
  onItemsParsed: (items: ParsedRxItem[]) => void;
  /** When set, dictation is converted by the server-side AI (with allergy check). */
  encounterId?: string;
}

interface AllergyConflict {
  medicationName: string;
  allergen: string;
  severity: string;
  warning: string;
}

// English (India) only. Tamil dictation is out of scope for now.
const DICTATION_LANG = 'en-IN';

type Mode = 'voice' | 'photo';
type VoiceStage = 'idle' | 'listening' | 'review';

export default function AiPrescriptionPanel({ onItemsParsed, encounterId }: AiPrescriptionPanelProps) {
  const [mode, setMode] = useState<Mode>('voice');
  const [stage, setStage] = useState<VoiceStage>('idle');
  const [text, setText] = useState('');
  const [interimText, setInterimText] = useState('');
  const [listening, setListening] = useState(false);
  const [speechSupported, setSpeechSupported] = useState(true);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiNotes, setAiNotes] = useState<string | null>(null);
  const [allergyConflicts, setAllergyConflicts] = useState<AllergyConflict[]>([]);
  const [micConsent, setMicConsent] = useState(false);
  const [ocrProgress, setOcrProgress] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const recognitionRef = useRef<any>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textRef = useRef('');
  const pendingAutoConvertRef = useRef(false);
  const processedFinalIndicesRef = useRef<Set<number>>(new Set());

  useEffect(() => {
    textRef.current = text;
  }, [text]);

  useEffect(() => {
    const SR =
      typeof window !== 'undefined'
        ? (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition
        : null;
    setSpeechSupported(!!SR);
    return () => {
      try {
        pendingAutoConvertRef.current = false;
        recognitionRef.current?.abort?.();
        recognitionRef.current?.stop?.();
      } catch {
        // ignore cleanup errors
      }
    };
  }, []);

  const toParsedItem = (raw: any): ParsedRxItem => {
    const item: ParsedRxItem = {
      medicationName: [raw.medicationName, raw.strength].filter(Boolean).join(' ').trim(),
      strength: raw.strength || undefined,
      dosage: raw.dosage || '',
      route: raw.route || '',
      frequency: raw.frequency || '',
      duration: raw.duration || '',
      durationDays: typeof raw.durationDays === 'number' ? raw.durationDays : undefined,
      timing: raw.timing || '',
      instructions: raw.instructions || undefined,
    };
    item.incompleteFields = getMissingRxFields(item);
    return item;
  };

  const applyParsedItems = async (sourceText: string, fromAutoStop: boolean) => {
    setAiNotes(null);
    setAllergyConflicts([]);

    // Preferred path: server-side AI with the patient's allergy check.
    if (encounterId && sourceText.trim()) {
      setAiBusy(true);
      try {
        const res = await opdApi.voiceParsePrescription(encounterId, sourceText);
        const aiItems = (res.data?.items || []).map(toParsedItem);
        setAllergyConflicts(res.data?.allergyConflicts || []);
        setAiNotes(res.data?.notes?.trim() ? res.data.notes.trim() : null);
        if (aiItems.length === 0) {
          setError('The AI found no medicines in this dictation. Edit the transcript below or add medicines manually.');
          setStage('review');
          return;
        }
        onItemsParsed(aiItems);
        setStage('review');
        setMessage(
          `AI drafted ${aiItems.length} medicine${aiItems.length > 1 ? 's' : ''} below. Review and complete any missing fields before signing.`
        );
        return;
      } catch (err) {
        const code = err instanceof ApiClientError ? err.code : '';
        // Clinical/validation errors are shown as-is; service problems fall back to the basic parser.
        if (code === 'ENCOUNTER_CLOSED' || code === 'VALIDATION_ERROR' || code === 'FORBIDDEN') {
          setError((err as Error).message);
          setStage('review');
          return;
        }
        setMessage(null);
      } finally {
        setAiBusy(false);
      }
    }

    const items = parsePrescriptionText(sourceText);
    if (items.length === 0) {
      setError(
        fromAutoStop
          ? 'No medicines could be identified from the dictation. Edit the transcript below or add medicines manually.'
          : 'No medicines could be identified. Write one medicine per line, e.g. "Tab Paracetamol 500mg 1 tablet 1-0-1 x 5 days after food".'
      );
      setStage('review');
      return;
    }
    onItemsParsed(items);
    setStage('review');
    setMessage(
      `${items.length} medicine${items.length > 1 ? 's' : ''} populated below using the basic parser (AI unavailable). Review and complete any missing fields before signing.`
    );
  };

  const startListening = () => {
    const SR =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) {
      setSpeechSupported(false);
      setError('Voice dictation is not supported in this browser. Please type or use Chrome/Edge.');
      return;
    }
    if (!micConsent) {
      setError('Please confirm microphone consent before starting voice dictation.');
      return;
    }

    setError(null);
    setMessage(null);
    setInterimText('');
    processedFinalIndicesRef.current = new Set();
    pendingAutoConvertRef.current = true;

    const recognition = new SR();
    recognition.lang = DICTATION_LANG;
    recognition.continuous = true;
    recognition.interimResults = true;

    recognition.onresult = (event: any) => {
      let newFinalChunk = '';
      let liveInterim = '';

      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const transcript = result?.[0]?.transcript || '';
        if (result.isFinal) {
          if (!processedFinalIndicesRef.current.has(i)) {
            processedFinalIndicesRef.current.add(i);
            newFinalChunk += (newFinalChunk ? ' ' : '') + transcript.trim();
          }
        } else {
          liveInterim += transcript;
        }
      }

      setInterimText(liveInterim.trim());

      if (newFinalChunk.trim()) {
        setText((prev) => {
          const next = (prev ? prev.replace(/\s+$/, '') + '\n' : '') + newFinalChunk.trim();
          textRef.current = next;
          return next;
        });
      }
    };

    recognition.onerror = (event: any) => {
      pendingAutoConvertRef.current = false;
      setInterimText('');
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        setError('Microphone permission denied. Please allow microphone access in your browser.');
      } else if (event.error === 'no-speech') {
        setError('No speech detected. Please speak closer to the microphone.');
      } else if (event.error === 'audio-capture') {
        setError('No microphone device found. Check your audio input settings.');
      } else if (event.error !== 'aborted') {
        setError(`Voice input error: ${event.error}`);
      }
      setListening(false);
      setStage(textRef.current.trim() ? 'review' : 'idle');
    };

    recognition.onend = () => {
      setListening(false);
      setInterimText('');
      if (pendingAutoConvertRef.current && textRef.current.trim()) {
        pendingAutoConvertRef.current = false;
        applyParsedItems(textRef.current, true);
      } else {
        pendingAutoConvertRef.current = false;
        setStage(textRef.current.trim() ? 'review' : 'idle');
      }
    };

    recognitionRef.current = recognition;
    try {
      recognition.start();
      setListening(true);
      setStage('listening');
    } catch (err: any) {
      pendingAutoConvertRef.current = false;
      setError(err?.message || 'Unable to start microphone.');
      setListening(false);
    }
  };

  const stopListening = () => {
    pendingAutoConvertRef.current = true;
    try {
      recognitionRef.current?.stop();
    } catch {
      setListening(false);
      setInterimText('');
      if (textRef.current.trim()) {
        applyParsedItems(textRef.current, true);
      }
    }
  };

  const handlePhoto = async (file: File) => {
    setError(null);
    setMessage(null);
    setOcrProgress(0);
    try {
      const Tesseract = (await import('tesseract.js')).default;
      const result = await Tesseract.recognize(file, 'eng', {
        logger: (m: any) => {
          if (m.status === 'recognizing text') {
            setOcrProgress(Math.round((m.progress || 0) * 100));
          }
        },
      });
      const ocrText = result.data.text.trim();
      if (!ocrText) {
        setError('No text could be read from this photo. Try a clearer, straight photo in good light.');
      } else {
        setText(ocrText);
        textRef.current = ocrText;
        applyParsedItems(ocrText, false);
      }
    } catch (err: any) {
      setError(err.message || 'Photo reading failed. Please try again.');
    } finally {
      setOcrProgress(null);
    }
  };

  const handleManualConvert = () => {
    setError(null);
    setMessage(null);
    applyParsedItems(text, false);
  };

  return (
    <div className="p-3 bg-surface-subtle border border-border rounded-lg space-y-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-text flex items-center gap-1.5">
          <Sparkles className="w-4 h-4 text-info" />
          Voice &amp; AI Prescription Assistant
        </span>
        <div className="flex items-center gap-1.5">
          {stage !== 'idle' && (
            <Badge
              variant={stage === 'listening' ? 'critical' : 'info'}
              size="sm"
            >
              {stage === 'listening' ? 'Recording' : 'Review Draft'}
            </Badge>
          )}
          <Button
            variant={mode === 'voice' ? 'primary' : 'outline'}
            size="sm"
            onClick={() => setMode('voice')}
          >
            <Mic className="w-3.5 h-3.5 mr-1" />
            Voice
          </Button>
          <Button
            variant={mode === 'photo' ? 'primary' : 'outline'}
            size="sm"
            onClick={() => setMode('photo')}
          >
            <Camera className="w-3.5 h-3.5 mr-1" />
            Photo
          </Button>
        </div>
      </div>

      {mode === 'voice' && (
        <div className="space-y-2">
          {speechSupported ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-text-muted">English (India)</span>
              {listening ? (
                <Button variant="destructive" size="sm" onClick={stopListening}>
                  <MicOff className="w-3.5 h-3.5 mr-1" />
                  Stop &amp; Populate
                </Button>
              ) : (
                <Button variant="primary" size="sm" onClick={startListening}>
                  <Mic className="w-3.5 h-3.5 mr-1" />
                  Start Dictation
                </Button>
              )}
              {listening && (
                <span className="inline-flex items-center gap-1.5 text-critical font-semibold">
                  <span className="w-2 h-2 rounded-full bg-critical animate-pulse" />
                  Listening…
                </span>
              )}
            </div>
          ) : (
            <p className="text-text-muted">
              Voice input is not supported in this browser. Please use Chrome/Edge, or type
              the prescription text below.
            </p>
          )}

          {listening && interimText && (
            <div
              aria-live="polite"
              className="p-2 rounded-md border border-info-border bg-info-bg/40 text-info-text italic"
            >
              Hearing: {interimText}
            </div>
          )}

          <label className="flex items-start gap-2 text-[11px] text-text-muted cursor-pointer">
            <input
              type="checkbox"
              checked={micConsent}
              onChange={(e) => setMicConsent(e.target.checked)}
              className="mt-0.5"
            />
            <span className="flex items-center gap-1">
              <ShieldCheck className="w-3.5 h-3.5 text-stable shrink-0" />
              I consent to browser speech recognition. Raw audio is never recorded or stored; the
              text transcript is sent to the hospital&apos;s AI service only to draft this prescription.
            </span>
          </label>
        </div>
      )}

      {mode === 'photo' && (
        <div className="space-y-2">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) handlePhoto(file);
              e.target.value = '';
            }}
          />
          <Button
            variant="primary"
            size="sm"
            disabled={ocrProgress !== null}
            onClick={() => fileInputRef.current?.click()}
          >
            {ocrProgress !== null ? (
              <>
                <Loader2 className="w-3.5 h-3.5 mr-1 animate-spin" />
                Reading photo… {ocrProgress}%
              </>
            ) : (
              <>
                <Camera className="w-3.5 h-3.5 mr-1" />
                Take / Upload Prescription Photo
              </>
            )}
          </Button>
          <p className="text-text-muted">
            Printed prescriptions read best. Always verify extracted text before signing.
          </p>
        </div>
      )}

      <textarea
        aria-label="Prescription transcript"
        className="w-full px-3 py-2 rounded-lg border border-border bg-surface text-text text-xs min-h-[88px]"
        placeholder={
          'Dictated or typed prescription (one medicine per line):\nTab Paracetamol 500mg 1 tablet 1-0-1 x 5 days after food'
        }
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          textRef.current = e.target.value;
        }}
      />

      <Button
        variant="outline"
        size="sm"
        className="w-full"
        disabled={!text.trim() || listening || aiBusy}
        onClick={handleManualConvert}
      >
        {aiBusy ? (
          <>
            <Loader2 className="w-3.5 h-3.5 mr-1 animate-spin" />
            AI is drafting the prescription…
          </>
        ) : (
          <>
            <Wand2 className="w-3.5 h-3.5 mr-1" />
            Apply Edited Transcript to Medicines
          </>
        )}
      </Button>

      {allergyConflicts.length > 0 && (
        <div role="alert" className="p-2 rounded-lg bg-critical-bg text-critical-text border border-critical-border space-y-1">
          <p className="font-semibold flex items-center gap-1">
            <AlertTriangle className="w-3.5 h-3.5" />
            Allergy alert
          </p>
          {allergyConflicts.map((c, i) => (
            <p key={i}>{c.warning}</p>
          ))}
        </div>
      )}
      {aiNotes && (
        <p className="p-2 rounded-lg bg-info-bg/40 text-info-text border border-info-border">
          <span className="font-semibold">Advice heard (not added as medicine):</span> {aiNotes}
        </p>
      )}

      {message && (
        <p className="p-2 rounded-lg bg-stable-bg text-stable-text border border-stable-border">
          {message}
        </p>
      )}
      {error && (
        <p role="alert" className="p-2 rounded-lg bg-critical-bg text-critical-text border border-critical-border">
          {error}
        </p>
      )}

      <p className="flex items-start gap-1.5 text-text-muted">
        <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
        Draft only — stopping dictation populates the list below, never signs or transmits.
        Verify every medicine, dose, route, frequency, and duration before signing.
      </p>
    </div>
  );
}
