import { loadFirebaseConfigServer } from './auth/verifyFirebaseToken.ts';

type FirestoreValue =
  | { stringValue: string }
  | { integerValue: string }
  | { doubleValue: number }
  | { booleanValue: boolean }
  | { nullValue: null }
  | { timestampValue: string }
  | { arrayValue: { values?: FirestoreValue[] } }
  | { mapValue: { fields: Record<string, FirestoreValue> } };

export function toFirestoreValue(val: unknown): FirestoreValue {
  if (val === null || val === undefined) {
    return { nullValue: null };
  }
  if (typeof val === 'string') {
    return { stringValue: val };
  }
  if (typeof val === 'boolean') {
    return { booleanValue: val };
  }
  if (typeof val === 'number') {
    if (Number.isInteger(val)) {
      return { integerValue: String(val) };
    }
    return { doubleValue: val };
  }
  if (Array.isArray(val)) {
    return {
      arrayValue: {
        values: val.filter((v) => v !== undefined).map((v) => toFirestoreValue(v)),
      },
    };
  }
  if (typeof val === 'object') {
    const fields: Record<string, FirestoreValue> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v !== undefined) {
        fields[k] = toFirestoreValue(v);
      }
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function toFirestoreFields(obj: Record<string, unknown>): Record<string, FirestoreValue> {
  const fields: Record<string, FirestoreValue> = {};
  for (const [key, val] of Object.entries(obj)) {
    if (val !== undefined) {
      fields[key] = toFirestoreValue(val);
    }
  }
  return fields;
}

export async function commitComplaintPairToFirestore(params: {
  idToken: string;
  complaintId: string;
  trackingId: string;
  complaintDoc: Record<string, unknown>;
  publicComplaintDoc: Record<string, unknown>;
}): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const cfg = loadFirebaseConfigServer();
  if (!cfg) {
    return { ok: false, status: 500, error: 'Firebase project configuration is missing on the server.' };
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
          fields: toFirestoreFields(complaintFields),
        },
        currentDocument: { exists: false },
        updateTransforms: [
          { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
          { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
        ],
      },
      {
        update: {
          name: `${dbPath}/public_complaints/${params.trackingId}`,
          fields: toFirestoreFields(publicFields),
        },
        currentDocument: { exists: false },
        updateTransforms: [
          { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
          { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
        ],
      },
    ],
  };

  const res = await fetch(commitUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${params.idToken}`,
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    let message = `Database commit failed (${res.status}).`;
    try {
      const parsed = JSON.parse(errText) as { error?: { message?: string } };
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
