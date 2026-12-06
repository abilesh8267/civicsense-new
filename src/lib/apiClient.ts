import type { AiAnalysisResult, CivicCategory, ComplaintLocation } from '../types/civic.ts';

export interface ApiEnvelope<T> {
  ok: boolean;
  data?: T;
  error?: string;
  errorCode?: string;
  quotaExceeded?: boolean;
  provider?: string;
}

async function parseJsonResponse<T>(res: Response): Promise<ApiEnvelope<T>> {
  const rawText = await res.text();
  if (!rawText) {
    return {
      ok: false,
      errorCode: 'EMPTY_RESPONSE',
      error: `Server returned an empty response (HTTP ${res.status}).`,
    };
  }
  try {
    const parsed = JSON.parse(rawText) as ApiEnvelope<T>;
    if (parsed.quotaExceeded || res.status === 429) {
      window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
    }
    return parsed;
  } catch {
    return {
      ok: false,
      errorCode: 'NON_JSON_RESPONSE',
      error: `Server returned HTTP ${res.status} (${res.statusText || 'unexpected format'}). Please retry or check server logs.`,
    };
  }
}

export interface HealthData {
  service: string;
  timestamp: string;
  storage: {
    configured: boolean;
    provider: 'vercel-blob' | 'cloudinary' | 'supabase' | null;
    supportedFormats: string[];
    maxFileSizeBytes: number;
    setupInstructions: string;
  };
  ai: {
    configured: boolean;
    models: string[];
  };
  geocoding: {
    googleMapsConfigured: boolean;
    fallbackProvider: string;
  };
}

export async function fetchApiHealth(): Promise<ApiEnvelope<HealthData>> {
  const res = await fetch('/api/health');
  return parseJsonResponse<HealthData>(res);
}

export interface UploadedImageResponse {
  url: string;
  storageKey: string;
  provider: string;
  sizeBytes: number;
  mimeType: string;
}

export function uploadEvidenceImage(
  file: Blob,
  filename: string,
  idToken: string,
  onProgress: (percent: number) => void
): Promise<ApiEnvelope<UploadedImageResponse>> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/upload');
    xhr.timeout = 60000;
    xhr.setRequestHeader('Authorization', `Bearer ${idToken}`);

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        onProgress(Math.min(95, Math.round((ev.loaded / ev.total) * 100)));
      }
    };

    xhr.onload = () => {
      onProgress(100);
      try {
        const raw = JSON.parse(xhr.responseText) as Record<string, unknown>;
        const rawErr = raw.error;
        const normalizedError =
          typeof rawErr === 'string'
            ? rawErr
            : rawErr && typeof rawErr === 'object' && typeof (rawErr as { message?: unknown }).message === 'string'
            ? String((rawErr as { message: string }).message)
            : undefined;

        if (xhr.status < 200 || xhr.status >= 300 || raw.ok === false) {
          resolve({
            ok: false,
            errorCode: typeof raw.errorCode === 'string' ? raw.errorCode : `HTTP_${xhr.status}`,
            error: normalizedError || `Photo upload failed (HTTP ${xhr.status}). Please retry.`,
          });
          return;
        }

        resolve(raw as unknown as ApiEnvelope<UploadedImageResponse>);
      } catch {
        resolve({
          ok: false,
          errorCode: 'NON_JSON_UPLOAD_RESPONSE',
          error:
            xhr.status === 413
              ? 'Photo exceeds the server upload size limit. Please choose a smaller image.'
              : `Upload failed with HTTP ${xhr.status}. Please retry.`,
        });
      }
    };

    xhr.ontimeout = () => {
      resolve({
        ok: false,
        errorCode: 'UPLOAD_TIMEOUT',
        error: 'Upload timed out. Please check your connection and retry.',
      });
    };

    xhr.onabort = () => {
      resolve({
        ok: false,
        errorCode: 'UPLOAD_ABORTED',
        error: 'Photo upload was cancelled. Please retry.',
      });
    };

    xhr.onerror = () => {
      resolve({
        ok: false,
        errorCode: 'NETWORK_ERROR',
        error: 'Network error while uploading the photo. Check your connection and retry.',
      });
    };

    const formData = new FormData();
    formData.append('image', file, filename);
    xhr.send(formData);
  });
}

export interface ReverseGeocodeData {
  provider: string;
  placeId: string;
  formattedAddress: string;
  street: string;
  area: string;
  locality: string;
  lat: number;
  lng: number;
}

export async function reverseGeocodeCoords(lat: number, lng: number): Promise<ApiEnvelope<ReverseGeocodeData>> {
  const res = await fetch(`/api/geocode/reverse?lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}`);
  return parseJsonResponse<ReverseGeocodeData>(res);
}

export interface GeocodeSearchSuggestion {
  placeId: string;
  formattedAddress: string;
  lat: number;
  lng: number;
  area: string;
  locality: string;
  street: string;
}

export async function searchGeocodeAddress(query: string): Promise<ApiEnvelope<GeocodeSearchSuggestion[]>> {
  const res = await fetch(`/api/geocode/search?q=${encodeURIComponent(query)}`);
  return parseJsonResponse<GeocodeSearchSuggestion[]>(res);
}

export async function analyzeComplaintAiApi(payload: {
  title: string;
  description: string;
  selectedCategory: CivicCategory;
  area?: string;
  lat?: number;
  lng?: number;
  imageBase64?: string;
  imageMimeType?: string;
  existingComplaints?: Array<{
    id: string;
    trackingId: string;
    title: string;
    description: string;
    category: string;
    status: string;
    lat?: number;
    lng?: number;
    embeddingVector?: number[];
  }>;
}): Promise<ApiEnvelope<AiAnalysisResult>> {
  const res = await fetch('/api/ai/analyze', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseJsonResponse<AiAnalysisResult>(res);
}

export interface SubmitComplaintPayload {
  category: CivicCategory;
  title: string;
  description: string;
  location: ComplaintLocation;
  imageUrl?: string;
  imageStorageProvider?: string;
  imageBase64?: string;
  imageMimeType?: string;
  isPublic: boolean;
  existingComplaints?: Array<{
    id: string;
    trackingId: string;
    title: string;
    description: string;
    category: string;
    status: string;
    lat?: number;
    lng?: number;
    embeddingVector?: number[];
  }>;
}

export interface SubmitComplaintResult {
  complaintId: string;
  trackingId: string;
  status: string;
  priority: string;
  aiAnalysis: AiAnalysisResult;
  createdAt: string;
}

export async function submitComplaintApi(
  payload: SubmitComplaintPayload,
  idToken: string
): Promise<ApiEnvelope<SubmitComplaintResult>> {
  const res = await fetch('/api/complaints', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(payload),
  });
  return parseJsonResponse<SubmitComplaintResult>(res);
}

export async function clusterComplaintsApi(
  points: Array<{ id: string; lat: number; lng: number; category: string; severityScore?: number }>,
  epsilonMeters = 450
) {
  const res = await fetch('/api/ai/cluster', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ points, epsilonMeters }),
  });
  return parseJsonResponse<{
    clusters: Array<{
      clusterId: string;
      centroidLat: number;
      centroidLng: number;
      complaintIds: string[];
      categories: string[];
      avgSeverity: number;
      radiusMeters: number;
    }>;
    noiseCount: number;
    epsilonMeters: number;
    totalGeotaggedPoints: number;
  }>(res);
}
