/**
 * Client-side helpers for Deep Check AI Live Screen Check:
 * - File validation (JPG/JPEG/PNG/WEBP, max 8 MB)
 * - In-browser image/frame downscaling (max 1600 px longest side, JPEG 0.85)
 * - Lightweight frame change detection for live screen sharing
 * - Verdict presentation metadata
 */

export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024; // 8 MB
export const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);
export const ALLOWED_EXTENSION_PATTERN = /\.(jpe?g|png|webp)$/i;

export const MAX_COMPRESSED_SIDE_PX = 1600;
export const JPEG_QUALITY = 0.85;
export const LIVE_AUTO_INTERVAL_MS = 5000;
export const LIVE_MANUAL_MIN_GAP_MS = 3000;
export const SCREEN_CHECK_TIMEOUT_MS = 25000;

export const SCREEN_SCORE_LEGEND = [
  { range: '0-24', label: 'Low risk', colorClass: 'text-success', dotClass: 'bg-success' },
  { range: '25-54', label: 'Medium risk', colorClass: 'text-warning', dotClass: 'bg-warning' },
  { range: '55-79', label: 'High risk', colorClass: 'text-warning', dotClass: 'bg-warning' },
  { range: '80-100', label: 'Very high risk', colorClass: 'text-error', dotClass: 'bg-error' },
];

export function validateScreenshotFile(file) {
  if (!file) {
    return { valid: false, error: 'Please select a screenshot image first.' };
  }

  const mime = (file.type || '').toLowerCase();
  const hasValidMime = ALLOWED_IMAGE_MIME_TYPES.has(mime);
  const hasValidExt = ALLOWED_EXTENSION_PATTERN.test(file.name || '');

  if (!hasValidMime && !(mime === '' && hasValidExt)) {
    return {
      valid: false,
      error: 'Unsupported file type. Please choose a JPG, JPEG, PNG, or WEBP image.',
    };
  }

  if (file.size > MAX_UPLOAD_BYTES) {
    const sizeMb = (file.size / (1024 * 1024)).toFixed(1);
    return {
      valid: false,
      error: `File is too large (${sizeMb} MB). Maximum allowed size is 8 MB.`,
    };
  }

  if (file.size === 0) {
    return {
      valid: false,
      error: 'The selected image file appears to be empty.',
    };
  }

  return { valid: true, error: null };
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getScaledDimensions(width, height, maxSide = MAX_COMPRESSED_SIDE_PX) {
  if (!width || !height) return { width: 0, height: 0 };
  const longest = Math.max(width, height);
  if (longest <= maxSide) return { width, height };
  const scale = maxSide / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

function canvasToJpegBlob(canvas, quality = JPEG_QUALITY) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('Could not encode image in the browser.'));
          return;
        }
        resolve(blob);
      },
      'image/jpeg',
      quality
    );
  });
}

function loadImageElement(objectUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not read the selected image.'));
    img.src = objectUrl;
  });
}

/**
 * Compresses/resizes an uploaded File/Blob to max 1600px JPEG (~0.85 quality) in memory.
 */
export async function compressImageFile(file, maxSide = MAX_COMPRESSED_SIDE_PX, quality = JPEG_QUALITY) {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await loadImageElement(objectUrl);
    const { width, height } = getScaledDimensions(
      img.naturalWidth || img.width,
      img.naturalHeight || img.height,
      maxSide
    );
    if (!width || !height) {
      throw new Error('Could not determine image dimensions.');
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Browser canvas is unavailable for image compression.');
    }
    ctx.drawImage(img, 0, 0, width, height);
    return await canvasToJpegBlob(canvas, quality);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Captures the current video frame onto a hidden canvas, scaled to max 1600px JPEG.
 */
export async function captureVideoFrameBlob(
  videoEl,
  captureCanvas,
  maxSide = MAX_COMPRESSED_SIDE_PX,
  quality = JPEG_QUALITY
) {
  const srcWidth = videoEl?.videoWidth || 0;
  const srcHeight = videoEl?.videoHeight || 0;
  if (!srcWidth || !srcHeight) {
    throw new Error('Shared screen video frame is not ready yet.');
  }

  const { width, height } = getScaledDimensions(srcWidth, srcHeight, maxSide);
  captureCanvas.width = width;
  captureCanvas.height = height;
  const ctx = captureCanvas.getContext('2d');
  if (!ctx) {
    throw new Error('Browser canvas is unavailable.');
  }
  ctx.drawImage(videoEl, 0, 0, width, height);
  return await canvasToJpegBlob(captureCanvas, quality);
}

/**
 * Computes a compact 24x24 grayscale signature of the video frame for change detection.
 */
export function computeFrameSignature(videoEl, sampleCanvas, sampleSize = 24) {
  const srcWidth = videoEl?.videoWidth || 0;
  const srcHeight = videoEl?.videoHeight || 0;
  if (!srcWidth || !srcHeight) return null;

  sampleCanvas.width = sampleSize;
  sampleCanvas.height = sampleSize;
  const ctx = sampleCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  ctx.drawImage(videoEl, 0, 0, sampleSize, sampleSize);
  const { data } = ctx.getImageData(0, 0, sampleSize, sampleSize);
  const lum = new Uint8Array(sampleSize * sampleSize);

  for (let i = 0, p = 0; i < lum.length; i++, p += 4) {
    lum[i] = Math.round(0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]);
  }
  return lum;
}

/**
 * Compares two frame signatures. Returns true when screen content meaningfully changed.
 */
export function hasFrameChanged(prevSig, nextSig, meanDiffThreshold = 4.5, changedPixelRatioThreshold = 0.04) {
  if (!nextSig) return false;
  if (!prevSig || prevSig.length !== nextSig.length) return true;

  let totalDiff = 0;
  let changedPixels = 0;
  for (let i = 0; i < nextSig.length; i++) {
    const diff = Math.abs(nextSig[i] - prevSig[i]);
    totalDiff += diff;
    if (diff >= 12) {
      changedPixels++;
    }
  }

  const meanDiff = totalDiff / nextSig.length;
  const changedRatio = changedPixels / nextSig.length;
  return meanDiff >= meanDiffThreshold || changedRatio >= changedPixelRatioThreshold;
}

export function getScreenVerdictTheme(verdict) {
  switch (verdict) {
    case 'official_looking':
      return {
        title: 'Looks Official (Not Guaranteed Safe)',
        card: 'bg-success/10 border-success/50',
        text: 'text-success',
        badge: 'badge-success',
      };
    case 'suspicious':
      return {
        title: 'Suspicious Screen Detected',
        card: 'bg-warning/10 border-warning/50',
        text: 'text-warning',
        badge: 'badge-warning',
      };
    case 'likely_scam':
      return {
        title: 'Likely Scam Detected',
        card: 'bg-error/10 border-error/50',
        text: 'text-error',
        badge: 'badge-error',
      };
    case 'unreadable':
      return {
        title: 'Could Not Read Screenshot Clearly',
        card: 'bg-info/10 border-info/40',
        text: 'text-info',
        badge: 'badge-info',
      };
    case 'not_applicable':
    default:
      return {
        title: 'Not a Banking or Payment Screen',
        card: 'bg-base-300/70 border-white/20',
        text: 'text-neutral-content',
        badge: 'badge-neutral',
      };
  }
}

export function getOrCreateClientId() {
  if (typeof window === 'undefined') return 'ssr';
  const storageKey = 'deep_check_client_id';
  try {
    let existing = window.localStorage.getItem(storageKey);
    if (!existing) {
      existing =
        typeof crypto !== 'undefined' && crypto.randomUUID
          ? crypto.randomUUID()
          : `dc-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      window.localStorage.setItem(storageKey, existing);
    }
    return existing;
  } catch {
    return 'anonymous';
  }
}

export function formatUpdatedAgo(updatedAtMs, nowMs) {
  if (!updatedAtMs) return '';
  const seconds = Math.max(0, Math.floor((nowMs - updatedAtMs) / 1000));
  if (seconds < 4) return 'Updated just now';
  return `Updated ${seconds}s ago`;
}
