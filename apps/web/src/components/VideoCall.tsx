'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Button } from '@enterprise-hms/ui';
import { Mic, MicOff, Video, VideoOff, Maximize, PhoneOff } from 'lucide-react';
import { openCallMedia } from '@/lib/videoCallMedia';

export interface VideoCallDescription {
  id: string;
  to: string;
  type: 'offer' | 'answer';
  sdp: string;
}

export interface VideoCallSyncBody {
  peerId: string;
  claim?: boolean;
  leave?: boolean;
  description?: VideoCallDescription;
}

interface VideoCallProps {
  /** The doctor's screen makes the connection; the patient's screen answers. */
  role: 'doctor' | 'patient';
  otherName: string;
  sync: (body: VideoCallSyncBody, options?: { keepalive?: boolean }) => Promise<any>;
  /** The consult was ended or cancelled */
  onClosed: () => void;
  onLeave?: () => void;
}

type CallState = 'starting' | 'waiting' | 'connecting' | 'connected' | 'replaced' | 'error';

const POLL_MS = 1500;
const POLL_CONNECTED_MS = 5000;
const ANSWER_TIMEOUT_MS = 20_000;
const DISCONNECT_GRACE_MS = 6000;

/** Connection details are sent once, complete, so wait briefly for the browser to find its addresses. */
function gatheringDone(pc: RTCPeerConnection) {
  return new Promise<void>((resolve) => {
    if (pc.iceGatheringState === 'complete') return resolve();
    const timer = setTimeout(resolve, 3000);
    pc.addEventListener('icegatheringstatechange', () => {
      if (pc.iceGatheringState === 'complete') {
        clearTimeout(timer);
        resolve();
      }
    });
  });
}

export default function VideoCall({ role, otherName, sync, onClosed, onLeave }: VideoCallProps) {
  const [state, setState] = useState<CallState>('starting');
  const [message, setMessage] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [struggling, setStruggling] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [micOn, setMicOn] = useState(true);
  const [cameraOn, setCameraOn] = useState(true);
  const [hasMic, setHasMic] = useState(true);
  const [hasCamera, setHasCamera] = useState(true);

  const boxRef = useRef<HTMLDivElement>(null);
  const localRef = useRef<HTMLVideoElement>(null);
  const remoteRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const callbacks = useRef({ sync, onClosed });
  useEffect(() => {
    callbacks.current = { sync, onClosed };
  });

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pc: RTCPeerConnection | null = null;
    let peerId = '';
    let iceServers: RTCIceServer[] = [];
    let claimed = false;
    let outgoing: VideoCallDescription | undefined;
    // The connection in progress: who it is with, its offer, when it began and when it dropped
    let otherPeer = '';
    let offerId = '';
    let offeredAt = 0;
    let droppedAt = 0;
    let failures = 0;

    const closeConnection = () => {
      pc?.close();
      pc = null;
      if (remoteRef.current) remoteRef.current.srcObject = null;
    };

    const openConnection = () => {
      closeConnection();
      droppedAt = 0;
      const next = new RTCPeerConnection({ iceServers });
      pc = next;
      const remote = new MediaStream();
      next.ontrack = (event) => {
        remote.addTrack(event.track);
        if (remoteRef.current) remoteRef.current.srcObject = remote;
      };
      next.onconnectionstatechange = () => {
        if (stopped || pc !== next) return;
        if (next.connectionState === 'connected') {
          droppedAt = 0;
          failures = 0;
          setStruggling(false);
          setState('connected');
        } else if (['disconnected', 'failed'].includes(next.connectionState)) {
          if (next.connectionState === 'failed' && ++failures >= 2) setStruggling(true);
          droppedAt = droppedAt || Date.now();
          setState('connecting');
        }
      };
      return next;
    };

    const describe = async (next: RTCPeerConnection, description: RTCSessionDescriptionInit) => {
      await next.setLocalDescription(description);
      await gatheringDone(next);
      return next.localDescription!.sdp;
    };

    const makeOffer = async (to: string) => {
      const next = openConnection();
      setState('connecting');
      for (const kind of ['audio', 'video'] as const) {
        const track = streamRef.current?.getTracks().find((t) => t.kind === kind);
        next.addTransceiver(track || kind, { direction: track ? 'sendrecv' : 'recvonly' });
      }
      const sdp = await describe(next, await next.createOffer());
      if (stopped || pc !== next) return;
      otherPeer = to;
      offerId = crypto.randomUUID();
      offeredAt = Date.now();
      outgoing = { id: offerId, to, type: 'offer', sdp };
    };

    const makeAnswer = async (offer: VideoCallDescription, from: string) => {
      offerId = offer.id;
      const next = openConnection();
      setState('connecting');
      await next.setRemoteDescription({ type: 'offer', sdp: offer.sdp });
      streamRef.current?.getTracks().forEach((track) => next.addTrack(track, streamRef.current!));
      const sdp = await describe(next, await next.createAnswer());
      if (stopped || pc !== next) return;
      outgoing = { id: offer.id, to: from, type: 'answer', sdp };
    };

    const followPeer = async (peer: { peerId: string; description?: VideoCallDescription } | null) => {
      const connected = pc?.connectionState === 'connected';
      if (!peer) {
        if (!connected) {
          if (pc) closeConnection();
          otherPeer = '';
          setState('waiting');
        }
        return;
      }
      const incoming = peer.description?.to === peerId ? peer.description : undefined;
      if (role === 'patient') {
        if (incoming?.type === 'offer' && incoming.id !== offerId) await makeAnswer(incoming, peer.peerId);
        return;
      }
      if (incoming?.type === 'answer' && incoming.id === offerId && pc?.signalingState === 'have-local-offer') {
        await pc.setRemoteDescription({ type: 'answer', sdp: incoming.sdp });
        return;
      }
      const unanswered = pc?.signalingState === 'have-local-offer' && Date.now() - offeredAt > ANSWER_TIMEOUT_MS;
      const dropped = droppedAt > 0 && Date.now() - droppedAt > DISCONNECT_GRACE_MS;
      if (!pc || peer.peerId !== otherPeer || unanswered || dropped || pc.connectionState === 'failed') {
        await makeOffer(peer.peerId);
      }
    };

    const poll = async () => {
      const sending = outgoing;
      try {
        const res = await callbacks.current.sync({
          peerId,
          ...(claimed ? {} : { claim: true }),
          ...(sending ? { description: sending } : {}),
        });
        if (stopped) return;
        claimed = true;
        if (outgoing === sending) outgoing = undefined;
        const data = res?.data || {};
        setMessage(null);
        if (data.closed) {
          stop();
          callbacks.current.onClosed();
          return;
        }
        if (data.replaced) {
          stop();
          setState('replaced');
          return;
        }
        if (data.iceServers) iceServers = data.iceServers;
        await followPeer(data.peer || null);
      } catch (err: any) {
        if (stopped) return;
        // A dropped request must not end a running call; keep checking in
        if (pc?.connectionState !== 'connected') setMessage(err?.message || 'Connection problem. Trying again…');
      }
      if (stopped) return;
      const wait = outgoing ? 0 : pc?.connectionState === 'connected' ? POLL_CONNECTED_MS : POLL_MS;
      timer = setTimeout(poll, wait);
    };

    const leave = () => {
      if (claimed) void callbacks.current.sync({ peerId, leave: true }, { keepalive: true }).catch(() => {});
    };

    function stop() {
      stopped = true;
      clearTimeout(timer);
      closeConnection();
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
      window.removeEventListener('pagehide', leave);
    }

    (async () => {
      setState('starting');
      setMessage(null);
      setStruggling(false);
      try {
        const media = await openCallMedia();
        if (stopped) {
          media.stream.getTracks().forEach((track) => track.stop());
          return;
        }
        streamRef.current = media.stream;
        setNotice(media.notice);
        setHasMic(media.stream.getAudioTracks().length > 0);
        setHasCamera(media.stream.getVideoTracks().length > 0);
        setMicOn(true);
        setCameraOn(true);
        if (localRef.current) localRef.current.srcObject = media.stream;
        peerId = crypto.randomUUID();
        window.addEventListener('pagehide', leave);
        setState('waiting');
        await poll();
      } catch (err: any) {
        if (stopped) return;
        setMessage(err?.message || 'Could not start the video call.');
        setState('error');
      }
    })();

    return () => {
      if (!stopped) leave();
      stop();
    };
  }, [role, attempt]);

  const toggle = (kind: 'audio' | 'video') => {
    const track = streamRef.current?.getTracks().find((t) => t.kind === kind);
    if (!track) return;
    track.enabled = !track.enabled;
    (kind === 'audio' ? setMicOn : setCameraOn)(track.enabled);
  };

  const stopped = state === 'replaced' || state === 'error';
  const statusText = {
    starting: 'Opening your camera and microphone…',
    waiting: `Waiting for ${otherName} to join…`,
    connecting: `Connecting to ${otherName}…`,
    connected: null,
    replaced: 'This call is open in another window.',
    error: message,
  }[state];

  return (
    <div className="space-y-2">
      <div
        ref={boxRef}
        data-call-state={state}
        className="relative w-full h-[60vh] min-h-[320px] max-h-[640px] rounded-xl border border-border bg-text overflow-hidden"
      >
        <video ref={remoteRef} autoPlay playsInline className="w-full h-full object-contain" aria-label={`Video of ${otherName}`} />
        {statusText && (
          <div role="status" className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center text-brand-foreground bg-text/60">
            <p className="text-sm font-medium max-w-md">{statusText}</p>
            {struggling && !stopped && (
              <p className="text-xs max-w-md opacity-90">
                This network may be blocking the video. Try another Wi-Fi or mobile data on either side.
              </p>
            )}
            {stopped && (
              <Button variant="primary" size="sm" onClick={() => setAttempt((n) => n + 1)}>
                {state === 'replaced' ? 'Use it here' : 'Try again'}
              </Button>
            )}
          </div>
        )}
        <video
          ref={localRef}
          autoPlay
          playsInline
          muted
          aria-label="Your video"
          className={`absolute top-3 right-3 w-24 sm:w-36 rounded-lg border border-surface/40 bg-text -scale-x-100 ${
            stopped || !hasCamera || !cameraOn ? 'hidden' : ''
          }`}
        />
        <div className="absolute bottom-3 inset-x-0 flex justify-center gap-2">
          {!stopped && (
            <>
              <Button variant="outline" size="sm" disabled={!hasMic} aria-pressed={!micOn} onClick={() => toggle('audio')}>
                {micOn && hasMic ? <Mic className="w-4 h-4" /> : <MicOff className="w-4 h-4" />}
                <span className="sr-only sm:not-sr-only sm:ml-1">{micOn ? 'Mute' : 'Unmute'}</span>
              </Button>
              <Button variant="outline" size="sm" disabled={!hasCamera} aria-pressed={!cameraOn} onClick={() => toggle('video')}>
                {cameraOn && hasCamera ? <Video className="w-4 h-4" /> : <VideoOff className="w-4 h-4" />}
                <span className="sr-only sm:not-sr-only sm:ml-1">{cameraOn ? 'Camera off' : 'Camera on'}</span>
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  if (document.fullscreenElement) void document.exitFullscreen();
                  else void boxRef.current?.requestFullscreen?.();
                }}
              >
                <Maximize className="w-4 h-4" />
                <span className="sr-only">Full screen</span>
              </Button>
            </>
          )}
          {onLeave && (
            <Button variant="destructive" size="sm" onClick={onLeave}>
              <PhoneOff className="w-4 h-4 mr-1" />
              Leave
            </Button>
          )}
        </div>
      </div>
      {notice && !stopped && <p className="text-xs text-warning-text">{notice}</p>}
      {message && state !== 'error' && <p role="alert" className="text-xs text-critical-text">{message}</p>}
    </div>
  );
}
