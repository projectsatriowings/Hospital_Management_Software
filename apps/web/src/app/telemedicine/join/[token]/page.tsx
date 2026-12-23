'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { useParams } from 'next/navigation';
import { Button, Badge, Skeleton } from '@enterprise-hms/ui';
import { Video, CheckCircle2, AlertTriangle, Clock, Stethoscope } from 'lucide-react';
import { telemedicineApi } from '@/lib/api';
import { formatDateTimeIN } from '@/lib/dateFormat';
import VideoCall from '@/components/VideoCall';

function formatDateTime(value?: string) {
  return formatDateTimeIN(value, '-');
}

export default function PatientJoinPage() {
  const params = useParams();
  const token = params?.token as string;

  const [info, setInfo] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [consentChecked, setConsentChecked] = useState(false);
  const [consenting, setConsenting] = useState(false);
  const [joined, setJoined] = useState(false);
  const [mediaStatus, setMediaStatus] = useState<'idle' | 'ok' | 'error'>('idle');
  const [mediaMessage, setMediaMessage] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const handleMediaTest = async () => {
    setMediaMessage(null);
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setMediaStatus('error');
      setMediaMessage('Camera/microphone test is unavailable in this browser.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
      stream.getTracks().forEach((t) => t.stop());
      setMediaStatus('ok');
      setMediaMessage('Camera and microphone are working and permitted.');
    } catch (err: any) {
      setMediaStatus('error');
      setMediaMessage(err?.message || 'Please allow camera and microphone access in your browser settings.');
    }
  };

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);

  const loadInfo = useCallback(async (background = false) => {
    try {
      if (!background) {
        setLoading(true);
        setError(null);
      }
      const res = await telemedicineApi.getJoinInfo(token);
      const doctorName = String(res.data?.doctorName || '').replace(/^Dr\.?\s+/i, '');
      setInfo({ ...res.data, doctorName });
    } catch (err: any) {
      if (!background) setError(err.message || 'This consultation link is not valid');
    } finally {
      if (!background) setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    if (token) loadInfo();
  }, [token, loadInfo]);

  // While waiting, pick up a reschedule, a cancellation or the doctor starting early
  useEffect(() => {
    if (!token || joined) return;
    const timer = setInterval(() => document.visibilityState === 'visible' && loadInfo(true), 15000);
    return () => clearInterval(timer);
  }, [token, joined, loadInfo]);

  const handleConsent = async () => {
    try {
      setConsenting(true);
      setActionError(null);
      await telemedicineApi.giveConsent(token);
      await loadInfo(true);
    } catch (err: any) {
      setActionError(err.message || 'Could not record consent. Please try again.');
    } finally {
      setConsenting(false);
    }
  };

  const handleJoin = async () => {
    try {
      setActionError(null);
      await telemedicineApi.markJoined(token);
      setJoined(true);
    } catch (err: any) {
      if (err?.status === 400) {
        setActionError(err.message || 'Cannot join video call yet.');
        void loadInfo(true);
        return;
      }
      // Joining the video matters more than a transient tracking failure
      setJoined(true);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4">
        <div className="w-full max-w-md space-y-4">
          <Skeleton className="h-8 w-3/4" />
          <Skeleton className="h-40 w-full" />
        </div>
      </div>
    );
  }

  if (error || !info) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4">
        <div className="w-full max-w-md p-6 bg-surface border border-border rounded-2xl text-center space-y-3">
          <AlertTriangle className="w-10 h-10 mx-auto text-warning" />
          <h1 className="text-xl font-bold text-text">Link not valid</h1>
          <p className="text-sm text-text-muted">
            {error || 'Please check the link sent by the hospital, or call the hospital for help.'}
          </p>
        </div>
      </div>
    );
  }

  const isClosed = info.status === 'COMPLETED' || info.status === 'CANCELLED' || info.status === 'NO_SHOW';
  const slotOpenMs = info.startTime ? new Date(info.startTime).getTime() - 15 * 60 * 1000 : 0;
  const isNearSlotTime = !info.startTime || info.status === 'IN_PROGRESS' || nowMs >= slotOpenMs;

  return (
    <div className="min-h-screen p-4 sm:p-8">
      <div className="max-w-3xl mx-auto space-y-6">
        {/* Header */}
        <div className="text-center space-y-2">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-surface-subtle border border-border text-xs text-text-muted">
            <Video className="w-3.5 h-3.5" />
            Video Consultation
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold text-text">
            {info.patientFirstName ? `Hello ${info.patientFirstName},` : 'Hello,'}
          </h1>
          <p className="text-text-muted">
            Your video consultation with{' '}
            <span className="font-semibold text-text">Dr. {info.doctorName}</span>
            {info.specialization ? ` (${info.specialization})` : ''}
          </p>
          <p className="inline-flex items-center gap-1 text-sm text-text-muted">
            <Clock className="w-4 h-4" />
            {formatDateTime(info.startTime)}
          </p>
        </div>

        {actionError && (
          <div role="alert" className="p-3 rounded-xl bg-critical-bg text-critical-text border border-critical-border text-sm">
            {actionError}
          </div>
        )}

        {isClosed ? (
          <div className="p-6 bg-surface border border-border rounded-2xl text-center space-y-3">
            <CheckCircle2 className="w-10 h-10 mx-auto text-stable" />
            <h2 className="text-lg font-bold text-text">
              {info.status === 'COMPLETED'
                ? 'Consultation completed'
                : 'This consultation is closed'}
            </h2>
            <p className="text-sm text-text-muted">
              {info.status === 'COMPLETED'
                ? 'Thank you. Your prescription will be shared by the hospital.'
                : 'Please contact the hospital to reschedule.'}
            </p>
          </div>
        ) : joined ? (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <Badge variant="stable">You are in the consultation room</Badge>
              <span className="text-xs text-text-muted flex items-center gap-1">
                <Stethoscope className="w-3.5 h-3.5" />
                Dr. {info.doctorName}
              </span>
            </div>
            {info.videoMode === 'EXTERNAL' ? (
              <iframe
                src={info.videoUrl}
                className="w-full h-[70vh] rounded-2xl border border-border"
                allow="camera; microphone; fullscreen; display-capture"
                title="Video consultation"
              />
            ) : (
              <VideoCall
                role="patient"
                otherName={`Dr. ${info.doctorName}`}
                sync={(body, options) => telemedicineApi.syncPatientCall(token, body, options)}
                onClosed={() => {
                  setJoined(false);
                  void loadInfo(true);
                }}
                onLeave={() => setJoined(false)}
              />
            )}
            <p className="text-xs text-text-muted text-center">
              If the doctor has not joined yet, please wait on this screen. Keep your
              camera and microphone allowed.
            </p>
          </div>
        ) : !info.consentGiven ? (
          <div className="p-6 bg-surface border border-border rounded-2xl space-y-5">
            <h2 className="text-lg font-bold text-text">Before we start</h2>
            <ul className="space-y-2 text-sm text-text-muted list-disc pl-5">
              <li>This is a video consultation. The doctor will see and hear you.</li>
              <li>Please sit in a quiet, well-lit place.</li>
              <li>Keep your previous reports and medicine strips ready, if any.</li>
              <li>In an emergency, please visit the hospital directly.</li>
            </ul>
            <label className="flex items-start gap-3 p-3 rounded-xl bg-surface-subtle border border-border cursor-pointer">
              <input
                type="checkbox"
                className="mt-1 w-5 h-5"
                checked={consentChecked}
                onChange={(e) => setConsentChecked(e.target.checked)}
              />
              <span className="text-sm text-text">
                I agree to consult the doctor through video call and understand the
                points above.
              </span>
            </label>
            <Button
              variant="primary"
              className="w-full py-3 text-base"
              disabled={!consentChecked || consenting}
              onClick={handleConsent}
            >
              {consenting ? 'Please wait…' : 'I Agree — Continue'}
            </Button>
          </div>
        ) : (
          <div className="p-6 bg-surface border border-border rounded-2xl text-center space-y-5">
            <CheckCircle2 className="w-10 h-10 mx-auto text-stable" />
            <div>
              <h2 className="text-lg font-bold text-text">
                {isNearSlotTime ? 'You are ready' : 'Consent recorded — waiting for slot window'}
              </h2>
              <p className="text-sm text-text-muted mt-1">
                {isNearSlotTime
                  ? `Tap the button below to join the video call with Dr. ${info.doctorName}. Your browser will ask permission for camera and microphone — please tap "Allow".`
                  : `The video room opens 15 minutes before your scheduled slot (${formatDateTime(info.startTime)}).`}
              </p>
            </div>
            <div className="space-y-3">
              <Button
                type="button"
                variant="outline"
                className="w-full"
                onClick={handleMediaTest}
              >
                Test Camera &amp; Microphone
              </Button>
              {mediaMessage && (
                <p className={`text-xs ${mediaStatus === 'ok' ? 'text-stable-text' : 'text-critical-text'}`}>
                  {mediaMessage}
                </p>
              )}
              <Button
                variant="primary"
                className="w-full py-3 text-base"
                disabled={!isNearSlotTime}
                onClick={handleJoin}
              >
                <Video className="w-5 h-5 mr-2" />
                {isNearSlotTime ? 'Join Video Call' : 'Join Opens 15 Min Before Slot'}
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
