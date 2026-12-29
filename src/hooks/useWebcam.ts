import { useCallback, useEffect, useRef, useState } from 'react';

export type WebcamStatus = 'idle' | 'requesting' | 'active' | 'error';

export type WebcamErrorType = 'permission' | 'noCamera' | 'readable' | 'unavailable' | 'unknown';

export interface WebcamError {
    type: WebcamErrorType;
    name: string;
    message: string;
}

/** Manages browser webcam access for biometric face capture (ported from WFM). */
export default function useWebcam() {
    const videoRef = useRef<HTMLVideoElement | null>(null);
    const streamRef = useRef<MediaStream | null>(null);
    const requestIdRef = useRef(0);
    const [status, setStatus] = useState<WebcamStatus>('idle');
    const [error, setError] = useState<WebcamError | null>(null);

    const start = useCallback(async (): Promise<boolean> => {
        if (!navigator.mediaDevices?.getUserMedia) {
            setStatus('error');
            setError({
                type: 'unavailable',
                name: 'Unavailable',
                message: 'Camera access is not supported in this context.',
            });
            return false;
        }

        const requestId = ++requestIdRef.current;
        setStatus('requesting');
        setError(null);

        try {
            const stream = await navigator.mediaDevices.getUserMedia({
                video: {
                    facingMode: 'user',
                    width: { ideal: 640, max: 800 },
                    height: { ideal: 480, max: 600 },
                },
                audio: false,
            });
            if (requestId !== requestIdRef.current) {
                stream.getTracks().forEach(track => track.stop());
                return false;
            }
            streamRef.current = stream;
            setStatus('active');
            return true;
        } catch (err) {
            if (requestId !== requestIdRef.current) return false;
            const e = err as { name?: string; message?: string };
            let type: WebcamErrorType = 'unknown';
            if (e?.name === 'NotAllowedError' || e?.name === 'PermissionDeniedError') type = 'permission';
            else if (
                e?.name === 'NotFoundError'
                || e?.name === 'DevicesNotFoundError'
                || e?.name === 'OverconstrainedError'
            ) type = 'noCamera';
            else if (
                e?.name === 'NotReadableError'
                || e?.name === 'TrackStartError'
                || e?.name === 'AbortError'
            ) type = 'readable';

            setStatus('error');
            setError({ type, name: e?.name || 'CameraError', message: e?.message || '' });
            return false;
        }
    }, []);

    const stop = useCallback(() => {
        requestIdRef.current += 1;
        if (streamRef.current) {
            streamRef.current.getTracks().forEach(track => track.stop());
            streamRef.current = null;
        }
        if (videoRef.current) {
            videoRef.current.srcObject = null;
        }
        setStatus('idle');
        setError(null);
    }, []);

    useEffect(() => {
        if (status === 'active' && videoRef.current && streamRef.current) {
            videoRef.current.srcObject = streamRef.current;
            const playPromise = videoRef.current.play();
            if (playPromise && typeof playPromise.catch === 'function') {
                playPromise.catch(() => {});
            }
        }
    }, [status]);

    useEffect(() => () => stop(), [stop]);

    return { videoRef, status, error, start, stop, isActive: status === 'active' };
}
