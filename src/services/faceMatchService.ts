import * as faceapi from 'face-api.js';

// Self-hosted face-api.js weights copied from WFM (public/models -> /models).
const MODEL_URL = '/models';
const SCORE_THRESHOLD = 0.35;
const DETECTOR_INPUT_SIZES = [160, 320];
const MAX_DETECTION_DIMENSION = 800;
const LIVE_FRAME_MAX_DIMENSION = 320;
const CAPTURE_EXPORT_SIZE = 400;

let modelsPromise: Promise<void> | null = null;
let backendChecked = false;
let scratchCanvas: HTMLCanvasElement | null = null;

export interface FaceSample {
    descriptor: number[];
    score: number;
}

async function ensureUsableBackend(): Promise<void> {
    if (backendChecked) return;
    backendChecked = true;
    const tf = faceapi.tf as unknown as {
        ready: () => Promise<void>;
        getBackend: () => string;
        setBackend: (name: string) => Promise<boolean>;
        tensor1d: (values: number[]) => { dispose: () => void };
        softmax: (t: unknown) => { data: () => Promise<ArrayLike<number>> };
    };
    try {
        await tf.ready();
        if (tf.getBackend() !== 'webgl') return;
        const probe = tf.tensor1d([1, 2, 3]);
        const out = await tf.softmax(probe).data();
        probe.dispose();
        const vals = Array.from(out);
        if (vals.length === 3 && vals.every(Number.isFinite)) return;
        throw new Error('webgl backend returned invalid results');
    } catch {
        try {
            await tf.setBackend('cpu');
            await tf.ready();
        } catch {
            // Fall back to whatever backend is active.
        }
    }
}

function blankCanvas(size: number): HTMLCanvasElement {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    return canvas;
}

function detectorOptions(inputSize: number) {
    return new faceapi.TinyFaceDetectorOptions({
        inputSize,
        scoreThreshold: SCORE_THRESHOLD,
    });
}

async function warmUpDetector(inputSize: number): Promise<void> {
    try {
        await faceapi.detectSingleFace(blankCanvas(inputSize), detectorOptions(inputSize));
    } catch {
        // Warm-up is best effort only.
    }
}

async function warmUpNetworks(): Promise<void> {
    await warmUpDetector(DETECTOR_INPUT_SIZES[0]);
    try {
        await faceapi.nets.faceLandmark68Net.detectLandmarks(blankCanvas(112));
    } catch {
        // Best effort only.
    }
    try {
        await faceapi.nets.faceRecognitionNet.computeFaceDescriptor(blankCanvas(150));
    } catch {
        // Best effort only.
    }
}

export function loadModels(): Promise<void> {
    if (!modelsPromise) {
        modelsPromise = (async () => {
            await ensureUsableBackend();
            await Promise.all([
                faceapi.nets.tinyFaceDetector.loadFromUri(MODEL_URL),
                faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL),
                faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL),
            ]);
            await warmUpNetworks();
            void warmUpDetector(DETECTOR_INPUT_SIZES[1]);
        })().catch(error => {
            modelsPromise = null;
            throw error;
        });
    }
    return modelsPromise;
}

/** Lazily preload the ~7 MB model weights while HR navigates Onboarding. */
export function preloadFaceModels(): void {
    const start = () => {
        void loadModels().catch(() => {});
    };
    const w = window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number };
    if (typeof w.requestIdleCallback === 'function') {
        w.requestIdleCallback(start, { timeout: 2500 });
    } else {
        window.setTimeout(start, 800);
    }
}

const nextPaint = () => new Promise<void>(resolve => requestAnimationFrame(() => window.setTimeout(resolve, 0)));

function snapshotToCanvas(video: HTMLVideoElement): HTMLCanvasElement | null {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh) return null;
    const scale = Math.min(1, LIVE_FRAME_MAX_DIMENSION / Math.max(vw, vh));
    const cw = Math.round(vw * scale);
    const ch = Math.round(vh * scale);
    try {
        if (!scratchCanvas) scratchCanvas = document.createElement('canvas');
        scratchCanvas.width = cw;
        scratchCanvas.height = ch;
        const ctx = scratchCanvas.getContext('2d');
        if (!ctx) return null;
        ctx.drawImage(video, 0, 0, cw, ch);
        return scratchCanvas;
    } catch {
        return null;
    }
}

async function detectOnce(source: HTMLCanvasElement | HTMLVideoElement, inputSize: number): Promise<FaceSample | null> {
    const tfAny = faceapi.tf as unknown as {
        engine?: () => { startScope?: () => void; endScope?: () => void };
    };
    const engine = tfAny.engine?.();
    engine?.startScope?.();
    try {
        const detection = await faceapi
            .detectSingleFace(source, detectorOptions(inputSize))
            .withFaceLandmarks()
            .withFaceDescriptor();

        if (!detection) return null;
        const descriptor = detection.descriptor;
        if (!descriptor || descriptor.length !== 128) return null;
        if (Array.from(descriptor).some(value => !Number.isFinite(value))) return null;

        return {
            descriptor: Array.from(descriptor),
            score: Number(detection.detection?.score) || 0,
        };
    } catch {
        return null;
    } finally {
        engine?.endScope?.();
    }
}

export async function getFaceDescriptor(mediaElement: HTMLCanvasElement | HTMLVideoElement): Promise<number[] | null> {
    await loadModels();
    if (!mediaElement) return null;

    const isVideo = mediaElement.tagName === 'VIDEO';
    const snapshot = isVideo ? snapshotToCanvas(mediaElement as HTMLVideoElement) : null;
    const sources: Array<HTMLCanvasElement | HTMLVideoElement> = isVideo
        ? [snapshot || mediaElement]
        : [mediaElement];

    await nextPaint();

    for (const source of sources) {
        for (const inputSize of DETECTOR_INPUT_SIZES) {
            const sample = await detectOnce(source, inputSize);
            if (sample) return sample.descriptor;
        }
    }
    return null;
}

/** Downscale an uploaded image file onto a canvas ready for detection. */
export function loadImageFileToCanvas(file: File): Promise<HTMLCanvasElement> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('Could not read the selected file.'));
        reader.onload = () => {
            const img = new Image();
            img.onerror = () => reject(new Error('That file is not a readable image.'));
            img.onload = () => {
                const scale = Math.min(1, MAX_DETECTION_DIMENSION / Math.max(img.width, img.height));
                const canvas = document.createElement('canvas');
                canvas.width = Math.round(img.width * scale);
                canvas.height = Math.round(img.height * scale);
                const ctx = canvas.getContext('2d');
                if (!ctx) {
                    reject(new Error('Could not initialize image canvas.'));
                    return;
                }
                ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                resolve(canvas);
            };
            img.src = String(reader.result || '');
        };
        reader.readAsDataURL(file);
    });
}

/** Produce a compact square JPEG preview data URL suitable for database storage. */
export function canvasToCompactDataUrl(source: HTMLCanvasElement, size = CAPTURE_EXPORT_SIZE): string {
    const out = document.createElement('canvas');
    out.width = size;
    out.height = size;
    const ctx = out.getContext('2d');
    if (!ctx) return source.toDataURL('image/jpeg', 0.8);
    const crop = Math.min(source.width, source.height);
    const sx = (source.width - crop) / 2;
    const sy = (source.height - crop) / 2;
    ctx.drawImage(source, sx, sy, crop, crop, 0, 0, size, size);
    return out.toDataURL('image/jpeg', 0.82);
}

export const faceMatchService = {
    loadModels,
    preloadFaceModels,
    getFaceDescriptor,
    loadImageFileToCanvas,
    canvasToCompactDataUrl,
};
