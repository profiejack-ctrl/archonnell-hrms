import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import {
    AlertTriangle, Camera, Check, Loader2, RefreshCw, ScanFace, Upload, Video, VideoOff, X,
} from 'lucide-react';
import Icon from '../../components/Icon';
import Modal from '../../components/Modal';
import useWebcam from '../../hooks/useWebcam';
import {
    canvasToCompactDataUrl,
    getFaceDescriptor,
    loadImageFileToCanvas,
    loadModels,
} from '../../services/faceMatchService';
import '../../styles/biometrics.css';

// Rough landmark positions (% of oval) — eyes, nose, mouth, cheeks, jaw (ported from WFM).
const LANDMARKS: Array<[number, number]> = [
    [32, 38], [68, 38], [50, 52], [36, 68], [64, 68], [50, 74], [22, 52], [78, 52], [50, 90],
];

const ERROR_MESSAGES: Record<string, { title: string; message: string; retry: boolean }> = {
    permission: {
        title: 'Camera Permission Required',
        message: 'Please allow camera access in your browser to gather the employee face biometric.',
        retry: true,
    },
    noCamera: {
        title: 'No Camera Detected',
        message: 'No webcam was found on this device. Connect a webcam or upload a clear front-facing photo.',
        retry: false,
    },
    readable: {
        title: 'Camera Unavailable',
        message: 'Your camera is currently in use by another application. Close it and try again.',
        retry: true,
    },
    unavailable: {
        title: 'Camera Access Unavailable',
        message: 'Camera access is not supported in this browser context (use HTTPS or localhost).',
        retry: true,
    },
    unknown: {
        title: 'Camera Error',
        message: 'Something went wrong while accessing your camera. Please try again.',
        retry: true,
    },
};

function FaceScanOverlay({ state = 'idle' }: { state?: 'idle' | 'scanning' | 'success' }) {
    return (
        <div className="bio-overlay-center">
            <div className={`bio-oval${state !== 'idle' ? ` ${state}` : ''}`}>
                {state === 'scanning' && (
                    <>
                        <div className="bio-sweep" />
                        {LANDMARKS.map(([x, y], i) => (
                            <span
                                key={i}
                                className="bio-dot"
                                style={{ left: `${x}%`, top: `${y}%`, animationDelay: `${i * 130}ms` }}
                            />
                        ))}
                    </>
                )}
            </div>
        </div>
    );
}

export interface BiometricCaptureModalProps {
    open: boolean;
    employeeName: string;
    employeeNo: string;
    saving?: boolean;
    onCapture: (imageDataUrl: string, descriptor: number[]) => void | Promise<void>;
    onClose: () => void;
}

/**
 * Biometric face enrollment modal for HRMS New Hire Onboarding.
 *
 * Reuses WFM's local face-api.js pipeline (128-value face descriptor) so faces
 * captured during onboarding work directly with the WFM attendance kiosk.
 */
export default function BiometricCaptureModal({
    open,
    employeeName,
    employeeNo,
    saving = false,
    onCapture,
    onClose,
}: BiometricCaptureModalProps) {
    const { videoRef, status, error, start, stop } = useWebcam();
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const fileInputRef = useRef<HTMLInputElement | null>(null);
    const [mode, setMode] = useState<'camera' | 'upload'>('camera');
    const [capturedImage, setCapturedImage] = useState<string | null>(null);
    const [descriptor, setDescriptor] = useState<number[] | null>(null);
    const [detecting, setDetecting] = useState(false);
    const [noFaceDetected, setNoFaceDetected] = useState(false);
    const [modelError, setModelError] = useState<string | null>(null);
    const [uploadError, setUploadError] = useState<string | null>(null);

    useEffect(() => {
        if (!open) return undefined;
        let cancelled = false;
        setModelError(null);
        void loadModels().catch(() => {
            if (!cancelled) {
                setModelError('Could not load facial recognition models. Please check your connection and try again.');
            }
        });
        const run = async () => {
            setCapturedImage(null);
            setDescriptor(null);
            setNoFaceDetected(false);
            setUploadError(null);
            if (cancelled || mode !== 'camera') return;
            await start();
        };
        void run();
        return () => {
            cancelled = true;
            stop();
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, mode]);

    const switchMode = (next: 'camera' | 'upload') => {
        if (next === mode) return;
        stop();
        setCapturedImage(null);
        setDescriptor(null);
        setNoFaceDetected(false);
        setUploadError(null);
        setMode(next);
    };

    const runDetection = useCallback(async (source: HTMLCanvasElement, dataUrl: string) => {
        setCapturedImage(dataUrl);
        setDetecting(true);
        setNoFaceDetected(false);
        setModelError(null);
        try {
            const result = await getFaceDescriptor(source);
            setDescriptor(result);
            setNoFaceDetected(!result);
        } catch {
            setNoFaceDetected(true);
        } finally {
            setDetecting(false);
        }
    }, []);

    const handleCapture = useCallback(async () => {
        const video = videoRef.current;
        const canvas = canvasRef.current;
        if (!video || !canvas || video.readyState < 2) return;

        const size = Math.min(video.videoWidth, video.videoHeight);
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        const sx = (video.videoWidth - size) / 2;
        const sy = (video.videoHeight - size) / 2;
        ctx.drawImage(video, sx, sy, size, size, 0, 0, size, size);

        const compactUrl = canvasToCompactDataUrl(canvas);
        stop();
        await runDetection(canvas, compactUrl);
    }, [videoRef, stop, runDetection]);

    const handleFileSelected = async (e: ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        setUploadError(null);
        try {
            const canvas = await loadImageFileToCanvas(file);
            await runDetection(canvas, canvasToCompactDataUrl(canvas));
        } catch {
            setUploadError('Could not read that file. Please choose a valid image (JPG, PNG, or WebP).');
        }
    };

    const handleRetake = () => {
        setCapturedImage(null);
        setDescriptor(null);
        setNoFaceDetected(false);
        if (mode === 'camera') void start();
    };

    const handleConfirm = () => {
        if (!capturedImage || !descriptor || saving) return;
        void onCapture(capturedImage, descriptor);
    };

    const handleClose = () => {
        if (saving) return;
        stop();
        onClose();
    };

    const errorInfo = ERROR_MESSAGES[error?.type || 'unknown'] || ERROR_MESSAGES.unknown;
    const isActive = status === 'active';
    const showModeTabs = !capturedImage && !(mode === 'camera' && status === 'error');

    const footer = capturedImage ? (
        <>
            <button type="button" className="btn btn-outline" disabled={saving} onClick={handleRetake}>
                <Icon as={RefreshCw} /> {mode === 'camera' ? 'Retake' : 'Choose Another'}
            </button>
            <button
                type="button"
                className="btn btn-primary"
                id="bioConfirmBtn"
                disabled={detecting || !descriptor || saving}
                onClick={handleConfirm}
            >
                <Icon as={saving ? Loader2 : Check} className={saving ? 'bio-spinner' : undefined} />
                {saving ? 'Saving Biometrics...' : 'Save Biometrics'}
            </button>
        </>
    ) : mode === 'upload' ? (
        <button type="button" className="btn btn-outline" onClick={handleClose}>
            <Icon as={X} /> Cancel
        </button>
    ) : mode === 'camera' && status !== 'error' ? (
        <>
            <button type="button" className="btn btn-outline" onClick={handleClose}>
                <Icon as={X} /> Cancel
            </button>
            <button
                type="button"
                className="btn btn-primary"
                id="bioCaptureBtn"
                disabled={!isActive}
                onClick={() => void handleCapture()}
            >
                <Icon as={Camera} /> Capture
            </button>
        </>
    ) : null;

    return (
        <Modal
            open={open}
            onClose={handleClose}
            size="md"
            zIndex={10000}
            title={<><Icon as={ScanFace} /> Biometric Face Enrollment</>}
            footer={footer}
        >
            <div className="bio-person">
                <div className="bio-person-icon">
                    <Icon as={ScanFace} />
                </div>
                <div style={{ minWidth: 0 }}>
                    <div className="bio-person-name">{employeeName || 'New Hire'}</div>
                    <div className="bio-person-id">{employeeNo || 'Pending Employee ID'}</div>
                </div>
            </div>

            {showModeTabs && (
                <div className="bio-tabs">
                    <button
                        type="button"
                        className={`bio-tab${mode === 'camera' ? ' active' : ''}`}
                        onClick={() => switchMode('camera')}
                    >
                        <Icon as={Video} /> Use Camera
                    </button>
                    <button
                        type="button"
                        className={`bio-tab${mode === 'upload' ? ' active' : ''}`}
                        onClick={() => switchMode('upload')}
                    >
                        <Icon as={Upload} /> Upload Photo
                    </button>
                </div>
            )}

            {modelError && (
                <p className="bio-hint error" style={{ marginTop: 0, marginBottom: '0.75rem' }}>
                    <Icon as={AlertTriangle} /> {modelError}
                </p>
            )}

            {mode === 'camera' && status === 'error' ? (
                <div className="bio-error-state">
                    <div className={`bio-error-icon${error?.type === 'noCamera' ? ' neutral' : ''}`}>
                        <Icon as={error?.type === 'noCamera' ? VideoOff : AlertTriangle} />
                    </div>
                    <div>
                        <h4 style={{ margin: 0, fontSize: '0.95rem' }}>{errorInfo.title}</h4>
                        <p className="bio-hint" style={{ marginTop: '0.35rem' }}>{errorInfo.message}</p>
                    </div>
                    <div style={{ display: 'flex', gap: '0.6rem', marginTop: '0.5rem' }}>
                        <button type="button" className="btn btn-outline" onClick={() => switchMode('upload')}>
                            <Icon as={Upload} /> Upload Instead
                        </button>
                        {errorInfo.retry && (
                            <button type="button" className="btn btn-primary" onClick={() => void start()}>
                                <Icon as={RefreshCw} /> Retry
                            </button>
                        )}
                    </div>
                </div>
            ) : capturedImage ? (
                <>
                    <div className="bio-viewport">
                        <img src={capturedImage} alt="Captured employee face preview" />
                        {detecting && (
                            <>
                                <FaceScanOverlay state="scanning" />
                                <div className="bio-scanning-label">Analyzing facial landmarks...</div>
                            </>
                        )}
                        {!detecting && descriptor && <FaceScanOverlay state="success" />}
                    </div>
                    {noFaceDetected ? (
                        <p className="bio-hint error">
                            <Icon as={AlertTriangle} /> No face detected in this photo. Please try again with better lighting.
                        </p>
                    ) : detecting ? (
                        <p className="bio-hint">Extracting 128-point facial descriptor locally in your browser...</p>
                    ) : (
                        <p className="bio-hint success">
                            <Icon as={Check} /> Face descriptor ready. Saving links this profile to the WFM attendance kiosk.
                        </p>
                    )}
                </>
            ) : mode === 'upload' ? (
                <>
                    <label className="bio-upload-zone">
                        <div className="bio-upload-icon">
                            <Icon as={Upload} />
                        </div>
                        <div>
                            <div style={{ fontWeight: 600, color: 'var(--text-primary, #111827)', fontSize: '0.9rem' }}>
                                Click to choose a photo
                            </div>
                            <div style={{ fontSize: '0.78rem', marginTop: '0.25rem' }}>
                                A clear, front-facing photo works best (JPG, PNG, WebP)
                            </div>
                        </div>
                        <input
                            ref={fileInputRef}
                            type="file"
                            accept="image/*"
                            style={{ display: 'none' }}
                            onChange={e => void handleFileSelected(e)}
                        />
                    </label>
                    {uploadError && (
                        <p className="bio-hint error">
                            <Icon as={AlertTriangle} /> {uploadError}
                        </p>
                    )}
                </>
            ) : (
                <>
                    <div className="bio-viewport">
                        <video ref={videoRef} autoPlay muted playsInline />
                        {!isActive && (
                            <div className="bio-overlay-center">
                                <Icon as={Loader2} className="bio-spinner" />
                                <span>{status === 'requesting' ? 'Requesting camera access...' : 'Starting camera...'}</span>
                            </div>
                        )}
                        {isActive && (
                            <>
                                <FaceScanOverlay state="idle" />
                                <div className="bio-corner tl" />
                                <div className="bio-corner tr" />
                                <div className="bio-corner bl" />
                                <div className="bio-corner br" />
                            </>
                        )}
                    </div>
                    <p className="bio-hint">
                        Position the new hire&apos;s face inside the oval, then click Capture. Facial feature extraction runs locally in this browser.
                    </p>
                </>
            )}

            <canvas ref={canvasRef} style={{ display: 'none' }} />
        </Modal>
    );
}
