/** Opens the camera and microphone. Falls back to sound only, then to watching only, when a device is missing or busy. */
export async function openCallMedia(): Promise<{ stream: MediaStream; notice: string | null }> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) {
    throw new Error(
      typeof window !== 'undefined' && !window.isSecureContext
        ? 'The browser allows camera and microphone only on a secure (https://) link. Please ask the hospital for an https link.'
        : 'This browser does not support video calls. Please open the link in Chrome, Edge or Safari.'
    );
  }
  const audio = { echoCancellation: true, noiseSuppression: true };
  try {
    const video = { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' };
    return { stream: await navigator.mediaDevices.getUserMedia({ audio, video }), notice: null };
  } catch (err: any) {
    if (err?.name === 'NotAllowedError' || err?.name === 'SecurityError') {
      throw new Error('Camera and microphone are blocked. Allow them in the browser address bar, then tap "Try again".');
    }
  }
  try {
    return {
      stream: await navigator.mediaDevices.getUserMedia({ audio }),
      notice: 'Camera not found, or another app is using it. The other person can hear you but not see you.',
    };
  } catch {
    // Continue below
  }
  try {
    return {
      stream: await navigator.mediaDevices.getUserMedia({ video: true }),
      notice: 'Microphone not found, or another app is using it. The other person can see you but not hear you.',
    };
  } catch {
    return {
      stream: new MediaStream(),
      notice: 'No camera or microphone found. You can see and hear the other person, but they cannot see or hear you.',
    };
  }
}
