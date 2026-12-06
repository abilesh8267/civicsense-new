import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  Timestamp,
  where,
  writeBatch,
} from 'firebase/firestore';
import type {
  ComplaintRecord,
  ComplaintStatus,
  PriorityLevel,
  PublicComplaintRecord,
  TimelineEntry,
} from '../types/civic.ts';
import { db, handleFirestoreError, OperationType } from './firebase.ts';

export function formatFirestoreDate(val: unknown): string {
  if (!val) return 'Just now';
  if (val instanceof Timestamp) {
    return val.toDate().toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }
  if (typeof val === 'string') {
    const d = new Date(val);
    if (!Number.isNaN(d.getTime())) {
      return d.toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    }
  }
  if (typeof val === 'object' && val !== null && 'seconds' in val) {
    const secs = Number((val as { seconds: number }).seconds);
    if (Number.isFinite(secs)) {
      return new Date(secs * 1000).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    }
  }
  return 'Just now';
}

export function getTimestampMillis(val: unknown): number {
  if (!val) return 0;
  if (val instanceof Timestamp) return val.toMillis();
  if (typeof val === 'string') {
    const t = Date.parse(val);
    return Number.isNaN(t) ? 0 : t;
  }
  if (typeof val === 'object' && val !== null && 'seconds' in val) {
    return Number((val as { seconds: number }).seconds) * 1000;
  }
  return 0;
}

export async function fetchMyComplaints(uid: string): Promise<ComplaintRecord[]> {
  const path = 'complaints';
  try {
    const q = query(collection(db, path), where('reporterUid', '==', uid), limit(60));
    const snap = await getDocs(q);
    const items = snap.docs.map((d) => d.data() as ComplaintRecord);
    items.sort((a, b) => getTimestampMillis(b.createdAt) - getTimestampMillis(a.createdAt));
    return items;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function fetchPublicComplaints(): Promise<PublicComplaintRecord[]> {
  const path = 'public_complaints';
  try {
    const q = query(collection(db, path), where('isPublic', '==', true), limit(60));
    const snap = await getDocs(q);
    const items = snap.docs.map((d) => d.data() as PublicComplaintRecord);
    items.sort((a, b) => getTimestampMillis(b.createdAt) - getTimestampMillis(a.createdAt));
    return items;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function trackComplaintById(trackingId: string): Promise<PublicComplaintRecord | null> {
  const normalized = trackingId.trim().toUpperCase();
  if (!normalized || !/^[A-Z0-9\-]{6,32}$/.test(normalized)) {
    return null;
  }
  const path = `public_complaints/${normalized}`;
  try {
    const snap = await getDoc(doc(db, 'public_complaints', normalized));
    if (!snap.exists()) return null;
    return snap.data() as PublicComplaintRecord;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function fetchAllComplaintsAdmin(): Promise<ComplaintRecord[]> {
  const path = 'complaints';
  try {
    const q = query(collection(db, path), limit(150));
    const snap = await getDocs(q);
    const items = snap.docs.map((d) => d.data() as ComplaintRecord);
    items.sort((a, b) => getTimestampMillis(b.createdAt) - getTimestampMillis(a.createdAt));
    return items;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function updateComplaintAdmin(params: {
  complaint: ComplaintRecord;
  status: ComplaintStatus;
  priority: PriorityLevel;
  adminRemarks: string;
  clusterId?: string;
  actorName: string;
}): Promise<ComplaintRecord> {
  const { complaint, status, priority, adminRemarks, clusterId, actorName } = params;
  const path = `complaints/${complaint.id}`;

  const nextEntry: TimelineEntry = {
    status,
    note: adminRemarks.trim() || `Status updated to ${status.replace('_', ' ')}`,
    timestamp: new Date().toISOString(),
    actor: actorName.slice(0, 60) || 'Municipal Admin',
  };

  const nextTimeline = [...(complaint.timeline || []), nextEntry].slice(-20);

  try {
    const batch = writeBatch(db);
    const complaintRef = doc(db, 'complaints', complaint.id);
    const publicRef = doc(db, 'public_complaints', complaint.trackingId);

    const complaintUpdate: Record<string, unknown> = {
      status,
      priority,
      adminRemarks: adminRemarks.trim().slice(0, 1500),
      timeline: nextTimeline,
      updatedAt: serverTimestamp(),
    };
    if (clusterId !== undefined) {
      complaintUpdate.clusterId = clusterId.slice(0, 64);
    }
    if (status === 'resolved') {
      complaintUpdate.resolvedAt = serverTimestamp();
    }

    const publicUpdate: Record<string, unknown> = {
      status,
      priority,
      adminRemarks: adminRemarks.trim().slice(0, 1500),
      timeline: nextTimeline,
      updatedAt: serverTimestamp(),
    };

    batch.update(complaintRef, complaintUpdate);
    batch.update(publicRef, publicUpdate);
    await batch.commit();

    return {
      ...complaint,
      status,
      priority,
      adminRemarks: adminRemarks.trim(),
      clusterId: clusterId ?? complaint.clusterId,
      timeline: nextTimeline,
      updatedAt: new Date().toISOString(),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function toggleComplaintVisibility(complaint: ComplaintRecord, isPublic: boolean): Promise<void> {
  const path = `complaints/${complaint.id}`;
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'complaints', complaint.id), {
      isPublic,
      updatedAt: serverTimestamp(),
    });
    batch.update(doc(db, 'public_complaints', complaint.trackingId), {
      isPublic,
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}
