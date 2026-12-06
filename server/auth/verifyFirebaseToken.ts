import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';

function readBundledConfig(): { projectId?: string; firestoreDatabaseId?: string } | null {
  const candidates: string[] = [];
  try {
    if (typeof import.meta?.url === 'string' && import.meta.url) {
      const currentDir = path.dirname(fileURLToPath(import.meta.url));
      candidates.push(
        path.resolve(currentDir, '../../firebase-applet-config.json'),
        path.resolve(currentDir, '../firebase-applet-config.json')
      );
    }
  } catch {
    // Fall back to process.cwd() lookup
  }
  candidates.push(path.resolve(process.cwd(), 'firebase-applet-config.json'));

  for (const configPath of candidates) {
    try {
      if (fs.existsSync(configPath)) {
        const parsed = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as {
          projectId?: string;
          firestoreDatabaseId?: string;
        };
        if (parsed && typeof parsed.projectId === 'string') {
          return parsed;
        }
      }
    } catch {
      // Try next candidate or env fallback
    }
  }
  return null;
}

function loadFirebaseProjectId(): string | null {
  const parsed = readBundledConfig();
  if (parsed?.projectId && parsed.projectId !== 'remixed-project-id') {
    return parsed.projectId;
  }
  return process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID || null;
}

export function loadFirebaseConfigServer(): { projectId: string; firestoreDatabaseId: string } | null {
  const parsed = readBundledConfig();
  if (parsed?.projectId && parsed.projectId !== 'remixed-project-id') {
    return {
      projectId: parsed.projectId,
      firestoreDatabaseId: parsed.firestoreDatabaseId || '(default)',
    };
  }
  const envProjectId = process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID;
  if (envProjectId) {
    return {
      projectId: envProjectId,
      firestoreDatabaseId: process.env.FIREBASE_DATABASE_ID || '(default)',
    };
  }
  return null;
}

function getFirebaseAdminAuth() {
  const projectId = loadFirebaseProjectId();
  if (!projectId) {
    throw new Error('Firebase projectId is not configured.');
  }
  const app = getApps().length ? getApp() : initializeApp({ projectId });
  return getAuth(app);
}

export async function verifyBearerToken(
  authHeader: string | undefined
): Promise<{ ok: true; token: string; decoded: DecodedIdToken } | { ok: false; status: number; error: string }> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return { ok: false, status: 401, error: 'Authentication required. Please sign in with Google.' };
  }
  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    return { ok: false, status: 401, error: 'Empty authentication token.' };
  }
  try {
    const auth = getFirebaseAdminAuth();
    const decoded = await auth.verifyIdToken(token);
    return { ok: true, token, decoded };
  } catch (err) {
    return {
      ok: false,
      status: 401,
      error: err instanceof Error ? `Invalid or expired session: ${err.message}` : 'Invalid authentication session.',
    };
  }
}
