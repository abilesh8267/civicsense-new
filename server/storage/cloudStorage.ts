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

export type StorageProviderName = 'vercel-blob';

export interface StorageDiagnostics {
  hasReadWriteToken: boolean;
  hasOidcToken: boolean;
  hasBlobStoreId: boolean;
  isVercelEnv: boolean;
}

export interface StorageStatus {
  configured: boolean;
  provider: StorageProviderName | null;
  supportedFormats: string[];
  maxFileSizeBytes: number;
  setupInstructions: string;
  diagnostics?: StorageDiagnostics;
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
const VERCEL_REQ_CTX_SYMBOL = Symbol.for('@vercel/request-context');

function cleanString(raw: string | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/^["']|["']$/g, '').trim();
  return cleaned.length > 0 ? cleaned : null;
}

function extractCleanEnv(name: string): string | null {
  return cleanString(process.env[name]);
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
  const direct = extractCleanEnv('BLOB_READ_WRITE_TOKEN');
  if (direct && isValidVercelBlobTokenFormat(direct)) {
    return direct;
  }

  // Also support custom-prefixed Vercel Storage variables like <PREFIX>_READ_WRITE_TOKEN
  for (const [key, rawVal] of Object.entries(process.env)) {
    if (!key.endsWith('_READ_WRITE_TOKEN')) continue;
    const cleaned = cleanString(rawVal);
    if (cleaned && isValidVercelBlobTokenFormat(cleaned)) {
      return cleaned;
    }
  }

  return null;
}

function getCleanBlobStoreId(): string | null {
  const direct = extractCleanEnv('BLOB_STORE_ID') || extractCleanEnv('VERCEL_BLOB_STORE_ID');
  if (isNonPlaceholderSecret(direct, 8)) {
    return direct;
  }

  for (const [key, rawVal] of Object.entries(process.env)) {
    if (!key.endsWith('_BLOB_STORE_ID') && !key.endsWith('_STORE_ID')) continue;
    const cleaned = cleanString(rawVal);
    if (
      isNonPlaceholderSecret(cleaned, 8) &&
      (key.endsWith('_BLOB_STORE_ID') || cleaned.startsWith('store_'))
    ) {
      return cleaned;
    }
  }

  return null;
}

export function extractVercelOidcToken(requestOidcHeader?: string | string[]): string | null {
  if (typeof requestOidcHeader === 'string') {
    const cleaned = cleanString(requestOidcHeader);
    if (cleaned) return cleaned;
  } else if (Array.isArray(requestOidcHeader) && requestOidcHeader.length > 0) {
    const cleaned = cleanString(requestOidcHeader[0]);
    if (cleaned) return cleaned;
  }

  const fromContext = (() => {
    try {
      const ctx = (globalThis as Record<symbol, { get?: () => { headers?: Record<string, string | undefined> } } | undefined>)[
        VERCEL_REQ_CTX_SYMBOL
      ]?.get?.();
      return cleanString(ctx?.headers?.['x-vercel-oidc-token']);
    } catch {
      return null;
    }
  })();
  if (fromContext) return fromContext;

  return extractCleanEnv('VERCEL_OIDC_TOKEN');
}

export type VercelBlobAuthConfig =
  | { kind: 'readWrite'; token: string }
  | { kind: 'oidc'; oidcToken: string; storeId: string };

export function resolveVercelBlobAuthConfig(requestOidcHeader?: string | string[]): VercelBlobAuthConfig | null {
  const blobToken = getCleanBlobToken();
  if (blobToken) {
    return { kind: 'readWrite', token: blobToken };
  }

  const oidcToken = extractVercelOidcToken(requestOidcHeader);
  const storeId = getCleanBlobStoreId();
  if (oidcToken && storeId) {
    return { kind: 'oidc', oidcToken, storeId };
  }

  return null;
}

export function getStorageStatus(requestOidcHeader?: string | string[]): StorageStatus {
  const rawBlobToken = extractCleanEnv('BLOB_READ_WRITE_TOKEN');
  const blobAuth = resolveVercelBlobAuthConfig(requestOidcHeader);
  const oidcToken = extractVercelOidcToken(requestOidcHeader);
  const storeId = getCleanBlobStoreId();

  const diagnostics: StorageDiagnostics = {
    hasReadWriteToken: Boolean(blobAuth?.kind === 'readWrite'),
    hasOidcToken: Boolean(oidcToken),
    hasBlobStoreId: Boolean(storeId),
    isVercelEnv: Boolean(process.env.VERCEL),
  };

  if (blobAuth) {
    return {
      configured: true,
      provider: 'vercel-blob',
      supportedFormats: ['JPG', 'JPEG', 'PNG', 'WebP'],
      maxFileSizeBytes: MAX_UPLOAD_BYTES,
      setupInstructions:
        blobAuth.kind === 'oidc'
          ? 'Vercel Blob storage is active via Vercel OIDC.'
          : 'Vercel Blob storage is active.',
      diagnostics,
    };
  }

  let setupInstructions =
    'Vercel Blob credentials were not detected for this environment. Connect civicsense-blob to the Production environment in Vercel Storage (providing BLOB_READ_WRITE_TOKEN, or BLOB_STORE_ID with Vercel OIDC) and redeploy.';
  if (rawBlobToken) {
    setupInstructions =
      'BLOB_READ_WRITE_TOKEN is present in this environment, but its value is a placeholder/invalid token (expected vercel_blob_rw_<storeId>_... from Vercel Storage). Assign the real civicsense-blob credential in Vercel Storage and redeploy.';
  } else if (oidcToken && !storeId) {
    setupInstructions =
      'Vercel OIDC token is present, but neither BLOB_READ_WRITE_TOKEN nor BLOB_STORE_ID is assigned to this Production deployment. Connect civicsense-blob to the Production environment in Vercel Storage (or add BLOB_READ_WRITE_TOKEN) and redeploy.';
  }

  return {
    configured: false,
    provider: null,
    supportedFormats: ['JPG', 'JPEG', 'PNG', 'WebP'],
    maxFileSizeBytes: MAX_UPLOAD_BYTES,
    setupInstructions,
    diagnostics,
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

export async function fetchPrivateVercelBlob(pathname: string, requestOidcHeader?: string | string[]) {
  const blobAuth = resolveVercelBlobAuthConfig(requestOidcHeader);
  if (!blobAuth) {
    return null;
  }
  return get(pathname, {
    access: 'private',
    ...(blobAuth.kind === 'readWrite'
      ? { token: blobAuth.token }
      : { oidcToken: blobAuth.oidcToken, storeId: blobAuth.storeId }),
  });
}

export async function uploadToPersistentCloudStorage(
  buffer: Buffer,
  mimeType: string,
  ext: string,
  userId: string,
  requestOidcHeader?: string | string[]
): Promise<{ ok: true; data: UploadedImageResult } | { ok: false; status: number; errorCode: string; error: string }> {
  const safeUid = userId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'citizen';
  const uniqueName = `civicsense/${safeUid}/${Date.now()}-${crypto.randomBytes(6).toString('hex')}.${ext}`;

  // 1. Vercel Blob (official @vercel/blob SDK with read-write token or OIDC + storeId)
  const blobAuth = resolveVercelBlobAuthConfig(requestOidcHeader);
  if (blobAuth) {
    const preferPrivate =
      extractCleanEnv('BLOB_ACCESS')?.toLowerCase() === 'private' ||
      extractCleanEnv('VERCEL_BLOB_ACCESS')?.toLowerCase() === 'private';

    const uploadVercelBlobWithAccess = async (access: 'public' | 'private') => {
      const result = await put(uniqueName, buffer, {
        access,
        contentType: mimeType,
        addRandomSuffix: false,
        ...(blobAuth.kind === 'readWrite'
          ? { token: blobAuth.token }
          : { oidcToken: blobAuth.oidcToken, storeId: blobAuth.storeId }),
      });
      if (!result?.url) {
        return {
          ok: false as const,
          status: 502,
          errorCode: 'VERCEL_BLOB_INVALID_RESPONSE',
          error: 'Vercel Blob did not return a persistent URL.',
        };
      }
      const key = result.pathname || uniqueName;
      return {
        ok: true as const,
        data: {
          url: access === 'private' ? `/api/blob/view?pathname=${encodeURIComponent(key)}` : result.url,
          storageKey: key,
          provider: 'vercel-blob' as const,
          sizeBytes: buffer.length,
          mimeType,
        },
      };
    };

    try {
      return await uploadVercelBlobWithAccess(preferPrivate ? 'private' : 'public');
    } catch (err) {
      const rawMessage = err instanceof Error ? err.message : String(err);

      // Handle Private Vercel Blob stores gracefully by uploading with private access and serving via /api/blob/view
      if (!preferPrivate && /private\s*store|cannot\s+use\s+public\s+access|public\s+access\s+(is\s+)?not\s+allowed/i.test(rawMessage)) {
        try {
          return await uploadVercelBlobWithAccess('private');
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

      if (/OIDC is enabled for this project, but not for/i.test(rawMessage)) {
        return {
          ok: false,
          status: 502,
          errorCode: 'VERCEL_BLOB_OIDC_ENV_ERROR',
          error: 'Vercel OIDC is not enabled for this environment. Enable OIDC for Production or add BLOB_READ_WRITE_TOKEN in Vercel Environment Variables.',
        };
      }
      if (err instanceof BlobAccessError) {
        return {
          ok: false,
          status: 502,
          errorCode: 'VERCEL_BLOB_ACCESS_ERROR',
          error: 'Vercel Blob rejected the upload credentials. Verify BLOB_READ_WRITE_TOKEN or store connection is valid.',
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

  return {
    ok: false,
    status: 503,
    errorCode: 'STORAGE_NOT_CONFIGURED',
    error: getStorageStatus(requestOidcHeader).setupInstructions,
  };
}
