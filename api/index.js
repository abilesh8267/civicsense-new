// server/apiApp.ts
import crypto2 from "crypto";
import express from "express";
import multer from "multer";

// src/types/civic.ts
var CIVIC_CATEGORIES = [
  "Roads & Potholes",
  "Streetlights & Power",
  "Water Supply & Leakage",
  "Drainage & Flooding",
  "Waste & Sanitation",
  "Traffic & Signals",
  "Parks & Public Spaces",
  "Public Safety & Hazards",
  "Other Civic Issue"
];

// server/ai/dbscan.ts
function haversineMeters(lat1, lng1, lat2, lng2) {
  const R = 6371e3;
  const toRad = (deg) => deg * Math.PI / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}
function cosineSimilarity(a, b) {
  if (!a.length || !b.length || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}
function runDbscanClustering(points, epsilonMeters = 450, minPts = 2) {
  const validPoints = points.filter(
    (p) => Number.isFinite(p.lat) && Number.isFinite(p.lng) && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180
  );
  const visited = /* @__PURE__ */ new Set();
  const clustered = /* @__PURE__ */ new Set();
  const noiseIds = [];
  const clusters = [];
  const regionQuery = (origin) => validPoints.filter((candidate) => haversineMeters(origin.lat, origin.lng, candidate.lat, candidate.lng) <= epsilonMeters);
  let clusterIndex = 1;
  for (const point of validPoints) {
    if (visited.has(point.id)) continue;
    visited.add(point.id);
    const neighbors = regionQuery(point);
    if (neighbors.length < minPts) {
      noiseIds.push(point.id);
      continue;
    }
    const clusterMembers = [point];
    clustered.add(point.id);
    const queue = [...neighbors];
    while (queue.length > 0) {
      const current = queue.shift();
      if (!visited.has(current.id)) {
        visited.add(current.id);
        const currentNeighbors = regionQuery(current);
        if (currentNeighbors.length >= minPts) {
          for (const n of currentNeighbors) {
            if (!queue.some((q) => q.id === n.id)) {
              queue.push(n);
            }
          }
        }
      }
      if (!clustered.has(current.id)) {
        clustered.add(current.id);
        clusterMembers.push(current);
      }
    }
    const centroidLat = clusterMembers.reduce((sum, m) => sum + m.lat, 0) / clusterMembers.length;
    const centroidLng = clusterMembers.reduce((sum, m) => sum + m.lng, 0) / clusterMembers.length;
    const maxDist = Math.max(
      ...clusterMembers.map((m) => haversineMeters(centroidLat, centroidLng, m.lat, m.lng)),
      50
    );
    const categories = Array.from(new Set(clusterMembers.map((m) => m.category)));
    const avgSeverity = clusterMembers.reduce((sum, m) => sum + (typeof m.severityScore === "number" ? m.severityScore : 50), 0) / clusterMembers.length;
    clusters.push({
      clusterId: `CL-${String(clusterIndex++).padStart(3, "0")}`,
      centroidLat: Number(centroidLat.toFixed(6)),
      centroidLng: Number(centroidLng.toFixed(6)),
      complaintIds: clusterMembers.map((m) => m.id),
      categories,
      avgSeverity: Math.round(avgSeverity),
      radiusMeters: Math.round(maxDist)
    });
  }
  return { clusters, noiseIds };
}

// server/ai/geminiService.ts
import { GoogleGenAI, Type } from "@google/genai";
function getGeminiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === "MY_GEMINI_API_KEY") {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build"
      }
    }
  });
}
function projectEmbeddingToCompactVector(values, targetDims = 48) {
  if (!values.length) return [];
  const bucketSize = Math.max(1, Math.floor(values.length / targetDims));
  const compact = [];
  for (let i = 0; i < targetDims; i++) {
    const start = i * bucketSize;
    const end = i === targetDims - 1 ? values.length : Math.min(values.length, start + bucketSize);
    if (start >= values.length) {
      compact.push(0);
      continue;
    }
    let sum = 0;
    for (let j = start; j < end; j++) {
      sum += values[j];
    }
    compact.push(Number((sum / (end - start)).toFixed(6)));
  }
  const norm = Math.sqrt(compact.reduce((acc, v) => acc + v * v, 0));
  if (norm === 0) return compact;
  return compact.map((v) => Number((v / norm).toFixed(6)));
}
async function analyzeComplaintWithGemini(input) {
  const ai = getGeminiClient();
  if (!ai) {
    return {
      ok: false,
      errorCode: "AI_KEY_MISSING",
      error: "GEMINI_API_KEY is not configured on the server. AI classification and embeddings are pending configuration."
    };
  }
  try {
    const parts = [];
    if (input.imageBase64 && input.imageMimeType) {
      parts.push({
        inlineData: {
          mimeType: input.imageMimeType,
          data: input.imageBase64
        }
      });
    }
    const promptText = [
      "You are the CivicSense municipal complaint triage engine.",
      "Analyze the citizen complaint text (and attached photo if provided).",
      `Available categories: ${CIVIC_CATEGORIES.join(", ")}.`,
      `Citizen selected category: ${input.selectedCategory}`,
      `Title: ${input.title}`,
      `Description: ${input.description}`,
      input.area ? `Area: ${input.area}` : "",
      "Return structured JSON with:",
      "- detectedCategory: best matching category from the list above.",
      "- recommendedPriority: one of low, medium, high, critical.",
      "- confidence: number between 0 and 1.",
      "- severityScore: integer 0 to 100 based on public safety risk, infrastructure impact, and urgency.",
      "- severityLabel: Low, Moderate, High, or Critical.",
      '- visionFindings: concise factual description of civic hazards visible in the photo (or "No image attached for visual inspection." if no image).',
      "- explainabilityReasons: 3 to 5 transparent SHAP/LIME-style feature attribution explanations citing exact phrases, safety hazards, or visual cues that drove the priority and severity score."
    ].filter(Boolean).join("\n");
    parts.push({ text: promptText });
    const [classificationResponse, embeddingResponse] = await Promise.all([
      ai.models.generateContent({
        model: "gemini-4-hydrogen",
        contents: { parts },
        config: {
          systemInstruction: "Classify municipal civic complaints objectively. Never fabricate visual details if no image is provided.",
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              detectedCategory: { type: Type.STRING },
              recommendedPriority: { type: Type.STRING },
              confidence: { type: Type.NUMBER },
              severityScore: { type: Type.INTEGER },
              severityLabel: { type: Type.STRING },
              visionFindings: { type: Type.STRING },
              explainabilityReasons: {
                type: Type.ARRAY,
                items: { type: Type.STRING }
              }
            },
            required: [
              "detectedCategory",
              "recommendedPriority",
              "confidence",
              "severityScore",
              "severityLabel",
              "visionFindings",
              "explainabilityReasons"
            ]
          }
        }
      }),
      ai.models.embedContent({
        model: "gemini-embedding-2",
        contents: `${input.selectedCategory}: ${input.title}. ${input.description} ${input.area ?? ""}`.trim()
      })
    ]);
    const rawText = (classificationResponse.text ?? "{}").trim();
    const parsed = JSON.parse(rawText);
    const validPriorities = ["low", "medium", "high", "critical"];
    const recommendedPriority = validPriorities.includes(parsed.recommendedPriority) ? parsed.recommendedPriority : "medium";
    const fullEmbedding = embeddingResponse.embeddings?.[0]?.values ?? [];
    const compactVector = projectEmbeddingToCompactVector(fullEmbedding, 48);
    const duplicateCandidates = [];
    if (compactVector.length > 0 && Array.isArray(input.existingComplaints)) {
      for (const existing of input.existingComplaints) {
        if (!Array.isArray(existing.embeddingVector) || existing.embeddingVector.length !== compactVector.length) {
          continue;
        }
        const sim = cosineSimilarity(compactVector, existing.embeddingVector);
        let distanceMeters;
        if (typeof input.lat === "number" && typeof input.lng === "number" && typeof existing.lat === "number" && typeof existing.lng === "number") {
          distanceMeters = Math.round(haversineMeters(input.lat, input.lng, existing.lat, existing.lng));
        }
        if (sim >= 0.72 || distanceMeters !== void 0 && distanceMeters <= 200 && sim >= 0.58) {
          duplicateCandidates.push({
            complaintId: existing.id,
            trackingId: existing.trackingId,
            title: existing.title,
            similarity: Number(sim.toFixed(3)),
            distanceMeters,
            status: existing.status
          });
        }
      }
      duplicateCandidates.sort((a, b) => b.similarity - a.similarity);
    }
    const severityScore = Math.max(0, Math.min(100, Math.round(Number(parsed.severityScore ?? 50))));
    const confidence = Math.max(0, Math.min(1, Number((parsed.confidence ?? 0.8).toFixed(2))));
    return {
      ok: true,
      data: {
        status: "completed",
        detectedCategory: parsed.detectedCategory || input.selectedCategory,
        recommendedPriority,
        confidence,
        severityScore,
        severityLabel: parsed.severityLabel || "Moderate",
        visionFindings: parsed.visionFindings || (input.imageBase64 ? "Visual inspection completed." : "No image attached for visual inspection."),
        explainabilityReasons: (parsed.explainabilityReasons ?? []).slice(0, 5),
        embeddingSummary: `48-dim normalized projection from gemini-embedding-2 (${fullEmbedding.length} raw dims)`,
        embeddingVector: compactVector,
        duplicateCandidates: duplicateCandidates.slice(0, 5),
        analyzedAt: (/* @__PURE__ */ new Date()).toISOString(),
        note: input.imageBase64 ? "NLP classification, Gemini multimodal hazard inspection, and semantic embeddings completed. Standalone custom YOLO weights are pending external model deployment." : "NLP classification and semantic embeddings completed via Gemini AI."
      }
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Gemini AI analysis failed";
    return {
      ok: false,
      errorCode: "AI_EXECUTION_ERROR",
      error: message
    };
  }
}

// server/auth/verifyFirebaseToken.ts
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { getApp, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
function readBundledConfig() {
  const candidates = [];
  try {
    if (typeof import.meta?.url === "string" && import.meta.url) {
      const currentDir = path.dirname(fileURLToPath(import.meta.url));
      candidates.push(
        path.resolve(currentDir, "../../firebase-applet-config.json"),
        path.resolve(currentDir, "../firebase-applet-config.json")
      );
    }
  } catch {
  }
  candidates.push(path.resolve(process.cwd(), "firebase-applet-config.json"));
  for (const configPath of candidates) {
    try {
      if (fs.existsSync(configPath)) {
        const parsed = JSON.parse(fs.readFileSync(configPath, "utf-8"));
        if (parsed && typeof parsed.projectId === "string") {
          return parsed;
        }
      }
    } catch {
    }
  }
  return null;
}
function loadFirebaseProjectId() {
  const parsed = readBundledConfig();
  if (parsed?.projectId && parsed.projectId !== "remixed-project-id") {
    return parsed.projectId;
  }
  return process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID || null;
}
function loadFirebaseConfigServer() {
  const parsed = readBundledConfig();
  if (parsed?.projectId && parsed.projectId !== "remixed-project-id") {
    return {
      projectId: parsed.projectId,
      firestoreDatabaseId: parsed.firestoreDatabaseId || "(default)"
    };
  }
  const envProjectId = process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID;
  if (envProjectId) {
    return {
      projectId: envProjectId,
      firestoreDatabaseId: process.env.FIREBASE_DATABASE_ID || "(default)"
    };
  }
  return null;
}
function getFirebaseAdminAuth() {
  const projectId = loadFirebaseProjectId();
  if (!projectId) {
    throw new Error("Firebase projectId is not configured.");
  }
  const app2 = getApps().length ? getApp() : initializeApp({ projectId });
  return getAuth(app2);
}
async function verifyBearerToken(authHeader) {
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return { ok: false, status: 401, error: "Authentication required. Please sign in with Google." };
  }
  const token = authHeader.slice("Bearer ".length).trim();
  if (!token) {
    return { ok: false, status: 401, error: "Empty authentication token." };
  }
  try {
    const auth = getFirebaseAdminAuth();
    const decoded = await auth.verifyIdToken(token);
    return { ok: true, token, decoded };
  } catch (err) {
    return {
      ok: false,
      status: 401,
      error: err instanceof Error ? `Invalid or expired session: ${err.message}` : "Invalid authentication session."
    };
  }
}

// server/firestoreRest.ts
function toFirestoreValue(val) {
  if (val === null || val === void 0) {
    return { nullValue: null };
  }
  if (typeof val === "string") {
    return { stringValue: val };
  }
  if (typeof val === "boolean") {
    return { booleanValue: val };
  }
  if (typeof val === "number") {
    if (Number.isInteger(val)) {
      return { integerValue: String(val) };
    }
    return { doubleValue: val };
  }
  if (Array.isArray(val)) {
    return {
      arrayValue: {
        values: val.filter((v) => v !== void 0).map((v) => toFirestoreValue(v))
      }
    };
  }
  if (typeof val === "object") {
    const fields = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== void 0) {
        fields[k] = toFirestoreValue(v);
      }
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}
function toFirestoreFields(obj) {
  const fields = {};
  for (const [key, val] of Object.entries(obj)) {
    if (val !== void 0) {
      fields[key] = toFirestoreValue(val);
    }
  }
  return fields;
}
async function commitComplaintPairToFirestore(params) {
  const cfg = loadFirebaseConfigServer();
  if (!cfg) {
    return { ok: false, status: 500, error: "Firebase project configuration is missing on the server." };
  }
  const dbPath = `projects/${cfg.projectId}/databases/${cfg.firestoreDatabaseId}/documents`;
  const commitUrl = `https://firestore.googleapis.com/v1/projects/${cfg.projectId}/databases/${cfg.firestoreDatabaseId}/documents:commit`;
  const complaintFields = { ...params.complaintDoc };
  delete complaintFields.createdAt;
  delete complaintFields.updatedAt;
  const publicFields = { ...params.publicComplaintDoc };
  delete publicFields.createdAt;
  delete publicFields.updatedAt;
  const body = {
    writes: [
      {
        update: {
          name: `${dbPath}/complaints/${params.complaintId}`,
          fields: toFirestoreFields(complaintFields)
        },
        currentDocument: { exists: false },
        updateTransforms: [
          { fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" },
          { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }
        ]
      },
      {
        update: {
          name: `${dbPath}/public_complaints/${params.trackingId}`,
          fields: toFirestoreFields(publicFields)
        },
        currentDocument: { exists: false },
        updateTransforms: [
          { fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" },
          { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }
        ]
      }
    ]
  };
  const res = await fetch(commitUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${params.idToken}`
    },
    body: JSON.stringify(body)
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    let message = `Database commit failed (${res.status}).`;
    try {
      const parsed = JSON.parse(errText);
      if (parsed.error?.message) {
        message = parsed.error.message;
      }
    } catch {
      if (errText) message = `${message} ${errText.slice(0, 200)}`;
    }
    return { ok: false, status: res.status === 403 ? 403 : 502, error: message };
  }
  return { ok: true };
}

// server/apiApp.ts
import { Readable } from "stream";

// server/storage/cloudStorage.ts
import crypto from "crypto";
import {
  BlobAccessError,
  BlobError,
  BlobFileTooLargeError,
  BlobServiceNotAvailable,
  BlobServiceRateLimited,
  BlobStoreNotFoundError,
  BlobStoreSuspendedError,
  get,
  put
} from "@vercel/blob";
var ALLOWED_MIME_TYPES = /* @__PURE__ */ new Set([
  "image/jpeg",
  "image/jpg",
  "image/pjpeg",
  "image/png",
  "image/webp",
  "application/octet-stream",
  ""
]);
var MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
function extractCleanEnv(name) {
  const raw = process.env[name];
  if (!raw) return null;
  const cleaned = raw.trim().replace(/^["']|["']$/g, "").trim();
  return cleaned.length > 0 ? cleaned : null;
}
function isNonPlaceholderSecret(val, minLength = 8) {
  if (!val || val.length < minLength) return false;
  return !/^(false|true|null|undefined|none|unset|dummy|test|placeholder|12345+|my_)/i.test(val);
}
function isValidVercelBlobTokenFormat(token) {
  if (!isNonPlaceholderSecret(token, 24)) {
    return false;
  }
  const parts = token.split("_");
  return parts.length >= 4 && parts[0] === "vercel" && parts[1] === "blob" && parts[3].length > 0;
}
function getCleanBlobToken() {
  const cleaned = extractCleanEnv("BLOB_READ_WRITE_TOKEN");
  if (!cleaned || !isValidVercelBlobTokenFormat(cleaned)) {
    return null;
  }
  return cleaned;
}
function hasVercelOidcBlobConfig() {
  return Boolean(extractCleanEnv("VERCEL_OIDC_TOKEN") && extractCleanEnv("BLOB_STORE_ID"));
}
function getCloudinaryConfig() {
  const cloudName = extractCleanEnv("CLOUDINARY_CLOUD_NAME");
  const apiKey = extractCleanEnv("CLOUDINARY_API_KEY");
  const apiSecret = extractCleanEnv("CLOUDINARY_API_SECRET");
  if (isNonPlaceholderSecret(cloudName, 3) && isNonPlaceholderSecret(apiKey, 8) && isNonPlaceholderSecret(apiSecret, 10)) {
    return { cloudName, apiKey, apiSecret };
  }
  return null;
}
function getSupabaseConfig() {
  const url = extractCleanEnv("SUPABASE_URL");
  const serviceKey = extractCleanEnv("SUPABASE_SERVICE_ROLE_KEY");
  const bucket = extractCleanEnv("SUPABASE_STORAGE_BUCKET") || "civicsense-images";
  if (url && /^https:\/\/.+/i.test(url) && isNonPlaceholderSecret(serviceKey, 20)) {
    return { url, serviceKey, bucket };
  }
  return null;
}
function getStorageStatus() {
  const rawBlobToken = extractCleanEnv("BLOB_READ_WRITE_TOKEN");
  if (getCleanBlobToken() || hasVercelOidcBlobConfig()) {
    return {
      configured: true,
      provider: "vercel-blob",
      supportedFormats: ["JPG", "JPEG", "PNG", "WebP"],
      maxFileSizeBytes: MAX_UPLOAD_BYTES,
      setupInstructions: "Vercel Blob storage is active."
    };
  }
  if (getCloudinaryConfig()) {
    return {
      configured: true,
      provider: "cloudinary",
      supportedFormats: ["JPG", "JPEG", "PNG", "WebP"],
      maxFileSizeBytes: MAX_UPLOAD_BYTES,
      setupInstructions: "Cloudinary persistent storage is active."
    };
  }
  if (getSupabaseConfig()) {
    return {
      configured: true,
      provider: "supabase",
      supportedFormats: ["JPG", "JPEG", "PNG", "WebP"],
      maxFileSizeBytes: MAX_UPLOAD_BYTES,
      setupInstructions: "Supabase Storage is active."
    };
  }
  return {
    configured: false,
    provider: null,
    supportedFormats: ["JPG", "JPEG", "PNG", "WebP"],
    maxFileSizeBytes: MAX_UPLOAD_BYTES,
    setupInstructions: rawBlobToken ? "BLOB_READ_WRITE_TOKEN is present in this environment, but its value is a placeholder/invalid token (expected vercel_blob_rw_<storeId>_... from Vercel Storage). Add your real Vercel Blob token in secrets or deploy to Vercel." : "Add BLOB_READ_WRITE_TOKEN (Vercel Blob), CLOUDINARY_CLOUD_NAME/CLOUDINARY_API_KEY/CLOUDINARY_API_SECRET, or SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY in environment secrets to enable persistent photo uploads."
  };
}
function validateImageBuffer(buffer, declaredMime) {
  if (!buffer || buffer.length === 0) {
    return { valid: false, error: "Uploaded file is empty." };
  }
  if (buffer.length > MAX_UPLOAD_BYTES) {
    return {
      valid: false,
      error: `Image exceeds the ${(MAX_UPLOAD_BYTES / (1024 * 1024)).toFixed(0)} MB upload limit after compression.`
    };
  }
  const normalizedDeclared = (declaredMime || "").split(";")[0].trim().toLowerCase();
  if (!ALLOWED_MIME_TYPES.has(normalizedDeclared)) {
    return { valid: false, error: "Unsupported file type. Please upload JPG, JPEG, PNG, or WebP." };
  }
  const isJpeg = buffer.length >= 3 && buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255;
  const isPng = buffer.length >= 8 && buffer[0] === 137 && buffer[1] === 80 && buffer[2] === 78 && buffer[3] === 71;
  const isWebp = buffer.length >= 12 && buffer.subarray(0, 4).toString("ascii") === "RIFF" && buffer.subarray(8, 12).toString("ascii") === "WEBP";
  if (isJpeg) return { valid: true, normalizedMime: "image/jpeg", ext: "jpg" };
  if (isPng) return { valid: true, normalizedMime: "image/png", ext: "png" };
  if (isWebp) return { valid: true, normalizedMime: "image/webp", ext: "webp" };
  return { valid: false, error: "File contents do not match a valid JPG, PNG, or WebP image." };
}
async function fetchPrivateVercelBlob(pathname) {
  const blobToken = getCleanBlobToken();
  if (!blobToken && !hasVercelOidcBlobConfig()) {
    return null;
  }
  return get(pathname, {
    access: "private",
    ...blobToken ? { token: blobToken } : {}
  });
}
async function uploadToPersistentCloudStorage(buffer, mimeType, ext, userId) {
  const safeUid = userId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32) || "citizen";
  const uniqueName = `civicsense/${safeUid}/${Date.now()}-${crypto.randomBytes(6).toString("hex")}.${ext}`;
  const blobToken = getCleanBlobToken();
  if (blobToken || hasVercelOidcBlobConfig()) {
    const preferPrivate = extractCleanEnv("BLOB_ACCESS")?.toLowerCase() === "private" || extractCleanEnv("VERCEL_BLOB_ACCESS")?.toLowerCase() === "private";
    const uploadVercelBlobWithAccess = async (access) => {
      const result = await put(uniqueName, buffer, {
        access,
        contentType: mimeType,
        addRandomSuffix: false,
        ...blobToken ? { token: blobToken } : {}
      });
      if (!result?.url) {
        return {
          ok: false,
          status: 502,
          errorCode: "VERCEL_BLOB_INVALID_RESPONSE",
          error: "Vercel Blob did not return a persistent URL."
        };
      }
      const key = result.pathname || uniqueName;
      return {
        ok: true,
        data: {
          url: access === "private" ? `/api/blob/view?pathname=${encodeURIComponent(key)}` : result.url,
          storageKey: key,
          provider: "vercel-blob",
          sizeBytes: buffer.length,
          mimeType
        }
      };
    };
    try {
      return await uploadVercelBlobWithAccess(preferPrivate ? "private" : "public");
    } catch (err) {
      const rawMessage = err instanceof Error ? err.message : String(err);
      if (!preferPrivate && /private\s*store|cannot\s+use\s+public\s+access|public\s+access\s+(is\s+)?not\s+allowed/i.test(rawMessage)) {
        try {
          return await uploadVercelBlobWithAccess("private");
        } catch (privateErr) {
          const privMsg = privateErr instanceof Error ? privateErr.message : "Private Vercel Blob upload failed.";
          return {
            ok: false,
            status: 502,
            errorCode: "VERCEL_BLOB_PRIVATE_ERROR",
            error: privMsg.slice(0, 220)
          };
        }
      }
      if (err instanceof BlobAccessError) {
        return {
          ok: false,
          status: 502,
          errorCode: "VERCEL_BLOB_ACCESS_ERROR",
          error: "Vercel Blob rejected the upload token. Verify BLOB_READ_WRITE_TOKEN is valid for this store."
        };
      }
      if (err instanceof BlobStoreNotFoundError) {
        return {
          ok: false,
          status: 502,
          errorCode: "VERCEL_BLOB_STORE_NOT_FOUND",
          error: "Connected Vercel Blob store was not found. Reconnect civicsense-blob in Vercel Storage settings."
        };
      }
      if (err instanceof BlobStoreSuspendedError) {
        return {
          ok: false,
          status: 502,
          errorCode: "VERCEL_BLOB_STORE_SUSPENDED",
          error: "Vercel Blob store is currently suspended."
        };
      }
      if (err instanceof BlobServiceRateLimited) {
        return {
          ok: false,
          status: 429,
          errorCode: "VERCEL_BLOB_RATE_LIMITED",
          error: "Storage service is temporarily rate limited. Please retry in a moment."
        };
      }
      if (err instanceof BlobFileTooLargeError) {
        return {
          ok: false,
          status: 413,
          errorCode: "VERCEL_BLOB_FILE_TOO_LARGE",
          error: rawMessage.slice(0, 220)
        };
      }
      if (err instanceof BlobServiceNotAvailable) {
        return {
          ok: false,
          status: 503,
          errorCode: "VERCEL_BLOB_UNAVAILABLE",
          error: "Vercel Blob service is temporarily unavailable. Please retry."
        };
      }
      return {
        ok: false,
        status: 502,
        errorCode: err instanceof BlobError ? "VERCEL_BLOB_ERROR" : "STORAGE_UPLOAD_ERROR",
        error: rawMessage ? rawMessage.slice(0, 220) : "Vercel Blob upload failed. Please retry."
      };
    }
  }
  const cloudinary = getCloudinaryConfig();
  if (cloudinary) {
    try {
      const timestamp = Math.floor(Date.now() / 1e3);
      const folder = `civicsense/${safeUid}`;
      const signaturePayload = `folder=${folder}&timestamp=${timestamp}${cloudinary.apiSecret}`;
      const signature = crypto.createHash("sha1").update(signaturePayload).digest("hex");
      const form = new FormData();
      form.append("file", new Blob([new Uint8Array(buffer)], { type: mimeType }), `evidence.${ext}`);
      form.append("api_key", cloudinary.apiKey);
      form.append("timestamp", String(timestamp));
      form.append("folder", folder);
      form.append("signature", signature);
      const res = await fetch(
        `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudinary.cloudName)}/image/upload`,
        {
          method: "POST",
          body: form
        }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.secure_url) {
        return {
          ok: false,
          status: 502,
          errorCode: "CLOUDINARY_ERROR",
          error: json.error?.message || `Cloudinary upload failed (${res.status}).`
        };
      }
      return {
        ok: true,
        data: {
          url: json.secure_url,
          storageKey: json.public_id || uniqueName,
          provider: "cloudinary",
          sizeBytes: buffer.length,
          mimeType
        }
      };
    } catch (err) {
      return {
        ok: false,
        status: 502,
        errorCode: "CLOUDINARY_ERROR",
        error: err instanceof Error ? err.message.slice(0, 220) : "Cloudinary upload failed."
      };
    }
  }
  const supabase = getSupabaseConfig();
  if (supabase) {
    try {
      const cleanBase = supabase.url.replace(/\/+$/, "");
      const uploadUrl = `${cleanBase}/storage/v1/object/${encodeURIComponent(supabase.bucket)}/${uniqueName}`;
      const res = await fetch(uploadUrl, {
        method: "POST",
        headers: {
          apikey: supabase.serviceKey,
          Authorization: `Bearer ${supabase.serviceKey}`,
          "Content-Type": mimeType,
          "x-upsert": "false"
        },
        body: new Uint8Array(buffer)
      });
      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        return {
          ok: false,
          status: 502,
          errorCode: "SUPABASE_STORAGE_ERROR",
          error: `Supabase Storage upload failed (${res.status}). ${detail.slice(0, 200)}`.trim()
        };
      }
      const publicUrl = `${cleanBase}/storage/v1/object/public/${encodeURIComponent(supabase.bucket)}/${uniqueName}`;
      return {
        ok: true,
        data: {
          url: publicUrl,
          storageKey: uniqueName,
          provider: "supabase",
          sizeBytes: buffer.length,
          mimeType
        }
      };
    } catch (err) {
      return {
        ok: false,
        status: 502,
        errorCode: "SUPABASE_STORAGE_ERROR",
        error: err instanceof Error ? err.message.slice(0, 220) : "Supabase Storage upload failed."
      };
    }
  }
  return {
    ok: false,
    status: 503,
    errorCode: "STORAGE_NOT_CONFIGURED",
    error: getStorageStatus().setupInstructions
  };
}

// server/apiApp.ts
var ALLOWED_SOURCES = /* @__PURE__ */ new Set(["gps", "map", "manual", "search"]);
function wrapAsync(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}
function getMapsApiKey() {
  return process.env.GOOGLE_MAPS_API_KEY || process.env.VITE_GOOGLE_MAPS_API_KEY;
}
function generateTrackingId() {
  const year = (/* @__PURE__ */ new Date()).getFullYear();
  const suffix = crypto2.randomBytes(3).toString("hex").toUpperCase();
  return `CS-${year}-${suffix}`;
}
function generateComplaintId() {
  return `cmp_${Date.now().toString(36)}_${crypto2.randomBytes(4).toString("hex")}`;
}
function createApiApp() {
  const app2 = express();
  app2.set("trust proxy", 1);
  app2.use((_req, res, next) => {
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin-allow-popups");
    next();
  });
  app2.use((req, _res, next) => {
    if (req.readableEnded && Object.prototype.hasOwnProperty.call(req, "body") && req.body !== void 0) {
      req._body = true;
    }
    next();
  });
  app2.use(express.json({ limit: "5mb" }));
  app2.use(express.urlencoded({ extended: true, limit: "5mb" }));
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: 4 * 1024 * 1024,
      // 4 MB limit compatible with Vercel serverless functions
      files: 1
    }
  });
  app2.get("/api/health", (_req, res) => {
    const storage = getStorageStatus();
    const hasGemini = Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== "MY_GEMINI_API_KEY");
    const hasMaps = Boolean(getMapsApiKey());
    res.json({
      ok: true,
      data: {
        service: "civicsense-api",
        timestamp: (/* @__PURE__ */ new Date()).toISOString(),
        storage,
        ai: {
          configured: hasGemini,
          models: hasGemini ? ["gemini-4-hydrogen", "gemini-embedding-2"] : []
        },
        geocoding: {
          googleMapsConfigured: hasMaps,
          fallbackProvider: "openstreetmap-nominatim"
        }
      }
    });
  });
  app2.get("/api/upload/status", (_req, res) => {
    res.json({
      ok: true,
      data: getStorageStatus()
    });
  });
  const requireAuthHeaderSync = (req, res, next) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ") || !authHeader.slice("Bearer ".length).trim()) {
      res.status(401).json({
        ok: false,
        errorCode: "UNAUTHORIZED",
        error: "Authentication required. Please sign in with Google."
      });
      return;
    }
    next();
  };
  const handleImageUpload = wrapAsync(async (req, res) => {
    const authResult = await verifyBearerToken(req.headers.authorization);
    if (!authResult.ok) {
      res.status(authResult.status).json({
        ok: false,
        errorCode: "UNAUTHORIZED",
        error: authResult.error
      });
      return;
    }
    if (!req.file) {
      res.status(400).json({
        ok: false,
        errorCode: "NO_FILE",
        error: "No image file received. Please select a JPG, PNG, or WebP photo."
      });
      return;
    }
    const validation = validateImageBuffer(req.file.buffer, req.file.mimetype);
    if (!validation.valid) {
      res.status(400).json({
        ok: false,
        errorCode: "INVALID_IMAGE",
        error: validation.error
      });
      return;
    }
    const storageResult = await uploadToPersistentCloudStorage(
      req.file.buffer,
      validation.normalizedMime,
      validation.ext,
      authResult.decoded.uid
    );
    if (!storageResult.ok) {
      res.status(storageResult.status).json({
        ok: false,
        errorCode: storageResult.errorCode,
        error: storageResult.error
      });
      return;
    }
    res.status(200).json({
      ok: true,
      data: storageResult.data
    });
  });
  app2.post("/api/upload", requireAuthHeaderSync, upload.single("image"), handleImageUpload);
  app2.post("/api/uploads/image", requireAuthHeaderSync, upload.single("image"), handleImageUpload);
  app2.get(
    "/api/blob/view",
    wrapAsync(async (req, res) => {
      const pathname = typeof req.query.pathname === "string" ? req.query.pathname.trim() : "";
      if (!pathname || !pathname.startsWith("civicsense/") || pathname.includes("..")) {
        res.status(400).json({
          ok: false,
          errorCode: "INVALID_BLOB_PATH",
          error: "Invalid image path."
        });
        return;
      }
      const blobRes = await fetchPrivateVercelBlob(pathname);
      if (!blobRes) {
        res.status(404).json({
          ok: false,
          errorCode: "BLOB_NOT_FOUND",
          error: "Image not found."
        });
        return;
      }
      res.setHeader("Content-Type", blobRes.blob.contentType || "image/jpeg");
      res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      if (!blobRes.stream) {
        res.status(304).end();
        return;
      }
      const nodeStream = Readable.fromWeb(blobRes.stream);
      nodeStream.on("error", () => {
        if (!res.headersSent) {
          res.status(502).end();
        }
      });
      nodeStream.pipe(res);
    })
  );
  app2.get("/api/geocode/reverse", wrapAsync(async (req, res) => {
    const lat = Number(req.query.lat);
    const lng = Number(req.query.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      res.status(400).json({
        ok: false,
        errorCode: "INVALID_COORDINATES",
        error: "Valid latitude and longitude coordinates are required."
      });
      return;
    }
    const mapsKey = getMapsApiKey();
    let quotaExceeded = false;
    if (mapsKey) {
      try {
        const url = new URL("https://geocode.googleapis.com/v4/geocode/location");
        url.searchParams.append("location.latitude", String(lat));
        url.searchParams.append("location.longitude", String(lng));
        url.searchParams.append("languageCode", "en");
        const gRes = await fetch(url.toString(), {
          method: "GET",
          headers: {
            "Content-Type": "application/json",
            "X-Goog-Api-Key": mapsKey,
            "X-Goog-FieldMask": "results.placeId,results.formattedAddress,results.addressComponents",
            "X-Goog-Maps-Solution-ID": "gmp_mcp_codeassist_v1_aistudio"
          }
        });
        if (gRes.status === 429) {
          quotaExceeded = true;
        } else if (gRes.ok) {
          const payload = await gRes.json();
          const first = payload.results?.[0];
          if (first?.formattedAddress) {
            const comps = first.addressComponents ?? [];
            const pick = (types) => comps.find((c) => c.types?.some((t) => types.includes(t)))?.longText || "";
            const streetNum = pick(["street_number"]);
            const route = pick(["route"]);
            const street = [streetNum, route].filter(Boolean).join(" ");
            const area = pick(["sublocality_level_1", "sublocality", "neighborhood"]) || pick(["locality"]);
            const locality = pick(["locality", "administrative_area_level_2"]);
            res.json({
              ok: true,
              data: {
                provider: "google-geocoding-v4",
                placeId: first.placeId || "",
                formattedAddress: first.formattedAddress,
                street,
                area: area || locality,
                locality,
                lat,
                lng
              }
            });
            return;
          }
        }
      } catch {
      }
    }
    try {
      const osmUrl = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(
        lat
      )}&lon=${encodeURIComponent(lng)}&addressdetails=1`;
      const osmRes = await fetch(osmUrl, {
        headers: {
          "User-Agent": "CivicSense-Municipal-App/1.0",
          Accept: "application/json"
        }
      });
      if (osmRes.ok) {
        const osm = await osmRes.json();
        if (osm.display_name) {
          const a = osm.address || {};
          const street = [a.house_number, a.road].filter(Boolean).join(" ");
          const area = a.suburb || a.neighbourhood || a.city_district || a.city || a.town || a.village || "";
          const locality = a.city || a.town || a.village || a.city_district || "";
          res.json({
            ok: true,
            quotaExceeded,
            data: {
              provider: "nominatim-osm",
              placeId: "",
              formattedAddress: osm.display_name,
              street,
              area,
              locality,
              lat,
              lng
            }
          });
          return;
        }
      }
    } catch {
    }
    res.status(502).json({
      ok: false,
      quotaExceeded,
      errorCode: "GEOCODE_UNAVAILABLE",
      error: "Unable to resolve street address for these coordinates. Please enter the address manually."
    });
  }));
  app2.get("/api/geocode/search", wrapAsync(async (req, res) => {
    const q = String(req.query.q || "").trim();
    if (q.length < 3) {
      res.status(400).json({
        ok: false,
        errorCode: "QUERY_TOO_SHORT",
        error: "Enter at least 3 characters to search for a location."
      });
      return;
    }
    const mapsKey = getMapsApiKey();
    let quotaExceeded = false;
    if (mapsKey) {
      try {
        const url = `https://geocode.googleapis.com/v4/geocode/address/${encodeURIComponent(q)}?languageCode=en`;
        const gRes = await fetch(url, {
          method: "GET",
          headers: {
            "Content-Type": "application/json",
            "X-Goog-Api-Key": mapsKey,
            "X-Goog-FieldMask": "results.placeId,results.formattedAddress,results.location,results.addressComponents",
            "X-Goog-Maps-Solution-ID": "gmp_mcp_codeassist_v1_aistudio"
          }
        });
        if (gRes.status === 429) {
          quotaExceeded = true;
        } else if (gRes.ok) {
          const payload = await gRes.json();
          const suggestions = (payload.results || []).filter((r) => r.formattedAddress && r.location?.latitude !== void 0 && r.location?.longitude !== void 0).slice(0, 5).map((r) => {
            const comps = r.addressComponents ?? [];
            const pick = (types) => comps.find((c) => c.types?.some((t) => types.includes(t)))?.longText || "";
            return {
              placeId: r.placeId || "",
              formattedAddress: r.formattedAddress,
              lat: r.location.latitude,
              lng: r.location.longitude,
              area: pick(["sublocality_level_1", "sublocality", "neighborhood"]) || pick(["locality"]),
              locality: pick(["locality", "administrative_area_level_2"]),
              street: [pick(["street_number"]), pick(["route"])].filter(Boolean).join(" ")
            };
          });
          if (suggestions.length > 0) {
            res.json({ ok: true, data: suggestions, provider: "google-geocoding-v4" });
            return;
          }
        }
      } catch {
      }
    }
    try {
      const osmUrl = `https://nominatim.openstreetmap.org/search?format=jsonv2&q=${encodeURIComponent(
        q
      )}&addressdetails=1&limit=5`;
      const osmRes = await fetch(osmUrl, {
        headers: {
          "User-Agent": "CivicSense-Municipal-App/1.0",
          Accept: "application/json"
        }
      });
      if (osmRes.ok) {
        const items = await osmRes.json();
        const suggestions = items.filter((i) => i.display_name && i.lat && i.lon).map((i) => ({
          placeId: String(i.place_id || ""),
          formattedAddress: i.display_name,
          lat: Number(i.lat),
          lng: Number(i.lon),
          area: i.address?.suburb || i.address?.neighbourhood || i.address?.city || "",
          locality: i.address?.city || i.address?.town || i.address?.village || "",
          street: i.address?.road || ""
        }));
        res.json({ ok: true, quotaExceeded, data: suggestions, provider: "nominatim-osm" });
        return;
      }
    } catch {
    }
    res.status(502).json({
      ok: false,
      quotaExceeded,
      errorCode: "SEARCH_UNAVAILABLE",
      error: "Address lookup service is unavailable right now. Please enter your address manually."
    });
  }));
  app2.post("/api/ai/analyze", wrapAsync(async (req, res) => {
    const {
      title,
      description,
      selectedCategory,
      area,
      lat,
      lng,
      imageBase64,
      imageMimeType,
      existingComplaints
    } = req.body ?? {};
    if (typeof title !== "string" || title.trim().length < 4) {
      res.status(400).json({ ok: false, errorCode: "INVALID_INPUT", error: "Title must be at least 4 characters." });
      return;
    }
    if (typeof description !== "string" || description.trim().length < 10) {
      res.status(400).json({
        ok: false,
        errorCode: "INVALID_INPUT",
        error: "Description must be at least 10 characters for AI analysis."
      });
      return;
    }
    const result = await analyzeComplaintWithGemini({
      title: title.trim(),
      description: description.trim(),
      selectedCategory: typeof selectedCategory === "string" ? selectedCategory : "Other Civic Issue",
      area: typeof area === "string" ? area.trim() : void 0,
      lat: typeof lat === "number" && Number.isFinite(lat) ? lat : void 0,
      lng: typeof lng === "number" && Number.isFinite(lng) ? lng : void 0,
      imageBase64: typeof imageBase64 === "string" ? imageBase64 : void 0,
      imageMimeType: typeof imageMimeType === "string" ? imageMimeType : void 0,
      existingComplaints: Array.isArray(existingComplaints) ? existingComplaints.slice(0, 40) : void 0
    });
    if (!result.ok) {
      res.status(result.errorCode === "AI_KEY_MISSING" ? 503 : 502).json(result);
      return;
    }
    res.json({ ok: true, data: result.data });
  }));
  app2.post("/api/ai/cluster", (req, res) => {
    const { points, epsilonMeters } = req.body ?? {};
    if (!Array.isArray(points)) {
      res.status(400).json({ ok: false, errorCode: "INVALID_POINTS", error: "Expected array of points." });
      return;
    }
    const eps = typeof epsilonMeters === "number" && epsilonMeters >= 50 && epsilonMeters <= 5e3 ? epsilonMeters : 450;
    const { clusters, noiseIds } = runDbscanClustering(points, eps, 2);
    res.json({
      ok: true,
      data: {
        clusters,
        noiseCount: noiseIds.length,
        epsilonMeters: eps,
        totalGeotaggedPoints: points.length
      }
    });
  });
  app2.post("/api/complaints", wrapAsync(async (req, res) => {
    const authResult = await verifyBearerToken(req.headers.authorization);
    if (!authResult.ok) {
      res.status(authResult.status).json({
        ok: false,
        errorCode: "UNAUTHORIZED",
        error: authResult.error
      });
      return;
    }
    const body = req.body ?? {};
    const category = typeof body.category === "string" ? body.category.trim() : "";
    const title = typeof body.title === "string" ? body.title.trim() : "";
    const description = typeof body.description === "string" ? body.description.trim() : "";
    const rawLocation = body.location;
    const imageUrl = typeof body.imageUrl === "string" ? body.imageUrl.trim() : void 0;
    const imageStorageProvider = typeof body.imageStorageProvider === "string" ? body.imageStorageProvider.trim() : void 0;
    const isPublic = typeof body.isPublic === "boolean" ? body.isPublic : true;
    const imageBase64 = typeof body.imageBase64 === "string" ? body.imageBase64 : void 0;
    const imageMimeType = typeof body.imageMimeType === "string" ? body.imageMimeType : void 0;
    const existingComplaints = Array.isArray(body.existingComplaints) ? body.existingComplaints : void 0;
    if (!CIVIC_CATEGORIES.includes(category)) {
      res.status(400).json({
        ok: false,
        errorCode: "INVALID_CATEGORY",
        error: "Please select a valid civic issue category."
      });
      return;
    }
    if (title.length < 4 || title.length > 160) {
      res.status(400).json({
        ok: false,
        errorCode: "INVALID_TITLE",
        error: "Complaint title must be between 4 and 160 characters."
      });
      return;
    }
    if (description.length < 10 || description.length > 2500) {
      res.status(400).json({
        ok: false,
        errorCode: "INVALID_DESCRIPTION",
        error: "Complaint description must be between 10 and 2500 characters."
      });
      return;
    }
    if (!rawLocation || typeof rawLocation.address !== "string" || rawLocation.address.trim().length < 3) {
      res.status(400).json({
        ok: false,
        errorCode: "INVALID_LOCATION",
        error: "Please provide a valid address or select a location on the map."
      });
      return;
    }
    const source = ALLOWED_SOURCES.has(rawLocation.source) ? rawLocation.source : "manual";
    const cleanLocation = {
      address: rawLocation.address.trim().slice(0, 400),
      source
    };
    if (typeof rawLocation.area === "string" && rawLocation.area.trim()) {
      cleanLocation.area = rawLocation.area.trim().slice(0, 160);
    }
    if (typeof rawLocation.street === "string" && rawLocation.street.trim()) {
      cleanLocation.street = rawLocation.street.trim().slice(0, 200);
    }
    if (typeof rawLocation.locality === "string" && rawLocation.locality.trim()) {
      cleanLocation.locality = rawLocation.locality.trim().slice(0, 160);
    }
    if (typeof rawLocation.landmark === "string" && rawLocation.landmark.trim()) {
      cleanLocation.landmark = rawLocation.landmark.trim().slice(0, 200);
    }
    if (typeof rawLocation.placeId === "string" && rawLocation.placeId.trim()) {
      cleanLocation.placeId = rawLocation.placeId.trim().slice(0, 200);
    }
    if (typeof rawLocation.lat === "number" && Number.isFinite(rawLocation.lat) && rawLocation.lat >= -90 && rawLocation.lat <= 90 && typeof rawLocation.lng === "number" && Number.isFinite(rawLocation.lng) && rawLocation.lng >= -180 && rawLocation.lng <= 180) {
      cleanLocation.lat = Number(rawLocation.lat.toFixed(6));
      cleanLocation.lng = Number(rawLocation.lng.toFixed(6));
    }
    if (imageUrl && !/^(https:\/\/.+|\/api\/blob\/view\?pathname=.+)/i.test(imageUrl)) {
      res.status(400).json({
        ok: false,
        errorCode: "INVALID_IMAGE_URL",
        error: "Uploaded image reference must be a valid HTTPS cloud storage URL."
      });
      return;
    }
    let priority = "medium";
    let aiAnalysis = {
      status: "pending_config",
      note: "AI priority classification pending GEMINI_API_KEY configuration."
    };
    const aiRes = await analyzeComplaintWithGemini({
      title,
      description,
      selectedCategory: category,
      area: cleanLocation.area || cleanLocation.locality,
      lat: cleanLocation.lat,
      lng: cleanLocation.lng,
      imageBase64,
      imageMimeType,
      existingComplaints
    });
    if (aiRes.ok) {
      priority = aiRes.data.recommendedPriority;
      aiAnalysis = { ...aiRes.data };
    } else if (aiRes.errorCode !== "AI_KEY_MISSING") {
      aiAnalysis = {
        status: "error",
        note: `AI triage unavailable at submission (${aiRes.error.slice(0, 180)}). Admin review recommended.`
      };
    }
    const complaintId = generateComplaintId();
    const trackingId = generateTrackingId();
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    const reporterName = authResult.decoded.name || (authResult.decoded.email ? authResult.decoded.email.split("@")[0] : "Citizen");
    const reporterEmail = authResult.decoded.email || "verified-user@civicsense.local";
    const initialTimeline = [
      {
        status: "submitted",
        note: "Complaint registered and queued for municipal verification.",
        timestamp: nowIso,
        actor: "Citizen Portal"
      }
    ];
    const complaintDoc = {
      id: complaintId,
      trackingId,
      reporterUid: authResult.decoded.uid,
      reporterName: reporterName.slice(0, 120),
      reporterEmail: reporterEmail.slice(0, 200),
      category,
      title,
      description,
      location: cleanLocation,
      status: "submitted",
      priority,
      isPublic,
      aiAnalysis,
      timeline: initialTimeline
    };
    if (imageUrl) {
      complaintDoc.imageUrl = imageUrl.slice(0, 1e3);
      if (imageStorageProvider) {
        complaintDoc.imageStorageProvider = imageStorageProvider.slice(0, 64);
      }
    }
    const areaSummary = cleanLocation.area || cleanLocation.locality || String(cleanLocation.address).slice(0, 80);
    const publicComplaintDoc = {
      trackingId,
      complaintId,
      reporterUid: authResult.decoded.uid,
      category,
      title,
      area: areaSummary.slice(0, 160),
      status: "submitted",
      priority,
      isPublic,
      timeline: initialTimeline
    };
    if (cleanLocation.locality) {
      publicComplaintDoc.locality = String(cleanLocation.locality).slice(0, 160);
    }
    if (typeof cleanLocation.lat === "number" && typeof cleanLocation.lng === "number") {
      publicComplaintDoc.lat = cleanLocation.lat;
      publicComplaintDoc.lng = cleanLocation.lng;
    }
    if (imageUrl && isPublic) {
      publicComplaintDoc.imageUrl = imageUrl.slice(0, 1e3);
    }
    const commitRes = await commitComplaintPairToFirestore({
      idToken: authResult.token,
      complaintId,
      trackingId,
      complaintDoc,
      publicComplaintDoc
    });
    if (!commitRes.ok) {
      res.status(commitRes.status).json({
        ok: false,
        errorCode: "DATABASE_SAVE_FAILED",
        error: commitRes.error
      });
      return;
    }
    res.status(201).json({
      ok: true,
      data: {
        complaintId,
        trackingId,
        status: "submitted",
        priority,
        aiAnalysis,
        createdAt: nowIso
      }
    });
  }));
  app2.use("/api", (_req, res) => {
    res.status(404).json({
      ok: false,
      errorCode: "NOT_FOUND",
      error: "API route not found."
    });
  });
  app2.use((err, req, res, next) => {
    if (!req.path.startsWith("/api")) {
      next(err);
      return;
    }
    if (err instanceof multer.MulterError) {
      const status = err.code === "LIMIT_FILE_SIZE" ? 413 : 400;
      res.status(status).json({
        ok: false,
        errorCode: err.code,
        error: err.code === "LIMIT_FILE_SIZE" ? "Image is too large (max 4 MB). Please compress or choose a smaller photo." : err.message
      });
      return;
    }
    const message = err instanceof Error ? err.message : "Unexpected server error";
    res.status(500).json({
      ok: false,
      errorCode: "INTERNAL_SERVER_ERROR",
      error: message
    });
  });
  return app2;
}

// server/vercelHandler.ts
var app = createApiApp();
function handler(req, res) {
  try {
    return app(req, res);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unexpected serverless handler failure.";
    if (!res.headersSent) {
      res.status(500).json({
        ok: false,
        errorCode: "SERVERLESS_HANDLER_ERROR",
        error: message
      });
    }
  }
}
export {
  handler as default
};
