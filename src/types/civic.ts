export const CIVIC_CATEGORIES = [
  'Roads & Potholes',
  'Streetlights & Power',
  'Water Supply & Leakage',
  'Drainage & Flooding',
  'Waste & Sanitation',
  'Traffic & Signals',
  'Parks & Public Spaces',
  'Public Safety & Hazards',
  'Other Civic Issue',
] as const;

export type CivicCategory = (typeof CIVIC_CATEGORIES)[number];

export const COMPLAINT_STATUSES = [
  'submitted',
  'under_review',
  'in_progress',
  'resolved',
  'rejected',
] as const;

export type ComplaintStatus = (typeof COMPLAINT_STATUSES)[number];

export const PRIORITY_LEVELS = ['low', 'medium', 'high', 'critical'] as const;
export type PriorityLevel = (typeof PRIORITY_LEVELS)[number];

export type LocationSource = 'gps' | 'map' | 'manual' | 'search';

export interface ComplaintLocation {
  address: string;
  area?: string;
  street?: string;
  locality?: string;
  landmark?: string;
  lat?: number;
  lng?: number;
  source: LocationSource;
  placeId?: string;
}

export interface DuplicateCandidate {
  complaintId: string;
  trackingId: string;
  title: string;
  similarity: number;
  distanceMeters?: number;
  status: string;
}

export interface ExplainabilityFactor {
  factor: string;
  impact: number; // -1.0 to +1.0 contribution weight
  detail: string;
}

export interface AiAnalysisResult {
  status: 'completed' | 'pending_config' | 'error';
  detectedCategory?: string;
  recommendedPriority?: PriorityLevel;
  confidence?: number;
  severityScore?: number;
  severityLabel?: string;
  visionFindings?: string;
  explainabilityReasons?: string[];
  embeddingSummary?: string;
  embeddingVector?: number[];
  duplicateCandidates?: DuplicateCandidate[];
  analyzedAt?: string;
  note?: string;
}

export interface TimelineEntry {
  status: ComplaintStatus;
  note: string;
  timestamp: string;
  actor: string;
}

export interface ComplaintRecord {
  id: string;
  trackingId: string;
  reporterUid: string;
  reporterName: string;
  reporterEmail: string;
  category: CivicCategory;
  title: string;
  description: string;
  location: ComplaintLocation;
  imageUrl?: string;
  imageStorageProvider?: string;
  status: ComplaintStatus;
  priority: PriorityLevel;
  isPublic: boolean;
  adminRemarks?: string;
  clusterId?: string;
  aiAnalysis?: AiAnalysisResult;
  timeline: TimelineEntry[];
  createdAt: unknown;
  updatedAt: unknown;
  resolvedAt?: unknown;
}

export interface PublicComplaintRecord {
  trackingId: string;
  complaintId: string;
  reporterUid: string;
  category: CivicCategory;
  title: string;
  area: string;
  locality?: string;
  lat?: number;
  lng?: number;
  status: ComplaintStatus;
  priority: PriorityLevel;
  isPublic: boolean;
  imageUrl?: string;
  adminRemarks?: string;
  timeline: TimelineEntry[];
  createdAt: unknown;
  updatedAt: unknown;
}

export interface DbscanCluster {
  clusterId: string;
  centroidLat: number;
  centroidLng: number;
  complaintIds: string[];
  categories: string[];
  avgSeverity: number;
  radiusMeters: number;
}
