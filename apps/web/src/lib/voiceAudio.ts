// Microphone helpers for voice prescriptions.

const RATE = 16000;
const MIC_KEY = 'hms_voice_mic';

/** Loudest sample below this means the microphone is giving no voice at all (wrong or muted microphone). */
export const SILENT_PEAK = 0.02;

/** Browsers record WebM or MP4; the voice service reads WAV. Converts to 16 kHz mono 16-bit. */
export async function toWav(recording: Blob): Promise<Blob> {
  const decoder = new OfflineAudioContext(1, 1, RATE); // decoding also resamples to this rate
  const audio = await decoder.decodeAudioData(await recording.arrayBuffer());
  const channels = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i));
  const view = new DataView(new ArrayBuffer(44 + audio.length * 2));
  const ascii = (at: number, text: string) => [...text].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + audio.length * 2, true);
  ascii(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, 'data');
  view.setUint32(40, audio.length * 2, true);
  for (let i = 0; i < audio.length; i++) {
    const v = channels.reduce((sum, c) => sum + c[i], 0) / channels.length;
    view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, v)) * 32767, true);
  }
  return new Blob([view.buffer], { type: 'audio/wav' });
}

export function savedMicId(): string {
  try {
    return window.localStorage.getItem(MIC_KEY) || '';
  } catch {
    return '';
  }
}

export function saveMicId(id: string): void {
  try {
    window.localStorage.setItem(MIC_KEY, id);
  } catch {
    // ignore storage errors
  }
}

/** Microphones with a readable name. Browsers hide the names until the doctor has allowed the microphone once. */
export async function listMics(): Promise<Array<{ id: string; name: string }>> {
  const devices = (await navigator.mediaDevices?.enumerateDevices?.()) ?? [];
  return devices
    .filter((d) => d.kind === 'audioinput' && d.label && d.deviceId !== 'communications')
    .map((d) => ({ id: d.deviceId, name: d.label }));
}

export async function openMic(): Promise<MediaStream> {
  const id = savedMicId();
  if (!id) return navigator.mediaDevices.getUserMedia({ audio: true });
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: id } } });
  } catch (err: any) {
    if (!['OverconstrainedError', 'NotFoundError'].includes(err?.name)) throw err;
    return navigator.mediaDevices.getUserMedia({ audio: true }); // the remembered microphone was unplugged
  }
}

/** Follows how loud the microphone has been so far. Call `stop` when recording ends. */
export function watchLevel(stream: MediaStream): { peak: () => number; stop: () => void } {
  const ctx = new AudioContext();
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 8192; // about 170 ms, so reading every 100 ms misses nothing
  ctx.createMediaStreamSource(stream).connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  let peak = 0;
  const timer = setInterval(() => {
    analyser.getFloatTimeDomainData(samples);
    for (const v of samples) peak = Math.max(peak, Math.abs(v));
  }, 100);
  return {
    peak: () => peak,
    stop: () => {
      clearInterval(timer);
      void ctx.close();
    },
  };
}
