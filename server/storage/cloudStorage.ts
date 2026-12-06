import crypto from 'crypto';
import {
  BlobAccessError,
  BlobError,
  BlobFileTooLargeError,
  BlobServiceNotAvailable,
  BlobServiceRateLimited,
  BlobStoreNotFoundError,
  BlobStoreSuspendedError,
  get,
  put,
} from '@vercel/blob';

export type StorageProviderName = 'vercel-blob' | 'cloudinary' | 'supabase';

export interface StorageStatus {
  configured: boolean;
  provider: StorageProviderName | null;
  supportedFormats: string[];
  maxFileSizeBytes: number;
  setupInstructions: string;
}

export interface UploadedImageResult {
  url: string;
  storageKey: string;
  provider: StorageProviderName;
  sizeBytes: number;
  mimeType: string;
}

const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/pjpeg',
  'image/png',
  'image/webp',
  'application/octet-stream',
  '',
]);
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024; // 4 MB safe ceiling for Vercel serverless bodies

function extractCleanEnv(name: string): string | null {
  const raw = process.env[name];
  if (!raw) return null;
  const cleaned = raw.trim().replace(/^["']|["']$/g, '').trim();
  return cleaned.length > 0 ? cleaned : null;
}

function isNonPlaceholderSecret(val: string | null, minLength = 8): val is string {
  if (!val || val.length < minLength) return false;
  return !/^(false|true|null|undefined|none|unset|dummy|test|placeholder|12345+|my_)/i.test(val);
}

export function isValidVercelBlobTokenFormat(token: string): boolean {
  if (!isNonPlaceholderSecret(token, 24)) {
    return false;
  }
  const parts = token.split('_');
  // Standard Vercel Blob read-write tokens use vercel_blob_rw_<storeId>_<secret>
  return parts.length >= 4 && parts[0] === 'vercel' && parts[1] === 'blob' && parts[3].length > 0;
}

export function getCleanBlobToken(): string | null {
  const cleaned = extractCleanEnv('BLOB_READ_WRITE_TOKEN');
  if (!cleaned || !isValidVercelBlobTokenFormat(cleaned)) {
    return null;
  }
  return cleaned;
}

function hasVercelOidcBlobConfig(): boolean {
  return Boolean(extractCleanEnv('VERCEL_OIDC_TOKEN') && extractCleanEnv('BLOB_STORE_ID'));
}

function getCloudinaryConfig(): { cloudName: string; apiKey: string; apiSecret: string } | null {
  const cloudName = extractCleanEnv('CLOUDINARY_CLOUD_NAME');
  const apiKey = extractCleanEnv('CLOUDINARY_API_KEY');
  const apiSecret = extractCleanEnv('CLOUDINARY_API_SECRET');
  if (
    isNonPlaceholderSecret(cloudName, 3) &&
    isNonPlaceholderSecret(apiKey, 8) &&
    isNonPlaceholderSecret(apiSecret, 10)
  ) {
    return { cloudName, apiKey, apiSecret };
  }
  return null;
}

function getSupabaseConfig(): { url: string; serviceKey: string; bucket: string } | null {
  const url = extractCleanEnv('SUPABASE_URL');
  const serviceKey = extractCleanEnv('SUPABASE_SERVICE_ROLE_KEY');
  const bucket = extractCleanEnv('SUPABASE_STORAGE_BUCKET') || 'civicsense-images';
  if (url && /^https:\/\/.+/i.test(url) && isNonPlaceholderSecret(serviceKey, 20)) {
    return { url, serviceKey, bucket };
  }
  return null;
}

export function getStorageStatus(): StorageStatus {
  const rawBlobToken = extractCleanEnv('BLOB_READ_WRITE_TOKEN');
  if (getCleanBlobToken() || hasVercelOidcBlobConfig()) {
    return {
      configured: true,
      provider: 'vercel-blob',
      supportedFormats: ['JPG', 'JPEG', 'PNG', 'WebP'],
      maxFileSizeBytes: MAX_UPLOAD_BYTES,
      setupInstructions: 'Vercel Blob storage is active.',
    };
  }
  if (getCloudinaryConfig()) {
    return {
      configured: true,
      provider: 'cloudinary',
      supportedFormats: ['JPG', 'JPEG', 'PNG', 'WebP'],
      maxFileSizeBytes: MAX_UPLOAD_BYTES,
      setupInstructions: 'Cloudinary persistent storage is active.',
    };
  }
  if (getSupabaseConfig()) {
    return {
      configured: true,
      provider: 'supabase',
      supportedFormats: ['JPG', 'JPEG', 'PNG', 'WebP'],
      maxFileSizeBytes: MAX_UPLOAD_BYTES,
      setupInstructions: 'Supabase Storage is active.',
    };
  }
  return {
    configured: false,
    provider: null,
    supportedFormats: ['JPG', 'JPEG', 'PNG', 'WebP'],
    maxFileSizeBytes: MAX_UPLOAD_BYTES,
    setupInstructions: rawBlobToken
      ? 'BLOB_READ_WRITE_TOKEN is present in this environment, but its value is a placeholder/invalid token (expected vercel_blob_rw_<storeId>_... from Vercel Storage). Add your real Vercel Blob token in secrets or deploy to Vercel.'
      : 'Add BLOB_READ_WRITE_TOKEN (Vercel Blob), CLOUDINARY_CLOUD_NAME/CLOUDINARY_API_KEY/CLOUDINARY_API_SECRET, or SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY in environment secrets to enable persistent photo uploads.',
  };
}

export function validateImageBuffer(
  buffer: Buffer,
  declaredMime: string
): { valid: true; normalizedMime: string; ext: string } | { valid: false; error: string } {
  if (!buffer || buffer.length === 0) {
    return { valid: false, error: 'Uploaded file is empty.' };
  }
  if (buffer.length > MAX_UPLOAD_BYTES) {
    return {
      valid: false,
      error: `Image exceeds the ${(MAX_UPLOAD_BYTES / (1024 * 1024)).toFixed(0)} MB upload limit after compression.`,
    };
  }
  const normalizedDeclared = (declaredMime || '').split(';')[0].trim().toLowerCase();
  if (!ALLOWED_MIME_TYPES.has(normalizedDeclared)) {
    return { valid: false, error: 'Unsupported file type. Please upload JPG, JPEG, PNG, or WebP.' };
  }

  // Verify magic bytes so non-image files cannot masquerade as images
  const isJpeg = buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const isPng =
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47;
  const isWebp =
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP';

  if (isJpeg) return { valid: true, normalizedMime: 'image/jpeg', ext: 'jpg' };
  if (isPng) return { valid: true, normalizedMime: 'image/png', ext: 'png' };
  if (isWebp) return { valid: true, normalizedMime: 'image/webp', ext: 'webp' };

  return { valid: false, error: 'File contents do not match a valid JPG, PNG, or WebP image.' };
}

export async function fetchPrivateVercelBlob(pathname: string) {
  const blobToken = getCleanBlobToken();
  if (!blobToken && !hasVercelOidcBlobConfig()) {
    return null;
  }
  return get(pathname, {
    access: 'private',
    ...(blobToken ? { token: blobToken } : {}),
  });
}

export async function uploadToPersistentCloudStorage(
  buffer: Buffer,
  mimeType: string,
  ext: string,
  userId: string
): Promise<{ ok: true; data: UploadedImageResult } | { ok: false; status: number; errorCode: string; error: string }> {
  const safeUid = userId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'citizen';
  const uniqueName = `civicsense/${safeUid}/${Date.now()}-${crypto.randomBytes(6).toString('hex')}.${ext}`;

  // 1. Vercel Blob (official @vercel/blob SDK)
  const blobToken = getCleanBlobToken();
  if (blobToken || hasVercelOidcBlobConfig()) {
    try {
      const result = await put(uniqueName, buffer, {
        access: 'public',
        contentType: mimeType,
        addRandomSuffix: false,
        ...(blobToken ? { token: blobToken } : {}),
      });

      if (!result?.url) {
        return {
          ok: false,
          status: 502,
          errorCode: 'VERCEL_BLOB_INVALID_RESPONSE',
          error: 'Vercel Blob did not return a persistent URL.',
        };
      }

      return {
        ok: true,
        data: {
          url: result.url,
          storageKey: result.pathname || uniqueName,
          provider: 'vercel-blob',
          sizeBytes: buffer.length,
          mimeType,
        },
      };
    } catch (err) {
      const rawMessage = err instanceof Error ? err.message : String(err);

      // Handle Private Vercel Blob stores gracefully by uploading with private access and serving via /api/blob/view
      if (/private store|cannot use public access/i.test(rawMessage)) {
        try {
          const privateResult = await put(uniqueName, buffer, {
            access: 'private',
            contentType: mimeType,
            addRandomSuffix: false,
            ...(blobToken ? { token: blobToken } : {}),
          });
          const key = privateResult.pathname || uniqueName;
          return {
            ok: true,
            data: {
              url: `/api/blob/view?pathname=${encodeURIComponent(key)}`,
              storageKey: key,
              provider: 'vercel-blob',
              sizeBytes: buffer.length,
              mimeType,
            },
          };
        } catch (privateErr) {
          const privMsg = privateErr instanceof Error ? privateErr.message : 'Private Vercel Blob upload failed.';
          return {
            ok: false,
            status: 502,
            errorCode: 'VERCEL_BLOB_PRIVATE_ERROR',
            error: privMsg.slice(0, 220),
          };
        }
      }

      if (err instanceof BlobAccessError) {
        return {
          ok: false,
          status: 502,
          errorCode: 'VERCEL_BLOB_ACCESS_ERROR',
          error: 'Vercel Blob rejected the upload token. Verify BLOB_READ_WRITE_TOKEN is valid for this store.',
        };
      }
      if (err instanceof BlobStoreNotFoundError) {
        return {
          ok: false,
          status: 502,
          errorCode: 'VERCEL_BLOB_STORE_NOT_FOUND',
          error: 'Connected Vercel Blob store was not found. Reconnect civicsense-blob in Vercel Storage settings.',
        };
      }
      if (err instanceof BlobStoreSuspendedError) {
        return {
          ok: false,
          status: 502,
          errorCode: 'VERCEL_BLOB_STORE_SUSPENDED',
          error: 'Vercel Blob store is currently suspended.',
        };
      }
      if (err instanceof BlobServiceRateLimited) {
        return {
          ok: false,
          status: 429,
          errorCode: 'VERCEL_BLOB_RATE_LIMITED',
          error: 'Storage service is temporarily rate limited. Please retry in a moment.',
        };
      }
      if (err instanceof BlobFileTooLargeError) {
        return {
          ok: false,
          status: 413,
          errorCode: 'VERCEL_BLOB_FILE_TOO_LARGE',
          error: rawMessage.slice(0, 220),
        };
      }
      if (err instanceof BlobServiceNotAvailable) {
        return {
          ok: false,
          status: 503,
          errorCode: 'VERCEL_BLOB_UNAVAILABLE',
          error: 'Vercel Blob service is temporarily unavailable. Please retry.',
        };
      }

      return {
        ok: false,
        status: 502,
        errorCode: err instanceof BlobError ? 'VERCEL_BLOB_ERROR' : 'STORAGE_UPLOAD_ERROR',
        error: rawMessage ? rawMessage.slice(0, 220) : 'Vercel Blob upload failed. Please retry.',
      };
    }
  }

  // 2. Cloudinary
  const cloudinary = getCloudinaryConfig();
  if (cloudinary) {
    try {
      const timestamp = Math.floor(Date.now() / 1000);
      const folder = `civicsense/${safeUid}`;
      const signaturePayload = `folder=${folder}&timestamp=${timestamp}${cloudinary.apiSecret}`;
      const signature = crypto.createHash('sha1').update(signaturePayload).digest('hex');

      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(buffer)], { type: mimeType }), `evidence.${ext}`);
      form.append('api_key', cloudinary.apiKey);
      form.append('timestamp', String(timestamp));
      form.append('folder', folder);
      form.append('signature', signature);

      const res = await fetch(
        `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudinary.cloudName)}/image/upload`,
        {
          method: 'POST',
          body: form,
        }
      );

      const json = (await res.json().catch(() => ({}))) as {
        secure_url?: string;
        public_id?: string;
        error?: { message?: string };
      };
      if (!res.ok || !json.secure_url) {
        return {
          ok: false,
          status: 502,
          errorCode: 'CLOUDINARY_ERROR',
          error: json.error?.message || `Cloudinary upload failed (${res.status}).`,
        };
      }

      return {
        ok: true,
        data: {
          url: json.secure_url,
          storageKey: json.public_id || uniqueName,
          provider: 'cloudinary',
          sizeBytes: buffer.length,
          mimeType,
        },
      };
    } catch (err) {
      return {
        ok: false,
        status: 502,
        errorCode: 'CLOUDINARY_ERROR',
        error: err instanceof Error ? err.message.slice(0, 220) : 'Cloudinary upload failed.',
      };
    }
  }

  // 3. Supabase Storage
  const supabase = getSupabaseConfig();
  if (supabase) {
    try {
      const cleanBase = supabase.url.replace(/\/+$/, '');
      const uploadUrl = `${cleanBase}/storage/v1/object/${encodeURIComponent(supabase.bucket)}/${uniqueName}`;
      const res = await fetch(uploadUrl, {
        method: 'POST',
        headers: {
          apikey: supabase.serviceKey,
          Authorization: `Bearer ${supabase.serviceKey}`,
          'Content-Type': mimeType,
          'x-upsert': 'false',
        },
        body: new Uint8Array(buffer),
      });

      if (!res.ok) {
        const detail = await res.text().catch(() => '');
        return {
          ok: false,
          status: 502,
          errorCode: 'SUPABASE_STORAGE_ERROR',
          error: `Supabase Storage upload failed (${res.status}). ${detail.slice(0, 200)}`.trim(),
        };
      }

      const publicUrl = `${cleanBase}/storage/v1/object/public/${encodeURIComponent(supabase.bucket)}/${uniqueName}`;
      return {
        ok: true,
        data: {
          url: publicUrl,
          storageKey: uniqueName,
          provider: 'supabase',
          sizeBytes: buffer.length,
          mimeType,
        },
      };
    } catch (err) {
      return {
        ok: false,
        status: 502,
        errorCode: 'SUPABASE_STORAGE_ERROR',
        error: err instanceof Error ? err.message.slice(0, 220) : 'Supabase Storage upload failed.',
      };
    }
  }

  return {
    ok: false,
    status: 503,
    errorCode: 'STORAGE_NOT_CONFIGURED',
    error: getStorageStatus().setupInstructions,
  };
}
