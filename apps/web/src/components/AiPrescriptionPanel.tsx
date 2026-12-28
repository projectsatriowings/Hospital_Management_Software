'use client';

import { formatDateTimeIN } from '@/lib/dateFormat';
import React, { useState, useRef, useEffect, useCallback } from 'react';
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
  Timer,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Eye,
} from 'lucide-react';
import { parsePrescriptionText, ParsedRxItem, getMissingRxFields, rxNeedsCheck } from '@/lib/rxParser';
import { toWav, listMics, openMic, savedMicId, saveMicId, watchLevel, SILENT_PEAK } from '@/lib/voiceAudio';
import { opdApi, ApiClientError } from '@/lib/api';

export interface VoiceConsentInfo {
  consented: boolean;
  grantedAt?: string | null;
  withdrawnAt?: string | null;
  recordedById?: string | null;
  recordedByName?: string | null;
  patientId?: string;
  encounterId?: string;
}

interface AiPrescriptionPanelProps {
  onItemsParsed: (items: ParsedRxItem[]) => void;
  /** Optional callback for allergy conflicts / STT alerts so the parent can color-code rows. */
  onAllergyConflicts?: (conflicts: AllergyConflict[], alerts: SttAlert[]) => void;
  /** When set, dictation is converted by the server-side AI (with allergy check). */
  encounterId?: string;
  /** Persisted encounter-level voice/AI consent state loaded from the backend. */
  initialVoiceConsent?: VoiceConsentInfo | null;
  /** When true, locks voice/photo/drafting controls (e.g. completed encounter). */
  disabled?: boolean;
}

interface AllergyConflict {
  medicationName: string;
  allergen: string;
  severity: string;
  warning: string;
}

interface SttCorrection {
  original: string;
  corrected: string;
  confidence?: number;
}

interface SttAlert {
  type: string;
  message: string;
  severity?: 'low' | 'medium' | 'high';
}

interface TimingMs {
  stt: number;
  parse: number;
  total: number;
}

type Mode = 'voice' | 'photo';
type VoiceStage = 'idle' | 'listening' | 'review';

const MAX_AUDIO_MB = 15;
const AUDIO_MIME_TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'] as const;

function chooseMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  for (const mime of AUDIO_MIME_TYPES) {
    if (MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return '';
}

function msToReadable(ms: number): string {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return m > 0 ? `${m}:${rem.toString().padStart(2, '0')}` : `${rem}s`;
}

function rowStatus(item: ParsedRxItem, conflicts: AllergyConflict[], sttAlerts: SttAlert[]): 'green' | 'amber' | 'red' {
  const missing = getMissingRxFields(item);
  const hasConflict = conflicts.some((c) => c.medicationName.toLowerCase() === item.medicationName.toLowerCase());
  const hasAlert = sttAlerts.some((a) => a.severity === 'high');
  if (hasConflict || hasAlert) return 'red';
  if (missing.length > 0 || rxNeedsCheck(item)) return 'amber';
  return 'green';
}

export { rowStatus, type AllergyConflict, type SttAlert };

export default function AiPrescriptionPanel({
  onItemsParsed,
  onAllergyConflicts,
  encounterId,
  initialVoiceConsent,
  disabled = false,
}: AiPrescriptionPanelProps) {
  const [mode, setMode] = useState<Mode>('voice');
  const [stage, setStage] = useState<VoiceStage>('idle');
  const [text, setText] = useState('');
  const [interimText, setInterimText] = useState('');
  const [listening, setListening] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [speechSupported, setSpeechSupported] = useState(true);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiNotes, setAiNotes] = useState<string | null>(null);
  const [allergyConflicts, setAllergyConflicts] = useState<AllergyConflict[]>([]);
  const [micConsent, setMicConsent] = useState<boolean>(Boolean(initialVoiceConsent?.consented));
  const [consentMeta, setConsentMeta] = useState<VoiceConsentInfo | null>(initialVoiceConsent ?? null);
  const [consentSaving, setConsentSaving] = useState(false);
  const [ocrProgress, setOcrProgress] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sttCorrections, setSttCorrections] = useState<SttCorrection[]>([]);
  const [sttAlerts, setSttAlerts] = useState<SttAlert[]>([]);
  const [timingMs, setTimingMs] = useState<TimingMs | null>(null);
  const [aiFallback, setAiFallback] = useState(false);
  const [mics, setMics] = useState<Array<{ id: string; name: string }>>([]);
  const [micId, setMicId] = useState('');
  const [silentMic, setSilentMic] = useState<string | null>(null);

  const recognitionRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textRef = useRef('');
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pendingAutoConvertRef = useRef(false);
  const processedFinalIndicesRef = useRef<Set<number>>(new Set());

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      try {
        pendingAutoConvertRef.current = false;
        if (timerRef.current) clearInterval(timerRef.current);
        recognitionRef.current?.stop?.();
      } catch {
        // ignore
      }
    };
  }, []);

  useEffect(() => {
    textRef.current = text;
  }, [text]);

  // Check MediaRecorder support
  useEffect(() => {
    setSpeechSupported(typeof MediaRecorder !== 'undefined' && chooseMimeType() !== '');
  }, []);

  const refreshMics = useCallback(async () => {
    try {
      const found = await listMics();
      setMics(found);
      const saved = savedMicId();
      setMicId(found.some((m) => m.id === saved) ? saved : found[0]?.id ?? '');
    } catch {
      // ignore: the default microphone is used
    }
  }, []);

  useEffect(() => {
    void refreshMics();
    navigator.mediaDevices?.addEventListener?.('devicechange', refreshMics);
    return () => navigator.mediaDevices?.removeEventListener?.('devicechange', refreshMics);
  }, [refreshMics]);

  // Hydrate persisted encounter consent on load/reload (stays unchecked unless consented for this encounter)
  useEffect(() => {
    setMicConsent(Boolean(initialVoiceConsent?.consented));
    setConsentMeta(initialVoiceConsent ?? null);
  }, [initialVoiceConsent, encounterId]);

  const stopAndCancelRecording = () => {
    pendingAutoConvertRef.current = false;
    audioChunksRef.current = [];
    stopRecordingTimer();
    try {
      if (recognitionRef.current && recognitionRef.current.state !== 'inactive') {
        recognitionRef.current.stop();
      }
    } catch {
      // ignore
    }
    setListening(false);
    setInterimText('');
    setStage('idle');
  };

  const handleConsentToggle = async (checked: boolean) => {
    setError(null);
    setMessage(null);

    if (!checked) {
      stopAndCancelRecording();
    }

    setMicConsent(checked);
    if (!checked) {
      setConsentMeta((prev) => (prev ? { ...prev, consented: false, grantedAt: null } : null));
    }

    if (!encounterId) {
      if (!checked) setMessage('Voice/AI consent revoked. Recording stopped.');
      return;
    }

    setConsentSaving(true);
    try {
      const res = await opdApi.setVoiceConsent(encounterId, checked);
      const saved = res.data;
      setMicConsent(Boolean(saved.consented));
      setConsentMeta(saved);
      if (!checked) {
        setMessage('Voice/AI consent revoked. Recording stopped.');
      }
    } catch (err: any) {
      setMicConsent(!checked);
      setError(err?.message || 'Failed to update patient voice consent.');
    } finally {
      setConsentSaving(false);
    }
  };

  const startRecordingTimer = () => {
    setRecordingSeconds(0);
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = setInterval(() => setRecordingSeconds((s) => s + 1), 1000);
  };

  const stopRecordingTimer = () => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  };

  const toParsedItem = (raw: any): ParsedRxItem => {
    const durationDays = typeof raw.durationDays === 'number' && raw.durationDays > 0 ? raw.durationDays : undefined;
    const explicitQty = typeof raw.quantity === 'number' && raw.quantity > 0 ? Math.round(raw.quantity) : undefined;
    const item: ParsedRxItem = {
      // Strength has its own field: joined into the name it would stay there when the doctor changes it.
      medicationName: String(raw.medicationName || '').trim(),
      strength: raw.strength || undefined,
      dosage: raw.dosage || '',
      route: raw.route || '',
      frequency: raw.frequency || '',
      duration: raw.duration || (durationDays ? `${durationDays} days` : ''),
      durationDays,
      quantity: explicitQty,
      timing: raw.timing || '',
      instructions: raw.instructions || undefined,
      fromVoice: true,
      genericName: raw.genericName || undefined,
      reviewReasons: raw.reviewReasons?.length ? raw.reviewReasons : undefined,
      suggestions: raw.suggestions?.length ? raw.suggestions : undefined,
      heard: raw.source_snippet || undefined,
    };
    item.incompleteFields = getMissingRxFields(item);
    return item;
  };

  const clearVoiceState = useCallback(() => {
    setAllergyConflicts([]);
    setSttCorrections([]);
    setSttAlerts([]);
    setTimingMs(null);
    setAiFallback(false);
    setAiNotes(null);
    setError(null);
    setMessage(null);
  }, []);

  const applyParsedItems = async (sourceText: string, fromAutoStop: boolean, sttData?: any) => {
    setAiNotes(null);
    setAllergyConflicts([]);
    setSttCorrections([]);
    setSttAlerts([]);
    setTimingMs(null);
    setAiFallback(false);

    // Only a dictation that just ended sends audio. Re-parse must use the edited transcript,
    // not the old recording.
    const audioBlob = fromAutoStop && audioChunksRef.current.length > 0
      ? new Blob(audioChunksRef.current, { type: chooseMimeType() || 'audio/webm' })
      : null;
    audioChunksRef.current = [];

    // Preferred path: server-side single-hop voice-to-rx (speech service + allergy check).
    // FIX: audio alone (no typed text) is a valid voice dictation — don't skip the server.
    if (encounterId && (sourceText.trim() || audioBlob)) {
      setAiBusy(true);
      try {
        let serverData: any = null;
        if (audioBlob) {
          serverData = await opdApi.voiceToRx(encounterId, await toWav(audioBlob).catch(() => audioBlob));
        } else {
          // No audio captured (e.g. manual text): fall back to voice-parse endpoint
          serverData = await opdApi.voiceParsePrescription(encounterId, sourceText);
        }

        const data = serverData.data || serverData;
        const aiItems: ParsedRxItem[] = (data.items || []).map(toParsedItem);
        // voice-parse (typed text) names this field differently from voice-to-rx
        const conflicts: AllergyConflict[] = data.allergy_conflicts || data.allergyConflicts || [];
        setAllergyConflicts(conflicts);
        setSttCorrections(data.corrections || []);
        setSttAlerts(data.stt_alerts || []);
        setTimingMs(data.timing_ms || null);
        setAiFallback(data.ai_fallback || false);
        setAiNotes(data.notes?.trim() ? data.notes.trim() : null);

        // Propagate conflicts/alerts to parent for row color-coding
        if (onAllergyConflicts) {
          onAllergyConflicts(conflicts, data.stt_alerts || []);
        }

        // Populate transcript with verified_text (or raw text from voice-parse)
        const verifiedText = data.verified_text || data.raw_text || sourceText;
        setText(verifiedText);
        textRef.current = verifiedText;

        // STT service unreachable/failed -> empty transcript. Be explicit, don't
        // pretend the AI found no medicines when nothing was transcribed at all.
        if (!verifiedText.trim()) {
          setError(
            'No speech was heard in the recording. Check that the right microphone is selected and dictate again, or type the prescription in the text box below and use Re-parse.'
          );
          setStage('review');
          return;
        }

        if (aiItems.length === 0) {
          setError('The AI found no medicines in this dictation. Edit the transcript below or add medicines manually.');
          setStage('review');
          return;
        }
        onItemsParsed(aiItems);
        setStage('review');
        const doubtful = aiItems.filter(rxNeedsCheck).length;
        setMessage(
          `AI drafted ${aiItems.length} medicine${aiItems.length > 1 ? 's' : ''} below. ` +
            (doubtful > 0 ? `${doubtful} must be checked and confirmed. ` : '') +
            'Review and complete any missing fields before signing.'
        );
        return;
      } catch (err) {
        const code = err instanceof ApiClientError ? err.code : '';
        // With audio there is no transcript to fall back on, so the doctor must see the real reason.
        if (audioBlob || code === 'ENCOUNTER_CLOSED' || code === 'VALIDATION_ERROR' || code === 'FORBIDDEN') {
          setError((err as Error).message);
          setStage('review');
          return;
        }
        // Service problem: fall through to client-side parser
        setMessage(null);
      } finally {
        setAiBusy(false);
      }
    }

    // Fallback: client-side rule-based parser (rxParser.ts)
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
    setAiFallback(true);
    if (onAllergyConflicts) {
      onAllergyConflicts([], []);
    }
  };

  const startListening = async () => {
    if (!speechSupported) {
      setError('Voice dictation is not supported in this browser. Please use Chrome, Firefox, Safari, or Edge.');
      return;
    }
    if (!micConsent) {
      setError('Please confirm microphone consent before starting voice dictation.');
      return;
    }

    clearVoiceState();
    const mimeType = chooseMimeType();
    if (!mimeType) {
      setError('No supported audio codec found for MediaRecorder.');
      return;
    }

    setError(null);
    setMessage(null);
    setInterimText('');
    setSilentMic(null);
    audioChunksRef.current = [];
    pendingAutoConvertRef.current = true;

    try {
      const stream = await openMic();
      void refreshMics();
      const micName = stream.getAudioTracks()[0]?.label || 'this microphone';
      const level = watchLevel(stream);
      const startedAt = Date.now();
      const silenceCheck = setInterval(() => {
        setSilentMic(level.peak() < SILENT_PEAK && Date.now() - startedAt > 3000 ? micName : null);
      }, 500);
      const stopLevel = () => {
        clearInterval(silenceCheck);
        level.stop();
        setSilentMic(null);
      };
      const mediaRecorder = new MediaRecorder(stream, { mimeType });
      recognitionRef.current = mediaRecorder;

      mediaRecorder.ondataavailable = (event: BlobEvent) => {
        if (event.data && event.data.size > 0) {
          audioChunksRef.current.push(event.data);
        }
      };

      mediaRecorder.onstart = () => {
        setListening(true);
        setStage('listening');
        startRecordingTimer();
      };

      mediaRecorder.onstop = () => {
        setListening(false);
        stopRecordingTimer();
        const heardNothing = level.peak() < SILENT_PEAK;
        stopLevel();
        // Stop all tracks to release the mic
        stream.getTracks().forEach((t) => t.stop());
        if (recognitionRef.current === mediaRecorder) {
          recognitionRef.current = null;
        }

        // FIX: the recorded audio MUST be sent for transcription + parsing here.
        // Previously onstop only cleaned up, so audio was captured but never used.
        if (pendingAutoConvertRef.current) {
          pendingAutoConvertRef.current = false;
          const hasAudio = audioChunksRef.current.length > 0;
          if (heardNothing) {
            audioChunksRef.current = [];
            setError(`No sound came from "${micName}". Choose another microphone and dictate again.`);
            setStage('idle');
          } else if (hasAudio) {
            void applyParsedItems(textRef.current, true);
          } else if (textRef.current.trim()) {
            void applyParsedItems(textRef.current, true);
          } else {
            setError('No audio was captured. Please speak while recording, then try again.');
            setStage('idle');
          }
        }
      };

      mediaRecorder.onerror = () => {
        setListening(false);
        stopRecordingTimer();
        stopLevel();
        stream.getTracks().forEach((t) => t.stop());
        setError('Voice input error. Please check your microphone and try again.');
        recognitionRef.current = null;
      };

      mediaRecorder.start();
    } catch (err: any) {
      setListening(false);
      setError(err?.message || 'Unable to start microphone. Please allow microphone access.');
      recognitionRef.current = null;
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
        clearVoiceState();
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
    clearVoiceState();
    applyParsedItems(text, false);
  };

  const handleReParse = () => {
    setError(null);
    setMessage(null);
    clearVoiceState();
    applyParsedItems(text, false);
  };

  return (
    <div className="p-3 bg-surface-subtle border border-border rounded-lg space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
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
          {/* One switch to the other mode, so voice mode shows a single microphone button. Locked while
              recording, because switching would hide the Stop button. */}
          <Button
            variant="outline"
            size="sm"
            disabled={listening}
            onClick={() => setMode(mode === 'voice' ? 'photo' : 'voice')}
          >
            {mode === 'voice' ? <Camera className="w-3.5 h-3.5 mr-1" /> : <Mic className="w-3.5 h-3.5 mr-1" />}
            {mode === 'voice' ? 'Photo' : 'Voice'}
          </Button>
        </div>
      </div>

      {mode === 'voice' && (
        <div className="space-y-2">
          {speechSupported ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-text-muted">Tamil + English</span>
              {listening ? (
                <>
                  <Button variant="destructive" size="sm" onClick={stopListening} disabled={aiBusy}>
                    <MicOff className="w-3.5 h-3.5 mr-1" />
                    Stop &amp; Populate
                  </Button>
                  <span className="inline-flex items-center gap-1.5 text-critical font-semibold">
                    <Timer className="w-3 h-3 mr-1" />
                    {msToReadable(recordingSeconds * 1000)}
                  </span>
                  <span className="inline-flex items-center gap-1 text-critical font-semibold">
                    <span className="w-2 h-2 rounded-full bg-critical animate-pulse" />
                    Listening…
                  </span>
                </>
              ) : (
                <Button
                  variant="primary"
                  size="sm"
                  onClick={startListening}
                  disabled={disabled || !micConsent || consentSaving || aiBusy}
                  title={!micConsent ? 'Patient consent is required before starting voice dictation' : undefined}
                >
                  <Mic className="w-3.5 h-3.5 mr-1" />
                  Start Dictation
                </Button>
              )}
              {mics.length > 1 && (
                <select
                  aria-label="Microphone"
                  className="max-w-[220px] px-2 py-1 rounded-md border border-border bg-surface text-text text-xs disabled:opacity-60"
                  value={micId}
                  disabled={disabled || listening || aiBusy}
                  onChange={(e) => {
                    saveMicId(e.target.value);
                    setMicId(e.target.value);
                  }}
                >
                  {mics.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
          ) : (
            <p className="text-text-muted">
              Voice input is not supported in this browser. Please use Chrome/Edge/Firefox/Safari,
              or type the prescription text below.
            </p>
          )}

          {listening && silentMic && (
            <p role="alert" className="p-2 rounded-md bg-critical-bg text-critical-text border border-critical-border">
              No sound is coming from &ldquo;{silentMic}&rdquo;. Stop, choose another microphone, and start again.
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
            disabled={disabled || !micConsent || consentSaving || ocrProgress !== null || aiBusy}
            title={!micConsent ? 'Patient consent is required before using AI prescription parsing' : undefined}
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

      <label className="flex items-start gap-2 text-[11px] text-text-muted cursor-pointer">
        <input
          type="checkbox"
          checked={micConsent}
          disabled={disabled || consentSaving}
          onChange={(e) => void handleConsentToggle(e.target.checked)}
          className="mt-0.5"
        />
        <span className="flex flex-col gap-0.5">
          <span className="flex items-center gap-1 text-text font-medium">
            <ShieldCheck className="w-3.5 h-3.5 text-stable shrink-0" />
            Patient consented to voice recording &amp; AI prescription drafting
          </span>
          <span>
            Raw audio is never stored; only the transcript is sent to the hospital&apos;s AI service
            to draft this prescription. Untick at any time to revoke consent and stop recording.
          </span>
          {consentSaving ? (
            <span className="text-[10px] text-text-muted">
              Saving patient voice consent…
            </span>
          ) : micConsent ? (
            <span className="text-[10px] text-stable-text font-medium">
              {consentMeta?.grantedAt
                ? `Consented on ${formatDateTimeIN(consentMeta.grantedAt)}`
                : 'Consent granted. Voice dictation and AI drafting are enabled.'}
              {consentMeta?.recordedByName ? ` • Recorded by ${consentMeta.recordedByName}` : ''}
            </span>
          ) : (
            <span className="text-[10px] text-text-muted">
              Tick consent above to enable voice dictation and AI drafting.
            </span>
          )}
        </span>
      </label>

      {/* STT Corrections pill bar */}
      {sttCorrections.length > 0 && (
        <div className="p-2 rounded-lg bg-info-bg/40 border border-info-border space-y-1">
          <p className="font-semibold flex items-center gap-1 text-info-text text-[11px]">
            <RefreshCw className="w-3 h-3" />
            STT Corrections
          </p>
          <div className="flex flex-wrap gap-1">
            {sttCorrections.map((c, i) => (
              <span
                key={i}
                className="px-2 py-1 rounded bg-surface border border-border text-xs text-text-muted"
              >
                <span className="text-[10px] text-text-muted line-through">{c.original}</span>
                <span className="ml-1 text-info-text">{c.corrected}</span>
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Critical Clinical Alerts banner */}
      {(sttAlerts.length > 0 || allergyConflicts.length > 0) && (
        <div role="alert" className="p-2 rounded-lg bg-critical-bg text-critical-text border border-critical-border space-y-1">
          <p className="font-semibold flex items-center gap-1">
            <AlertCircle className="w-3.5 h-3.5" />
            Critical Clinical Alerts
          </p>
          {sttAlerts.map((a, i) => (
            <p key={`stt-${i}`} className="text-xs">
              {a.severity === 'high' ? '[HIGH] ' : '[WARN] '}{a.message}
            </p>
          ))}
          {allergyConflicts.map((c, i) => (
            <p key={`rx-${i}`} className="text-xs">
              {c.warning}
            </p>
          ))}
        </div>
      )}

      <textarea
        aria-label="Prescription transcript"
        disabled={disabled}
        className="w-full px-3 py-2 rounded-lg border border-border bg-surface text-text text-xs min-h-[88px] disabled:opacity-60"
        placeholder={
          'Dictated or typed prescription (one medicine per line):\nTab Paracetamol 500mg 1 tablet 1-0-1 x 5 days after food'
        }
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          textRef.current = e.target.value;
        }}
      />

      <div className="flex items-center justify-between gap-2">
        <Button
          variant="outline"
          size="sm"
          className="flex-1"
          disabled={!micConsent || consentSaving || !text.trim() || listening || aiBusy}
          title={!micConsent ? 'Patient consent is required before using AI prescription parsing' : undefined}
          onClick={handleReParse}
        >
          {aiBusy ? (
            <>
              <Loader2 className="w-3.5 h-3.5 mr-1 animate-spin" />
              AI is drafting…
            </>
          ) : (
            <>
              <Wand2 className="w-3.5 h-3.5 mr-1" />
              Re-parse Transcript
            </>
          )}
        </Button>
        {timingMs && (
          <span className="text-[10px] text-text-muted bg-surface p-1 rounded border border-border">
            ⏱ {timingMs.total}ms total ({timingMs.stt}ms STT + {timingMs.parse}ms AI)
          </span>
        )}
      </div>

      {aiFallback && (
        <p className="p-2 rounded-lg bg-stable-bg text-stable-text border border-stable-border text-[11px]">
          <Eye className="w-3 h-3 mr-1" />
          AI unavailable — using basic rule-based parser. Review all fields carefully.
        </p>
      )}

      {allergyConflicts.length > 0 && (
        <div role="alert" className="p-2 rounded-lg bg-critical-bg text-critical-text border border-critical-border space-y-1">
          <p className="font-semibold flex items-center gap-1">
            <AlertTriangle className="w-3.5 h-3.5" />
            Allergy alert
          </p>
          {allergyConflicts.map((c, i) => (
            <p key={i} className="text-xs">{c.warning}</p>
          ))}
        </div>
      )}
      {aiNotes && (
        <p className="p-2 rounded-lg bg-info-bg/40 text-info-text border border-info-border text-[11px]">
          <span className="font-semibold">Advice heard (not added as medicine):</span> {aiNotes}
        </p>
      )}
      {message && (
        <p className="p-2 rounded-lg bg-stable-bg text-stable-text border border-stable-border text-[11px]">
          {message}
        </p>
      )}
      {error && (
        <p role="alert" className="p-2 rounded-lg bg-critical-bg text-critical-text border border-critical-border text-[11px]">
          {error}
        </p>
      )}

      <p className="flex items-start gap-1.5 text-text-muted text-[11px]">
        <AlertTriangle className="w-3 h-3 shrink-0 mt-0.5" />
        Draft only — stopping dictation populates the list below, never signs or transmits.
        Verify every medicine, dose, route, frequency, and duration before signing.
      </p>
    </div>
  );
}
