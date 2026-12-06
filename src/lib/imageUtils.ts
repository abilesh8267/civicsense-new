const ALLOWED_INPUT_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/pjpeg', 'image/png', 'image/webp']);
const MAX_RAW_FILE_BYTES = 15 * 1024 * 1024; // 15 MB raw input ceiling
const SAFE_UPLOAD_MAX_BYTES = 3.0 * 1024 * 1024; // Leaves generous multipart headroom below Vercel's 4.5 MB limit

export interface PreparedImage {
  blob: Blob;
  filename: string;
  mimeType: 'image/webp' | 'image/jpeg' | 'image/png';
  previewUrl: string;
  base64: string;
  aiMimeType: 'image/webp' | 'image/jpeg';
  originalBytes: number;
  compressedBytes: number;
  width: number;
  height: number;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = reader.result;
      if (typeof result === 'string') {
        const commaIdx = result.indexOf(',');
        resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
      } else {
        reject(new Error('Failed to encode image preview.'));
      }
    };
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.readAsDataURL(blob);
  });
}

async function renderCanvasBlob(
  img: HTMLImageElement,
  w: number,
  h: number,
  mimeOut: 'image/webp' | 'image/jpeg',
  quality: number
): Promise<Blob | null> {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const context = c.getContext('2d');
  if (!context) {
    throw new Error('Browser canvas is unavailable for image preparation.');
  }
  context.drawImage(img, 0, 0, w, h);
  return new Promise<Blob | null>((resolve) => c.toBlob((b) => resolve(b), mimeOut, quality));
}

export async function validateAndCompressImage(file: File): Promise<PreparedImage> {
  const mime = (file.type || '').toLowerCase();
  const extMatch = /\.(jpe?g|png|webp)$/i.test(file.name);

  if (!ALLOWED_INPUT_TYPES.has(mime) && !extMatch) {
    throw new Error('Unsupported format. Please select a JPG, JPEG, PNG, or WebP photo.');
  }
  if (file.size === 0) {
    throw new Error('The selected file is empty.');
  }
  if (file.size > MAX_RAW_FILE_BYTES) {
    throw new Error('Photo exceeds 15 MB. Please choose a smaller image.');
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Unable to decode this image file. It may be corrupted or in an unsupported format (such as HEIC).'));
      el.src = objectUrl;
    });

    if (!img.naturalWidth && !img.width) {
      throw new Error('Selected file could not be decoded as a valid image.');
    }

    const maxDim = 1600;
    let targetW = img.naturalWidth || img.width;
    let targetH = img.naturalHeight || img.height;
    if (targetW > maxDim || targetH > maxDim) {
      const scale = maxDim / Math.max(targetW, targetH);
      targetW = Math.max(1, Math.round(targetW * scale));
      targetH = Math.max(1, Math.round(targetH * scale));
    }

    // Prefer WebP for PNG inputs (keeps crisp edges), JPEG for camera photos
    const preferredMime: 'image/webp' | 'image/jpeg' = mime === 'image/png' ? 'image/webp' : 'image/jpeg';
    let blob = await renderCanvasBlob(img, targetW, targetH, preferredMime, 0.85);
    if (!blob || (preferredMime === 'image/webp' && blob.type !== 'image/webp')) {
      blob = await renderCanvasBlob(img, targetW, targetH, 'image/jpeg', 0.85);
    }
    if (!blob) {
      throw new Error('Failed to compress image in browser.');
    }

    // Iteratively downscale/recompress if still above safe serverless upload ceiling
    const compressionSteps = [
      { scale: 1, quality: 0.72 },
      { scale: 0.78, quality: 0.7 },
      { scale: 0.6, quality: 0.65 },
      { scale: 0.45, quality: 0.6 },
    ];
    for (const step of compressionSteps) {
      if (blob.size <= SAFE_UPLOAD_MAX_BYTES) break;
      const nextW = Math.max(1, Math.round(targetW * step.scale));
      const nextH = Math.max(1, Math.round(targetH * step.scale));
      const retryBlob = await renderCanvasBlob(img, nextW, nextH, 'image/jpeg', step.quality);
      if (retryBlob) {
        blob = retryBlob;
        targetW = nextW;
        targetH = nextH;
      }
    }

    const finalMime = (blob.type === 'image/webp' || blob.type === 'image/png'
      ? blob.type
      : 'image/jpeg') as 'image/webp' | 'image/jpeg' | 'image/png';
    const ext = finalMime === 'image/webp' ? 'webp' : finalMime === 'image/png' ? 'png' : 'jpg';
    const safeStem = file.name.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40) || 'evidence';

    // Compact AI vision thumbnail (<= 768px) so JSON requests to /api/complaints stay well under Vercel's 4.5 MB limit
    const aiMaxDim = 768;
    let aiW = targetW;
    let aiH = targetH;
    if (aiW > aiMaxDim || aiH > aiMaxDim) {
      const s = aiMaxDim / Math.max(aiW, aiH);
      aiW = Math.max(1, Math.round(aiW * s));
      aiH = Math.max(1, Math.round(aiH * s));
    }
    const aiBlob =
      (await renderCanvasBlob(img, aiW, aiH, 'image/jpeg', 0.72)) ||
      blob;
    const aiMimeType: 'image/webp' | 'image/jpeg' = aiBlob.type === 'image/webp' ? 'image/webp' : 'image/jpeg';

    const base64 = await blobToBase64(aiBlob);
    const previewUrl = URL.createObjectURL(blob);

    return {
      blob,
      filename: `${safeStem}.${ext}`,
      mimeType: finalMime,
      previewUrl,
      base64,
      aiMimeType,
      originalBytes: file.size,
      compressedBytes: blob.size,
      width: targetW,
      height: targetH,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
