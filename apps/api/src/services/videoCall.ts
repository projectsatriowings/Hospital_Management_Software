import { Prisma } from '@prisma/client';
import { z } from 'zod';

/**
 * Built-in video call. Video and sound go straight between the two browsers (WebRTC). The API only
 * passes on the connection details each browser needs to find the other, kept on the session row:
 * the doctor's browser writes `doctorSignal`, the patient's writes `patientSignal`.
 */

const PEER_ACTIVE_MS = 20_000;
const CLOSED_STATUSES = ['COMPLETED', 'CANCELLED', 'NO_SHOW'];

export type VideoCallRole = 'doctor' | 'patient';

interface Signal {
  peerId: string;
  seenAt: number;
  description?: { id: string; to: string; type: 'offer' | 'answer'; sdp: string };
}

export const VideoCallSyncSchema = z.object({
  /** One id per open call screen, so a reload or a second window is recognised */
  peerId: z.string().uuid(),
  /** Sent once when a call screen opens: takes the call over from an older window */
  claim: z.boolean().optional(),
  leave: z.boolean().optional(),
  description: z
    .object({
      id: z.string().uuid(),
      to: z.string().uuid(),
      type: z.enum(['offer', 'answer']),
      sdp: z.string().min(1).max(60_000),
    })
    .optional(),
});

/** Written whenever a session closes: connection details contain network addresses */
export const CLEARED_SIGNALS = { doctorSignal: Prisma.DbNull, patientSignal: Prisma.DbNull };

/** meet.jit.si no longer lets guests start a meeting, so only another server is ever embedded. */
export function externalVideoBaseUrl(): string | null {
  const url = process.env.TELEMEDICINE_VIDEO_BASE_URL?.trim().replace(/\/+$/, '');
  return url && !/^https?:\/\/meet\.jit\.si$/i.test(url) ? url : null;
}

export function videoFields(roomName: string) {
  const base = externalVideoBaseUrl();
  return { videoMode: base ? 'EXTERNAL' : 'BUILT_IN', videoUrl: base ? `${base}/${roomName}` : null };
}

export function iceServers() {
  const list = (value: string | undefined) =>
    (value || '')
      .split(',')
      .map((url) => url.trim())
      .filter(Boolean);
  const stun = list(process.env.TELEMEDICINE_STUN_URLS);
  const turn = list(process.env.TELEMEDICINE_TURN_URLS);
  return [
    { urls: stun.length ? stun : ['stun:stun.l.google.com:19302'] },
    ...(turn.length
      ? [
          {
            urls: turn,
            username: process.env.TELEMEDICINE_TURN_USERNAME || '',
            credential: process.env.TELEMEDICINE_TURN_CREDENTIAL || '',
          },
        ]
      : []),
  ];
}

const isActive = (signal: Signal | null) => Boolean(signal && Date.now() - signal.seenAt < PEER_ACTIVE_MS);

export async function syncVideoCall(
  db: any,
  session: { id: string; status: string; doctorSignal: unknown; patientSignal: unknown },
  role: VideoCallRole,
  body: z.infer<typeof VideoCallSyncSchema>
) {
  const { status } = session;
  if (CLOSED_STATUSES.includes(status)) return { status, closed: true };

  const ownField = role === 'doctor' ? 'doctorSignal' : 'patientSignal';
  const own = session[ownField] as Signal | null;
  const peer = session[role === 'doctor' ? 'patientSignal' : 'doctorSignal'] as Signal | null;
  const isOwnWindow = own?.peerId === body.peerId;

  // Never write to a session that closed in the meantime
  const save = (signal: Signal | typeof Prisma.DbNull) =>
    db.telemedicineSession.updateMany({
      where: { id: session.id, status: { notIn: CLOSED_STATUSES } },
      data: { [ownField]: signal },
    });

  if (body.leave) {
    if (isOwnWindow) await save(Prisma.DbNull);
    return { status, left: true };
  }
  if (!isOwnWindow && !body.claim && isActive(own)) return { status, replaced: true };

  await save({
    peerId: body.peerId,
    seenAt: Date.now(),
    description: body.description ?? (isOwnWindow ? own?.description : undefined),
  });

  return {
    status,
    peer: peer && isActive(peer) ? { peerId: peer.peerId, description: peer.description } : null,
    ...(body.claim ? { iceServers: iceServers() } : {}),
  };
}
