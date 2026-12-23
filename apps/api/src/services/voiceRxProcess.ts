import { spawn } from 'child_process';
import fs from 'fs';
import { getVoiceAIProvider } from './voicePrescriptionService';

/**
 * Starts the VoiceRx speech service together with the HMS when both run on the same PC.
 * Set VOICERX_EXE to the full path of VoiceRx.exe. VoiceRx stays in the background with no
 * window, and starting it again while it is already running does nothing.
 */
export function startLocalVoiceRx(): void {
  const exe = process.env.VOICERX_EXE;
  if (!exe || getVoiceAIProvider() !== 'voicerx') return;
  if (!fs.existsSync(exe)) {
    console.warn(`[VoiceRx] VOICERX_EXE does not exist: ${exe}. Voice prescriptions will not work.`);
    return;
  }
  const child = spawn(exe, ['--background'], { stdio: 'ignore', windowsHide: true, detached: true });
  child.on('error', (err) => console.warn(`[VoiceRx] could not be started: ${err.message}`));
  child.unref();
}
