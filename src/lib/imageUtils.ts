const ALLOWED_INPUT_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
const MAX_RAW_FILE_BYTES = 15 * 1024 * 1024; // 15 MB raw input ceiling

export interface PreparedImage {
  blob: Blob;
  filename: string;
  mimeType: 'image/webp' | 'image/jpeg' | 'image/png';
  previewUrl: string;
  base64: string;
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

export async function validateAndCompressImage(file: File): Promise<PreparedImage> {
  const mime = file.type.toLowerCase();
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
      el.onerror = () => reject(new Error('Unable to decode this image file. It may be corrupted.'));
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

    const renderAtSize = async (w: number, h: number, mimeOut: 'image/webp' | 'image/jpeg', q: number) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const context = c.getContext('2d');
      if (!context) {
        throw new Error('Browser canvas is unavailable for image preparation.');
      }
      context.drawImage(img, 0, 0, w, h);
      return new Promise<Blob | null>((resolve) => c.toBlob((b) => resolve(b), mimeOut, q));
    };

    // Prefer WebP for PNG inputs (keeps crisp edges), JPEG for photos
    const preferredMime: 'image/webp' | 'image/jpeg' = mime === 'image/png' ? 'image/webp' : 'image/jpeg';
    let blob = await renderAtSize(targetW, targetH, preferredMime, 0.85);
    if (!blob || (preferredMime === 'image/webp' && blob.type !== 'image/webp')) {
      blob = await renderAtSize(targetW, targetH, 'image/jpeg', 0.85);
    }
    if (!blob) {
      throw new Error('Failed to compress image in browser.');
    }

    // Keep compressed output safely below 3.2 MB (leaves headroom for multipart headers under Vercel's 4.5 MB limit)
    const SAFE_MAX_BYTES = 3.2 * 1024 * 1024;
    if (blob.size > SAFE_MAX_BYTES) {
      const retryBlob = await renderAtSize(targetW, targetH, 'image/jpeg', 0.72);
      if (retryBlob) blob = retryBlob;
    }
    if (blob.size > SAFE_MAX_BYTES) {
      const scaledW = Math.max(1, Math.round(targetW * 0.75));
      const scaledH = Math.max(1, Math.round(targetH * 0.75));
      const smallerBlob = await renderAtSize(scaledW, scaledH, 'image/jpeg', 0.68);
      if (smallerBlob) {
        blob = smallerBlob;
        targetW = scaledW;
        targetH = scaledH;
      }
    }

    const finalMime = (blob.type === 'image/webp' || blob.type === 'image/png'
      ? blob.type
      : 'image/jpeg') as 'image/webp' | 'image/jpeg' | 'image/png';
    const ext = finalMime === 'image/webp' ? 'webp' : finalMime === 'image/png' ? 'png' : 'jpg';
    const safeStem = file.name.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40) || 'evidence';

    const base64 = await blobToBase64(blob);
    const previewUrl = URL.createObjectURL(blob);

    return {
      blob,
      filename: `${safeStem}.${ext}`,
      mimeType: finalMime,
      previewUrl,
      base64,
      originalBytes: file.size,
      compressedBytes: blob.size,
      width: targetW,
      height: targetH,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
