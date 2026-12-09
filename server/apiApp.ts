import crypto from 'crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import {
  CIVIC_CATEGORIES,
  type CivicCategory,
  type ComplaintLocation,
  type LocationSource,
  type PriorityLevel,
} from '../src/types/civic.ts';
import { runDbscanClustering } from './ai/dbscan.ts';
import { analyzeComplaintWithGemini } from './ai/geminiService.ts';
import { verifyBearerToken } from './auth/verifyFirebaseToken.ts';
import { commitComplaintPairToFirestore } from './firestoreRest.ts';
import { Readable } from 'stream';
import {
  fetchPrivateVercelBlob,
  getStorageStatus,
  uploadToPersistentCloudStorage,
  validateImageBuffer,
} from './storage/cloudStorage.ts';

const ALLOWED_SOURCES = new Set<LocationSource>(['gps', 'map', 'manual', 'search']);

type AsyncRouteHandler = (req: Request, res: Response, next: NextFunction) => Promise<void>;

function wrapAsync(fn: AsyncRouteHandler) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

interface AuthenticatedRequest extends Request {
  authResult?: { token: string; uid: string; email?: string; name?: string };
}

function getMapsApiKey(): string | undefined {
  return process.env.GOOGLE_MAPS_API_KEY || process.env.VITE_GOOGLE_MAPS_API_KEY;
}

function generateTrackingId(): string {
  const year = new Date().getFullYear();
  const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `CS-${year}-${suffix}`;
}

function generateComplaintId(): string {
  return `cmp_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

export function createApiApp() {
  const app = express();

  app.set('trust proxy', 1);
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    next();
  });
  app.use((req: Request, _res: Response, next: NextFunction) => {
    if (req.readableEnded && Object.prototype.hasOwnProperty.call(req, 'body') && req.body !== undefined) {
      (req as Request & { _body?: boolean })._body = true;
    }
    next();
  });
  app.use(express.json({ limit: '5mb' }));
  app.use(express.urlencoded({ extended: true, limit: '5mb' }));

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: 4 * 1024 * 1024, // 4 MB limit compatible with Vercel serverless functions
      files: 1,
    },
  });

  // 1. Health & service readiness
  app.get('/api/health', (req: Request, res: Response) => {
    const storage = getStorageStatus(req.headers['x-vercel-oidc-token']);
    const hasGemini = Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY');
    const hasMaps = Boolean(getMapsApiKey());
    res.json({
      ok: true,
      data: {
        service: 'civicsense-api',
        timestamp: new Date().toISOString(),
        storage,
        ai: {
          configured: hasGemini,
          models: hasGemini ? ['gemini-4-hydrogen', 'gemini-embedding-2'] : [],
        },
        geocoding: {
          googleMapsConfigured: hasMaps,
          fallbackProvider: 'openstreetmap-nominatim',
        },
      },
    });
  });

  app.get('/api/upload/status', (req: Request, res: Response) => {
    res.json({
      ok: true,
      data: getStorageStatus(req.headers['x-vercel-oidc-token']),
    });
  });

  // 2. Persistent cloud image upload (Problem 1)
  const requireAuthHeaderSync = (req: Request, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ') || !authHeader.slice('Bearer '.length).trim()) {
      res.status(401).json({
        ok: false,
        errorCode: 'UNAUTHORIZED',
        error: 'Authentication required. Please sign in with Google.',
      });
      return;
    }
    next();
  };

  const handleImageUpload = wrapAsync(async (req: Request, res: Response) => {
    const authResult = await verifyBearerToken(req.headers.authorization);
    if (!authResult.ok) {
      res.status(authResult.status).json({
        ok: false,
        errorCode: 'UNAUTHORIZED',
        error: authResult.error,
      });
      return;
    }

    if (!req.file) {
      res.status(400).json({
        ok: false,
        errorCode: 'NO_FILE',
        error: 'No image file received. Please select a JPG, PNG, or WebP photo.',
      });
      return;
    }

    const validation = validateImageBuffer(req.file.buffer, req.file.mimetype);
    if (!validation.valid) {
      res.status(400).json({
        ok: false,
        errorCode: 'INVALID_IMAGE',
        error: validation.error,
      });
      return;
    }

    const storageResult = await uploadToPersistentCloudStorage(
      req.file.buffer,
      validation.normalizedMime,
      validation.ext,
      authResult.decoded.uid,
      req.headers['x-vercel-oidc-token']
    );

    if (!storageResult.ok) {
      res.status(storageResult.status).json({
        ok: false,
        errorCode: storageResult.errorCode,
        error: storageResult.error,
      });
      return;
    }

    res.status(200).json({
      ok: true,
      data: storageResult.data,
    });
  });

  app.post('/api/upload', requireAuthHeaderSync, upload.single('image'), handleImageUpload);
  app.post('/api/uploads/image', requireAuthHeaderSync, upload.single('image'), handleImageUpload);

  // Private Vercel Blob viewer endpoint (for private stores)
  app.get(
    '/api/blob/view',
    wrapAsync(async (req: Request, res: Response) => {
      const pathname = typeof req.query.pathname === 'string' ? req.query.pathname.trim() : '';
      if (!pathname || !pathname.startsWith('civicsense/') || pathname.includes('..')) {
        res.status(400).json({
          ok: false,
          errorCode: 'INVALID_BLOB_PATH',
          error: 'Invalid image path.',
        });
        return;
      }

      const blobRes = await fetchPrivateVercelBlob(pathname, req.headers['x-vercel-oidc-token']);
      if (!blobRes) {
        res.status(404).json({
          ok: false,
          errorCode: 'BLOB_NOT_FOUND',
          error: 'Image not found.',
        });
        return;
      }

      res.setHeader('Content-Type', blobRes.blob.contentType || 'image/jpeg');
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');

      if (!blobRes.stream) {
        res.status(304).end();
        return;
      }

      const nodeStream = Readable.fromWeb(blobRes.stream as Parameters<typeof Readable.fromWeb>[0]);
      nodeStream.on('error', () => {
        if (!res.headersSent) {
          res.status(502).end();
        }
      });
      nodeStream.pipe(res);
    })
  );

  // 3. Reverse Geocoding Proxy (Problem 2 - avoids CF1 CORS trap)
  app.get('/api/geocode/reverse', wrapAsync(async (req: Request, res: Response) => {
    const lat = Number(req.query.lat);
    const lng = Number(req.query.lng);

    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      res.status(400).json({
        ok: false,
        errorCode: 'INVALID_COORDINATES',
        error: 'Valid latitude and longitude coordinates are required.',
      });
      return;
    }

    const mapsKey = getMapsApiKey();
    let quotaExceeded = false;

    if (mapsKey) {
      try {
        const url = new URL('https://geocode.googleapis.com/v4/geocode/location');
        url.searchParams.append('location.latitude', String(lat));
        url.searchParams.append('location.longitude', String(lng));
        url.searchParams.append('languageCode', 'en');

        const gRes = await fetch(url.toString(), {
          method: 'GET',
          headers: {
            'Content-Type': 'application/json',
            'X-Goog-Api-Key': mapsKey,
            'X-Goog-FieldMask': 'results.placeId,results.formattedAddress,results.addressComponents',
            'X-Goog-Maps-Solution-ID': 'gmp_mcp_codeassist_v1_aistudio',
          },
        });

        if (gRes.status === 429) {
          quotaExceeded = true;
        } else if (gRes.ok) {
          const payload = (await gRes.json()) as {
            results?: Array<{
              placeId?: string;
              formattedAddress?: string;
              addressComponents?: Array<{
                longText?: string;
                shortText?: string;
                types?: string[];
              }>;
            }>;
          };
          const first = payload.results?.[0];
          if (first?.formattedAddress) {
            const comps = first.addressComponents ?? [];
            const pick = (types: string[]) =>
              comps.find((c) => c.types?.some((t) => types.includes(t)))?.longText || '';
            const streetNum = pick(['street_number']);
            const route = pick(['route']);
            const street = [streetNum, route].filter(Boolean).join(' ');
            const area = pick(['sublocality_level_1', 'sublocality', 'neighborhood']) || pick(['locality']);
            const locality = pick(['locality', 'administrative_area_level_2']);

            res.json({
              ok: true,
              data: {
                provider: 'google-geocoding-v4',
                placeId: first.placeId || '',
                formattedAddress: first.formattedAddress,
                street,
                area: area || locality,
                locality,
                lat,
                lng,
              },
            });
            return;
          }
        }
      } catch {
        // Fall through to Nominatim backup
      }
    }

    // OpenStreetMap Nominatim backup if Google Geocoding unavailable/quota-limited
    try {
      const osmUrl = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(
        lat
      )}&lon=${encodeURIComponent(lng)}&addressdetails=1`;
      const osmRes = await fetch(osmUrl, {
        headers: {
          'User-Agent': 'CivicSense-Municipal-App/1.0',
          Accept: 'application/json',
        },
      });
      if (osmRes.ok) {
        const osm = (await osmRes.json()) as {
          display_name?: string;
          address?: {
            road?: string;
            house_number?: string;
            suburb?: string;
            neighbourhood?: string;
            city_district?: string;
            city?: string;
            town?: string;
            village?: string;
          };
        };
        if (osm.display_name) {
          const a = osm.address || {};
          const street = [a.house_number, a.road].filter(Boolean).join(' ');
          const area = a.suburb || a.neighbourhood || a.city_district || a.city || a.town || a.village || '';
          const locality = a.city || a.town || a.village || a.city_district || '';
          res.json({
            ok: true,
            quotaExceeded,
            data: {
              provider: 'nominatim-osm',
              placeId: '',
              formattedAddress: osm.display_name,
              street,
              area,
              locality,
              lat,
              lng,
            },
          });
          return;
        }
      }
    } catch {
      // handled below
    }

    res.status(502).json({
      ok: false,
      quotaExceeded,
      errorCode: 'GEOCODE_UNAVAILABLE',
      error: 'Unable to resolve street address for these coordinates. Please enter the address manually.',
    });
  }));

  // 4. Forward Address Search Proxy (Problem 2)
  app.get('/api/geocode/search', wrapAsync(async (req: Request, res: Response) => {
    const q = String(req.query.q || '').trim();
    if (q.length < 3) {
      res.status(400).json({
        ok: false,
        errorCode: 'QUERY_TOO_SHORT',
        error: 'Enter at least 3 characters to search for a location.',
      });
      return;
    }

    const mapsKey = getMapsApiKey();
    let quotaExceeded = false;

    if (mapsKey) {
      try {
        const url = `https://geocode.googleapis.com/v4/geocode/address/${encodeURIComponent(q)}?languageCode=en`;
        const gRes = await fetch(url, {
          method: 'GET',
          headers: {
            'Content-Type': 'application/json',
            'X-Goog-Api-Key': mapsKey,
            'X-Goog-FieldMask':
              'results.placeId,results.formattedAddress,results.location,results.addressComponents',
            'X-Goog-Maps-Solution-ID': 'gmp_mcp_codeassist_v1_aistudio',
          },
        });

        if (gRes.status === 429) {
          quotaExceeded = true;
        } else if (gRes.ok) {
          const payload = (await gRes.json()) as {
            results?: Array<{
              placeId?: string;
              formattedAddress?: string;
              location?: { latitude?: number; longitude?: number };
              addressComponents?: Array<{ longText?: string; types?: string[] }>;
            }>;
          };
          const suggestions = (payload.results || [])
            .filter((r) => r.formattedAddress && r.location?.latitude !== undefined && r.location?.longitude !== undefined)
            .slice(0, 5)
            .map((r) => {
              const comps = r.addressComponents ?? [];
              const pick = (types: string[]) =>
                comps.find((c) => c.types?.some((t) => types.includes(t)))?.longText || '';
              return {
                placeId: r.placeId || '',
                formattedAddress: r.formattedAddress!,
                lat: r.location!.latitude!,
                lng: r.location!.longitude!,
                area: pick(['sublocality_level_1', 'sublocality', 'neighborhood']) || pick(['locality']),
                locality: pick(['locality', 'administrative_area_level_2']),
                street: [pick(['street_number']), pick(['route'])].filter(Boolean).join(' '),
              };
            });

          if (suggestions.length > 0) {
            res.json({ ok: true, data: suggestions, provider: 'google-geocoding-v4' });
            return;
          }
        }
      } catch {
        // Fall through to Nominatim
      }
    }

    try {
      const osmUrl = `https://nominatim.openstreetmap.org/search?format=jsonv2&q=${encodeURIComponent(
        q
      )}&addressdetails=1&limit=5`;
      const osmRes = await fetch(osmUrl, {
        headers: {
          'User-Agent': 'CivicSense-Municipal-App/1.0',
          Accept: 'application/json',
        },
      });
      if (osmRes.ok) {
        const items = (await osmRes.json()) as Array<{
          place_id?: number;
          display_name?: string;
          lat?: string;
          lon?: string;
          address?: {
            road?: string;
            suburb?: string;
            neighbourhood?: string;
            city?: string;
            town?: string;
            village?: string;
          };
        }>;
        const suggestions = items
          .filter((i) => i.display_name && i.lat && i.lon)
          .map((i) => ({
            placeId: String(i.place_id || ''),
            formattedAddress: i.display_name!,
            lat: Number(i.lat),
            lng: Number(i.lon),
            area: i.address?.suburb || i.address?.neighbourhood || i.address?.city || '',
            locality: i.address?.city || i.address?.town || i.address?.village || '',
            street: i.address?.road || '',
          }));
        res.json({ ok: true, quotaExceeded, data: suggestions, provider: 'nominatim-osm' });
        return;
      }
    } catch {
      // handled below
    }

    res.status(502).json({
      ok: false,
      quotaExceeded,
      errorCode: 'SEARCH_UNAVAILABLE',
      error: 'Address lookup service is unavailable right now. Please enter your address manually.',
    });
  }));

  // 5. Gemini AI Triage & Duplicate Detection (Section 9)
  app.post('/api/ai/analyze', wrapAsync(async (req: Request, res: Response) => {
    const {
      title,
      description,
      selectedCategory,
      area,
      lat,
      lng,
      imageBase64,
      imageMimeType,
      existingComplaints,
    } = req.body ?? {};

    if (typeof title !== 'string' || title.trim().length < 4) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_INPUT', error: 'Title must be at least 4 characters.' });
      return;
    }
    if (typeof description !== 'string' || description.trim().length < 10) {
      res.status(400).json({
        ok: false,
        errorCode: 'INVALID_INPUT',
        error: 'Description must be at least 10 characters for AI analysis.',
      });
      return;
    }

    const result = await analyzeComplaintWithGemini({
      title: title.trim(),
      description: description.trim(),
      selectedCategory: typeof selectedCategory === 'string' ? selectedCategory : 'Other Civic Issue',
      area: typeof area === 'string' ? area.trim() : undefined,
      lat: typeof lat === 'number' && Number.isFinite(lat) ? lat : undefined,
      lng: typeof lng === 'number' && Number.isFinite(lng) ? lng : undefined,
      imageBase64: typeof imageBase64 === 'string' ? imageBase64 : undefined,
      imageMimeType: typeof imageMimeType === 'string' ? imageMimeType : undefined,
      existingComplaints: Array.isArray(existingComplaints) ? existingComplaints.slice(0, 40) : undefined,
    });

    if (!result.ok) {
      res.status(result.errorCode === 'AI_KEY_MISSING' ? 503 : 502).json(result);
      return;
    }

    res.json({ ok: true, data: result.data });
  }));

  // 6. DBSCAN Clustering & Predictive Hotspot Summary (Section 9)
  app.post('/api/ai/cluster', (req: Request, res: Response) => {
    const { points, epsilonMeters } = req.body ?? {};
    if (!Array.isArray(points)) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_POINTS', error: 'Expected array of points.' });
      return;
    }

    const eps =
      typeof epsilonMeters === 'number' && epsilonMeters >= 50 && epsilonMeters <= 5000 ? epsilonMeters : 450;
    const { clusters, noiseIds } = runDbscanClustering(points, eps, 2);
    res.json({
      ok: true,
      data: {
        clusters,
        noiseCount: noiseIds.length,
        epsilonMeters: eps,
        totalGeotaggedPoints: points.length,
      },
    });
  });

  // 7. Complaint Submission Endpoint (Problem 3 - deterministic JSON + Firestore persistence)
  app.post('/api/complaints', wrapAsync(async (req: Request, res: Response) => {
    const authResult = await verifyBearerToken(req.headers.authorization);
    if (!authResult.ok) {
      res.status(authResult.status).json({
        ok: false,
        errorCode: 'UNAUTHORIZED',
        error: authResult.error,
      });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const category = typeof body.category === 'string' ? body.category.trim() : '';
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const description = typeof body.description === 'string' ? body.description.trim() : '';
    const rawLocation = body.location as Partial<ComplaintLocation> | undefined;
    const imageUrl = typeof body.imageUrl === 'string' ? body.imageUrl.trim() : undefined;
    const imageStorageProvider =
      typeof body.imageStorageProvider === 'string' ? body.imageStorageProvider.trim() : undefined;
    const isPublic = typeof body.isPublic === 'boolean' ? body.isPublic : true;
    const imageBase64 = typeof body.imageBase64 === 'string' ? body.imageBase64 : undefined;
    const imageMimeType = typeof body.imageMimeType === 'string' ? body.imageMimeType : undefined;
    const existingComplaints = Array.isArray(body.existingComplaints) ? body.existingComplaints : undefined;

    if (!CIVIC_CATEGORIES.includes(category as CivicCategory)) {
      res.status(400).json({
        ok: false,
        errorCode: 'INVALID_CATEGORY',
        error: 'Please select a valid civic issue category.',
      });
      return;
    }
    if (title.length < 4 || title.length > 160) {
      res.status(400).json({
        ok: false,
        errorCode: 'INVALID_TITLE',
        error: 'Complaint title must be between 4 and 160 characters.',
      });
      return;
    }
    if (description.length < 10 || description.length > 2500) {
      res.status(400).json({
        ok: false,
        errorCode: 'INVALID_DESCRIPTION',
        error: 'Complaint description must be between 10 and 2500 characters.',
      });
      return;
    }
    if (!rawLocation || typeof rawLocation.address !== 'string' || rawLocation.address.trim().length < 3) {
      res.status(400).json({
        ok: false,
        errorCode: 'INVALID_LOCATION',
        error: 'Please provide a valid address or select a location on the map.',
      });
      return;
    }

    const source: LocationSource = ALLOWED_SOURCES.has(rawLocation.source as LocationSource)
      ? (rawLocation.source as LocationSource)
      : 'manual';

    const cleanLocation: Record<string, unknown> = {
      address: rawLocation.address.trim().slice(0, 400),
      source,
    };
    if (typeof rawLocation.area === 'string' && rawLocation.area.trim()) {
      cleanLocation.area = rawLocation.area.trim().slice(0, 160);
    }
    if (typeof rawLocation.street === 'string' && rawLocation.street.trim()) {
      cleanLocation.street = rawLocation.street.trim().slice(0, 200);
    }
    if (typeof rawLocation.locality === 'string' && rawLocation.locality.trim()) {
      cleanLocation.locality = rawLocation.locality.trim().slice(0, 160);
    }
    if (typeof rawLocation.landmark === 'string' && rawLocation.landmark.trim()) {
      cleanLocation.landmark = rawLocation.landmark.trim().slice(0, 200);
    }
    if (typeof rawLocation.placeId === 'string' && rawLocation.placeId.trim()) {
      cleanLocation.placeId = rawLocation.placeId.trim().slice(0, 200);
    }
    if (
      typeof rawLocation.lat === 'number' &&
      Number.isFinite(rawLocation.lat) &&
      rawLocation.lat >= -90 &&
      rawLocation.lat <= 90 &&
      typeof rawLocation.lng === 'number' &&
      Number.isFinite(rawLocation.lng) &&
      rawLocation.lng >= -180 &&
      rawLocation.lng <= 180
    ) {
      cleanLocation.lat = Number(rawLocation.lat.toFixed(6));
      cleanLocation.lng = Number(rawLocation.lng.toFixed(6));
    }

    if (imageUrl && !/^(https:\/\/.+|\/api\/blob\/view\?pathname=.+)/i.test(imageUrl)) {
      res.status(400).json({
        ok: false,
        errorCode: 'INVALID_IMAGE_URL',
        error: 'Uploaded image reference must be a valid HTTPS cloud storage URL.',
      });
      return;
    }

    // Run real Gemini AI triage when configured; otherwise mark honestly as pending_config
    let priority: PriorityLevel = 'medium';
    let aiAnalysis: Record<string, unknown> = {
      status: 'pending_config',
      note: 'AI priority classification pending GEMINI_API_KEY configuration.',
    };

    const aiRes = await analyzeComplaintWithGemini({
      title,
      description,
      selectedCategory: category,
      area: (cleanLocation.area as string | undefined) || (cleanLocation.locality as string | undefined),
      lat: cleanLocation.lat as number | undefined,
      lng: cleanLocation.lng as number | undefined,
      imageBase64,
      imageMimeType,
      existingComplaints,
    });

    if (aiRes.ok) {
      priority = aiRes.data.recommendedPriority;
      aiAnalysis = { ...aiRes.data };
    } else if (aiRes.errorCode !== 'AI_KEY_MISSING') {
      aiAnalysis = {
        status: 'error',
        note: `AI triage unavailable at submission (${aiRes.error.slice(0, 180)}). Admin review recommended.`,
      };
    }

    const complaintId = generateComplaintId();
    const trackingId = generateTrackingId();
    const nowIso = new Date().toISOString();
    const reporterName =
      (authResult.decoded.name as string | undefined) ||
      (authResult.decoded.email ? authResult.decoded.email.split('@')[0] : 'Citizen');
    const reporterEmail = authResult.decoded.email || 'verified-user@civicsense.local';

    const initialTimeline = [
      {
        status: 'submitted',
        note: 'Complaint registered and queued for municipal verification.',
        timestamp: nowIso,
        actor: 'Citizen Portal',
      },
    ];

    const complaintDoc: Record<string, unknown> = {
      id: complaintId,
      trackingId,
      reporterUid: authResult.decoded.uid,
      reporterName: reporterName.slice(0, 120),
      reporterEmail: reporterEmail.slice(0, 200),
      category,
      title,
      description,
      location: cleanLocation,
      status: 'submitted',
      priority,
      isPublic,
      aiAnalysis,
      timeline: initialTimeline,
    };

    if (imageUrl) {
      complaintDoc.imageUrl = imageUrl.slice(0, 1000);
      if (imageStorageProvider) {
        complaintDoc.imageStorageProvider = imageStorageProvider.slice(0, 64);
      }
    }

    const areaSummary =
      (cleanLocation.area as string | undefined) ||
      (cleanLocation.locality as string | undefined) ||
      String(cleanLocation.address).slice(0, 80);

    const publicComplaintDoc: Record<string, unknown> = {
      trackingId,
      complaintId,
      reporterUid: authResult.decoded.uid,
      category,
      title,
      area: areaSummary.slice(0, 160),
      status: 'submitted',
      priority,
      isPublic,
      timeline: initialTimeline,
    };
    if (cleanLocation.locality) {
      publicComplaintDoc.locality = String(cleanLocation.locality).slice(0, 160);
    }
    if (typeof cleanLocation.lat === 'number' && typeof cleanLocation.lng === 'number') {
      publicComplaintDoc.lat = cleanLocation.lat;
      publicComplaintDoc.lng = cleanLocation.lng;
    }
    if (imageUrl && isPublic) {
      publicComplaintDoc.imageUrl = imageUrl.slice(0, 1000);
    }

    const commitRes = await commitComplaintPairToFirestore({
      idToken: authResult.token,
      complaintId,
      trackingId,
      complaintDoc,
      publicComplaintDoc,
    });

    if (!commitRes.ok) {
      res.status(commitRes.status).json({
        ok: false,
        errorCode: 'DATABASE_SAVE_FAILED',
        error: commitRes.error,
      });
      return;
    }

    res.status(201).json({
      ok: true,
      data: {
        complaintId,
        trackingId,
        status: 'submitted',
        priority,
        aiAnalysis,
        createdAt: nowIso,
      },
    });
  }));

  // Always return JSON for unmatched /api/* routes
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({
      ok: false,
      errorCode: 'NOT_FOUND',
      error: 'API route not found.',
    });
  });

  // Global JSON error handler (prevents Multer / body-parser HTML error pages)
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (!req.path.startsWith('/api')) {
      next(err);
      return;
    }
    if (err instanceof multer.MulterError) {
      const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
      res.status(status).json({
        ok: false,
        errorCode: err.code,
        error:
          err.code === 'LIMIT_FILE_SIZE'
            ? 'Image is too large (max 4 MB). Please compress or choose a smaller photo.'
            : err.message,
      });
      return;
    }
    const message = err instanceof Error ? err.message : 'Unexpected server error';
    res.status(500).json({
      ok: false,
      errorCode: 'INTERNAL_SERVER_ERROR',
      error: message,
    });
  });

  return app;
}
