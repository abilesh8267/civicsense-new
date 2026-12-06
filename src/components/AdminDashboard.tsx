import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AdvancedMarker,
  InfoWindow,
  Map as GoogleMap,
  Pin,
  useAdvancedMarkerRef,
  useApiLoadingStatus,
  APILoadingStatus,
} from '@vis.gl/react-google-maps';
import type { User } from 'firebase/auth';
import {
  Activity,
  AlertCircle,
  BarChart3,
  CheckCircle2,
  CopyCheck,
  Loader2,
  Map as MapIcon,
  MapPin,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { analyzeComplaintAiApi, clusterComplaintsApi } from '../lib/apiClient.ts';
import {
  fetchAllComplaintsAdmin,
  formatFirestoreDate,
  getTimestampMillis,
  updateComplaintAdmin,
} from '../lib/complaintService.ts';
import {
  CIVIC_CATEGORIES,
  COMPLAINT_STATUSES,
  PRIORITY_LEVELS,
  type ComplaintRecord,
  type ComplaintStatus,
  type DbscanCluster,
  type PriorityLevel,
} from '../types/civic.ts';
import { PriorityLabel, StatusLabel } from './StatusViews.tsx';

interface AdminDashboardProps {
  user: User | null;
  isAdmin: boolean;
  hasMapsKey: boolean;
  aiConfigured: boolean | null;
  onRequireSignIn: () => Promise<void>;
}

const DEFAULT_ADMIN_CENTER = { lat: 13.0827, lng: 80.2707 };

function ComplaintMapMarker({
  complaint,
  isSelected,
  onSelect,
}: {
  complaint: ComplaintRecord;
  isSelected: boolean;
  onSelect: (c: ComplaintRecord | null) => void;
}) {
  const [markerRef, marker] = useAdvancedMarkerRef();
  if (typeof complaint.location.lat !== 'number' || typeof complaint.location.lng !== 'number') {
    return null;
  }

  const pinColor =
    complaint.status === 'resolved'
      ? '#16a34a'
      : complaint.priority === 'critical' || complaint.priority === 'high'
      ? '#ea580c'
      : '#6d28d9';

  return (
    <>
      <AdvancedMarker
        ref={markerRef}
        position={{ lat: complaint.location.lat, lng: complaint.location.lng }}
        onClick={() => onSelect(complaint)}
        title={`${complaint.trackingId} - ${complaint.title}`}
      >
        <Pin background={pinColor} borderColor="#ffffff" glyphColor="#ffffff" />
      </AdvancedMarker>
      {isSelected && marker && (
        <InfoWindow anchor={marker} onCloseClick={() => onSelect(null)} maxWidth={260}>
          <div className="p-1 space-y-1 text-xs text-slate-800">
            <p className="font-mono font-bold text-violet-800">{complaint.trackingId}</p>
            <p className="font-semibold text-slate-900">{complaint.title}</p>
            <p className="text-slate-600">{complaint.category}</p>
            <p className="text-slate-500">{complaint.location.address}</p>
          </div>
        </InfoWindow>
      )}
    </>
  );
}

export const AdminDashboard: React.FC<AdminDashboardProps> = ({
  user,
  isAdmin,
  hasMapsKey,
  aiConfigured,
  onRequireSignIn,
}) => {
  const mapsStatus = useApiLoadingStatus();
  const [complaints, setComplaints] = useState<ComplaintRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [tab, setTab] = useState<'queue' | 'map' | 'analytics'>('queue');
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [locationFilter, setLocationFilter] = useState<string>('');
  const [dateFilter, setDateFilter] = useState<'all' | 'today' | '7d' | '30d'>('all');

  const [selected, setSelected] = useState<ComplaintRecord | null>(null);
  const [mapSelected, setMapSelected] = useState<ComplaintRecord | null>(null);

  // Edit panel state
  const [editStatus, setEditStatus] = useState<ComplaintStatus>('submitted');
  const [editPriority, setEditPriority] = useState<PriorityLevel>('medium');
  const [editRemarks, setEditRemarks] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [isRunningAi, setIsRunningAi] = useState(false);

  // DBSCAN clusters
  const [clusters, setClusters] = useState<DbscanCluster[]>([]);
  const [epsilonMeters, setEpsilonMeters] = useState<number>(450);
  const [isClustering, setIsClustering] = useState(false);

  const loadAll = useCallback(async () => {
    if (!user || !isAdmin) return;
    setLoading(true);
    setError(null);
    try {
      const items = await fetchAllComplaintsAdmin();
      setComplaints(items);
      if (items.length > 0 && !selected) {
        const first = items[0];
        setSelected(first);
        setEditStatus(first.status);
        setEditPriority(first.priority);
        setEditRemarks(first.adminRemarks || '');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load complaints.');
    } finally {
      setLoading(false);
    }
  }, [user, isAdmin, selected]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const selectComplaint = (c: ComplaintRecord) => {
    setSelected(c);
    setEditStatus(c.status);
    setEditPriority(c.priority);
    setEditRemarks(c.adminRemarks || '');
    setSaveMessage(null);
  };

  const runClustering = useCallback(
    async (items: ComplaintRecord[], eps: number) => {
      const geoPoints = items
        .filter((c) => typeof c.location.lat === 'number' && typeof c.location.lng === 'number')
        .map((c) => ({
          id: c.id,
          lat: c.location.lat!,
          lng: c.location.lng!,
          category: c.category,
          severityScore: c.aiAnalysis?.severityScore,
        }));
      if (geoPoints.length === 0) {
        setClusters([]);
        return;
      }
      setIsClustering(true);
      const res = await clusterComplaintsApi(geoPoints, eps);
      setIsClustering(false);
      if (res.ok && res.data) {
        setClusters(res.data.clusters);
      }
    },
    []
  );

  useEffect(() => {
    if (complaints.length > 0 && isAdmin) {
      void runClustering(complaints, epsilonMeters);
    }
  }, [complaints, epsilonMeters, isAdmin, runClustering]);

  const filtered = useMemo(() => {
    const now = Date.now();
    return complaints.filter((c) => {
      if (categoryFilter !== 'all' && c.category !== categoryFilter) return false;
      if (statusFilter !== 'all' && c.status !== statusFilter) return false;
      if (locationFilter.trim()) {
        const lq = locationFilter.trim().toLowerCase();
        const hay = `${c.location.address} ${c.location.area || ''} ${c.location.locality || ''}`.toLowerCase();
        if (!hay.includes(lq)) return false;
      }
      if (dateFilter !== 'all') {
        const ms = getTimestampMillis(c.createdAt);
        const ageHours = (now - ms) / (1000 * 60 * 60);
        if (dateFilter === 'today' && ageHours > 24) return false;
        if (dateFilter === '7d' && ageHours > 24 * 7) return false;
        if (dateFilter === '30d' && ageHours > 24 * 30) return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const match =
          c.trackingId.toLowerCase().includes(q) ||
          c.title.toLowerCase().includes(q) ||
          c.description.toLowerCase().includes(q) ||
          c.reporterName.toLowerCase().includes(q) ||
          c.reporterEmail.toLowerCase().includes(q) ||
          c.location.address.toLowerCase().includes(q);
        if (!match) return false;
      }
      return true;
    });
  }, [complaints, categoryFilter, statusFilter, locationFilter, dateFilter, searchQuery]);

  const stats = useMemo(() => {
    const total = complaints.length;
    const resolved = complaints.filter((c) => c.status === 'resolved').length;
    const pending = complaints.filter((c) => c.status !== 'resolved' && c.status !== 'rejected').length;
    const highUrgency = complaints.filter((c) => c.priority === 'high' || c.priority === 'critical').length;
    return { total, resolved, pending, highUrgency };
  }, [complaints]);

  const categoryBreakdown = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const c of complaints) {
      counts[c.category] = (counts[c.category] || 0) + 1;
    }
    return Object.entries(counts).sort((a, b) => b[1] - a[1]);
  }, [complaints]);

  if (!user) {
    return (
      <div className="max-w-xl mx-auto bg-white border border-slate-200 rounded-2xl p-8 text-center space-y-4">
        <ShieldCheck className="w-8 h-8 text-violet-700 mx-auto" />
        <h2 className="text-xl font-bold text-slate-900">Administrator Authentication Required</h2>
        <p className="text-sm text-slate-600">
          Sign in with an authorized municipal administrator account to manage citizen complaints and AI triage.
        </p>
        <button
          type="button"
          onClick={() => void onRequireSignIn()}
          className="min-h-[44px] px-6 py-2.5 rounded-xl bg-violet-700 text-white text-sm font-medium hover:bg-violet-800 cursor-pointer"
        >
          Sign In with Google
        </button>
      </div>
    );
  }

  if (!isAdmin) {
    return (
      <div className="max-w-xl mx-auto bg-white border border-slate-200 rounded-2xl p-8 text-center space-y-3">
        <AlertCircle className="w-8 h-8 text-orange-600 mx-auto" />
        <h2 className="text-xl font-bold text-slate-900">Restricted Administrator Portal</h2>
        <p className="text-sm text-slate-600">
          Your signed-in account ({user.email}) has citizen access only. Administrative management requires an
          authorized municipal role grant.
        </p>
      </div>
    );
  }

  const handleSaveUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected || isSaving) return;
    setIsSaving(true);
    setSaveMessage(null);
    try {
      const updated = await updateComplaintAdmin({
        complaint: selected,
        status: editStatus,
        priority: editPriority,
        adminRemarks: editRemarks,
        actorName: user.displayName || user.email || 'Municipal Admin',
      });
      setComplaints((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      setSelected(updated);
      setSaveMessage('Status and administrative remarks saved to database.');
    } catch (err) {
      setSaveMessage(err instanceof Error ? err.message : 'Failed to save changes.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleRunAiTriage = async () => {
    if (!selected) return;
    setIsRunningAi(true);
    setSaveMessage(null);

    const others = complaints
      .filter((c) => c.id !== selected.id && Array.isArray(c.aiAnalysis?.embeddingVector))
      .slice(0, 35)
      .map((c) => ({
        id: c.id,
        trackingId: c.trackingId,
        title: c.title,
        description: c.description,
        category: c.category,
        status: c.status,
        lat: c.location.lat,
        lng: c.location.lng,
        embeddingVector: c.aiAnalysis?.embeddingVector,
      }));

    const res = await analyzeComplaintAiApi({
      title: selected.title,
      description: selected.description,
      selectedCategory: selected.category,
      area: selected.location.area || selected.location.locality,
      lat: selected.location.lat,
      lng: selected.location.lng,
      existingComplaints: others,
    });
    setIsRunningAi(false);

    if (!res.ok || !res.data) {
      setSaveMessage(res.error || 'AI analysis failed.');
      return;
    }

    const updatedSelected: ComplaintRecord = {
      ...selected,
      aiAnalysis: res.data,
    };
    setSelected(updatedSelected);
    setComplaints((prev) => prev.map((c) => (c.id === selected.id ? updatedSelected : c)));
    if (res.data.recommendedPriority) {
      setEditPriority(res.data.recommendedPriority);
    }
    setSaveMessage('AI triage & duplicate similarity check refreshed. Click Save Update to persist priority changes.');
  };

  const geotaggedComplaints = filtered.filter(
    (c) => typeof c.location.lat === 'number' && typeof c.location.lng === 'number'
  );
  const mapCenter =
    geotaggedComplaints[0]?.location.lat !== undefined
      ? { lat: geotaggedComplaints[0].location.lat!, lng: geotaggedComplaints[0].location.lng! }
      : DEFAULT_ADMIN_CENTER;
  const mapsReady =
    hasMapsKey && mapsStatus !== APILoadingStatus.FAILED && mapsStatus !== APILoadingStatus.AUTH_FAILURE;

  return (
    <div className="max-w-7xl mx-auto space-y-6">
      {/* Header & Refresh */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">Municipal Admin Console</h2>
          <p className="text-sm text-slate-500 mt-0.5">
            Review citizen complaints, inspect AI triage & duplicate matches, and update live resolution statuses.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadAll()}
          disabled={loading}
          className="inline-flex items-center gap-2 min-h-[44px] px-4 py-2 rounded-xl border border-slate-200 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer self-start sm:self-auto"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          <span>Sync Records</span>
        </button>
      </div>

      {/* KPI Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5">
          <p className="text-xs font-medium text-slate-500">Total Complaints</p>
          <p className="text-2xl sm:text-3xl font-bold text-slate-900 tabular-nums mt-1">{stats.total}</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5">
          <p className="text-xs font-medium text-slate-500">Pending & Active</p>
          <p className="text-2xl sm:text-3xl font-bold text-violet-700 tabular-nums mt-1">{stats.pending}</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5">
          <p className="text-xs font-medium text-slate-500">Resolved</p>
          <p className="text-2xl sm:text-3xl font-bold text-emerald-700 tabular-nums mt-1">{stats.resolved}</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5">
          <p className="text-xs font-medium text-slate-500">High / Critical & Clusters</p>
          <p className="text-2xl sm:text-3xl font-bold text-orange-600 tabular-nums mt-1">
            {stats.highUrgency} <span className="text-sm font-medium text-slate-400">/ {clusters.length} clusters</span>
          </p>
        </div>
      </div>

      {/* Sub-navigation Tabs */}
      <div className="flex flex-wrap items-center gap-1.5 p-1 bg-slate-100 rounded-xl w-fit">
        <button
          type="button"
          onClick={() => setTab('queue')}
          className={`inline-flex items-center gap-2 min-h-[40px] px-4 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition-colors cursor-pointer ${
            tab === 'queue' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Activity className="w-4 h-4" />
          <span>Complaints Queue</span>
        </button>
        <button
          type="button"
          onClick={() => setTab('map')}
          className={`inline-flex items-center gap-2 min-h-[40px] px-4 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition-colors cursor-pointer ${
            tab === 'map' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <MapIcon className="w-4 h-4" />
          <span>Map & DBSCAN Hotspots</span>
        </button>
        <button
          type="button"
          onClick={() => setTab('analytics')}
          className={`inline-flex items-center gap-2 min-h-[40px] px-4 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition-colors cursor-pointer ${
            tab === 'analytics' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <BarChart3 className="w-4 h-4" />
          <span>AI & Predictive Analytics</span>
        </button>
      </div>

      {/* Multi-Facet Filter Bar */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="relative lg:col-span-2">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search ID, title, citizen email, or description..."
            className="w-full min-h-[42px] pl-10 pr-3 py-2 rounded-xl border border-slate-200 bg-slate-50 text-sm focus:bg-white focus:outline-none"
          />
        </div>
        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          aria-label="Filter by category"
          className="min-h-[42px] px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm text-slate-700"
        >
          <option value="all">All Categories</option>
          {CIVIC_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          aria-label="Filter by status"
          className="min-h-[42px] px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm text-slate-700"
        >
          <option value="all">All Statuses</option>
          {COMPLAINT_STATUSES.map((s) => (
            <option key={s} value={s}>
              {s.replace('_', ' ')}
            </option>
          ))}
        </select>
        <div className="flex gap-2">
          <input
            type="text"
            value={locationFilter}
            onChange={(e) => setLocationFilter(e.target.value)}
            placeholder="Location filter..."
            className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 text-sm focus:bg-white focus:outline-none"
          />
          <select
            value={dateFilter}
            onChange={(e) => setDateFilter(e.target.value as 'all' | 'today' | '7d' | '30d')}
            aria-label="Filter by date"
            className="min-h-[42px] px-2.5 py-2 rounded-xl border border-slate-200 bg-white text-xs text-slate-700 shrink-0"
          >
            <option value="all">Any Date</option>
            <option value="today">24h</option>
            <option value="7d">7d</option>
            <option value="30d">30d</option>
          </select>
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-sm text-rose-900">{error}</div>
      )}

      {/* TAB 1: Complaints Queue + Detail Review Drawer */}
      {tab === 'queue' && (
        <div className="grid grid-cols-1 lg:grid-cols-[1.1fr_1fr] gap-6 items-start">
          {/* List */}
          <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
            <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-xs font-semibold text-slate-600">
              <span>Showing {filtered.length} complaint(s)</span>
              <span>Click a row to inspect & update</span>
            </div>

            {loading ? (
              <div className="p-10 flex items-center justify-center gap-2 text-sm text-slate-500">
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Loading records...</span>
              </div>
            ) : filtered.length === 0 ? (
              <div className="p-10 text-center text-sm text-slate-500">
                No complaints match the current filters.
              </div>
            ) : (
              <div className="divide-y divide-slate-100 max-h-[680px] overflow-y-auto">
                {filtered.map((c) => {
                  const isSel = selected?.id === c.id;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => selectComplaint(c)}
                      className={`w-full text-left p-4 transition-colors cursor-pointer space-y-1.5 ${
                        isSel ? 'bg-violet-50/70' : 'hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                        <span className="font-mono font-semibold text-violet-800 tabular-nums">{c.trackingId}</span>
                        <StatusLabel status={c.status} />
                      </div>
                      <p className="font-semibold text-slate-900 text-sm line-clamp-1">{c.title}</p>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                        <span>{c.category}</span>
                        <span aria-hidden="true">·</span>
                        <PriorityLabel priority={c.priority} />
                        <span aria-hidden="true">·</span>
                        <span className="truncate max-w-[200px]">{c.location.area || c.location.address}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Detail & Action Panel */}
          <div className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-5">
            {!selected ? (
              <div className="py-12 text-center text-sm text-slate-500">
                Select a complaint from the queue to inspect photo evidence, AI triage, and update status.
              </div>
            ) : (
              <>
                <div className="space-y-2 border-b border-slate-100 pb-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-sm font-bold text-violet-800 tabular-nums">
                      {selected.trackingId}
                    </span>
                    <StatusLabel status={selected.status} />
                  </div>
                  <h3 className="text-lg font-bold text-slate-900">{selected.title}</h3>
                  <p className="text-xs text-slate-500">
                    Reported by <span className="font-medium text-slate-700">{selected.reporterName}</span> (
                    {selected.reporterEmail}) · {formatFirestoreDate(selected.createdAt)}
                  </p>
                </div>

                <div className="space-y-2 text-sm">
                  <p className="text-slate-700 leading-relaxed whitespace-pre-line">{selected.description}</p>
                  <div className="flex items-start gap-2 text-xs text-slate-600 pt-1">
                    <MapPin className="w-4 h-4 text-violet-700 shrink-0 mt-0.5" />
                    <div>
                      <p className="font-medium text-slate-900">{selected.location.address}</p>
                      {typeof selected.location.lat === 'number' && typeof selected.location.lng === 'number' && (
                        <p className="font-mono tabular-nums text-slate-500">
                          {selected.location.lat.toFixed(6)}, {selected.location.lng.toFixed(6)} ({selected.location.source})
                        </p>
                      )}
                    </div>
                  </div>
                </div>

                {selected.imageUrl && (
                  <div className="space-y-1.5">
                    <p className="text-xs font-semibold text-slate-700">Citizen Photograph Evidence</p>
                    <a href={selected.imageUrl} target="_blank" rel="noopener noreferrer" className="block">
                      <img
                        src={selected.imageUrl}
                        alt={selected.title}
                        referrerPolicy="no-referrer"
                        className="w-full max-h-60 object-cover rounded-xl border border-slate-200"
                      />
                    </a>
                  </div>
                )}

                {/* AI Triage & Duplicate Detection Card */}
                <div className="rounded-xl bg-violet-50/50 border border-violet-200 p-4 space-y-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-violet-950 flex items-center gap-1.5">
                      <Sparkles className="w-4 h-4 text-violet-700" />
                      AI Triage & Explainability
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleRunAiTriage()}
                      disabled={isRunningAi}
                      className="min-h-[34px] px-3 py-1 rounded-lg bg-white border border-violet-200 text-violet-900 font-medium hover:bg-violet-100 cursor-pointer"
                    >
                      {isRunningAi ? 'Analyzing...' : 'Refresh AI Triage'}
                    </button>
                  </div>

                  {selected.aiAnalysis?.status === 'completed' ? (
                    <div className="space-y-2 text-slate-700">
                      <div className="flex flex-wrap items-center gap-2">
                        <span>
                          Recommended:{' '}
                          <strong className="uppercase">{selected.aiAnalysis.recommendedPriority}</strong>
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">
                          Severity: <strong>{selected.aiAnalysis.severityScore}/100</strong>
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">
                          Confidence: {Math.round((selected.aiAnalysis.confidence || 0) * 100)}%
                        </span>
                      </div>
                      {selected.aiAnalysis.visionFindings && (
                        <p className="text-slate-600">
                          <strong>Vision Check:</strong> {selected.aiAnalysis.visionFindings}
                        </p>
                      )}
                      {selected.aiAnalysis.explainabilityReasons &&
                        selected.aiAnalysis.explainabilityReasons.length > 0 && (
                          <div>
                            <p className="font-semibold text-slate-800 mb-1">Key Attribution Factors:</p>
                            <ul className="list-disc pl-4 space-y-0.5 text-slate-600">
                              {selected.aiAnalysis.explainabilityReasons.map((r, idx) => (
                                <li key={idx}>{r}</li>
                              ))}
                            </ul>
                          </div>
                        )}
                      {selected.aiAnalysis.duplicateCandidates &&
                        selected.aiAnalysis.duplicateCandidates.length > 0 && (
                          <div className="pt-2 border-t border-violet-200/70 space-y-1">
                            <p className="font-semibold text-orange-800 flex items-center gap-1">
                              <CopyCheck className="w-3.5 h-3.5" />
                              Potential Duplicate Reports (Cosine Similarity)
                            </p>
                            {selected.aiAnalysis.duplicateCandidates.map((dup) => (
                              <div key={dup.complaintId} className="flex items-center justify-between gap-2 text-xs">
                                <span className="truncate">
                                  <strong className="font-mono">{dup.trackingId}</strong> · {dup.title}
                                </span>
                                <span className="font-mono tabular-nums text-orange-700 shrink-0">
                                  {(dup.similarity * 100).toFixed(1)}%
                                  {dup.distanceMeters !== undefined ? ` · ${dup.distanceMeters}m` : ''}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                    </div>
                  ) : (
                    <p className="text-slate-600">
                      {selected.aiAnalysis?.note || 'AI analysis pending or not run yet for this complaint.'}
                    </p>
                  )}
                </div>

                {/* Admin Update Form */}
                <form onSubmit={handleSaveUpdate} className="space-y-4 pt-2 border-t border-slate-100">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="adm-status" className="block text-xs font-medium text-slate-700 mb-1">
                        Update Status
                      </label>
                      <select
                        id="adm-status"
                        value={editStatus}
                        onChange={(e) => setEditStatus(e.target.value as ComplaintStatus)}
                        className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm"
                      >
                        {COMPLAINT_STATUSES.map((s) => (
                          <option key={s} value={s}>
                            {s.replace('_', ' ')}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="adm-priority" className="block text-xs font-medium text-slate-700 mb-1">
                        Assign Priority
                      </label>
                      <select
                        id="adm-priority"
                        value={editPriority}
                        onChange={(e) => setEditPriority(e.target.value as PriorityLevel)}
                        className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm"
                      >
                        {PRIORITY_LEVELS.map((p) => (
                          <option key={p} value={p}>
                            {p.toUpperCase()}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div>
                    <label htmlFor="adm-remarks" className="block text-xs font-medium text-slate-700 mb-1">
                      Administrative Remarks (Visible on Citizen Tracker)
                    </label>
                    <textarea
                      id="adm-remarks"
                      rows={3}
                      maxLength={1500}
                      value={editRemarks}
                      onChange={(e) => setEditRemarks(e.target.value)}
                      placeholder="Add crew dispatch notes, inspection findings, or resolution details..."
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-violet-600/20"
                    />
                  </div>

                  {saveMessage && (
                    <div className="flex items-center gap-2 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl p-3">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                      <span>{saveMessage}</span>
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={isSaving}
                    className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-violet-700 text-white text-sm font-semibold hover:bg-violet-800 disabled:opacity-60 transition-colors cursor-pointer"
                  >
                    {isSaving ? 'Saving Update...' : 'Save Status & Remarks'}
                  </button>
                </form>
              </>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: Map & DBSCAN Hotspots */}
      {tab === 'map' && (
        <div className="grid grid-cols-1 lg:grid-cols-[1.5fr_1fr] gap-6">
          <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
            <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
              <span>{geotaggedComplaints.length} geotagged complaint(s) plotted</span>
              <div className="flex items-center gap-2">
                <label htmlFor="eps-select">Cluster radius:</label>
                <select
                  id="eps-select"
                  value={epsilonMeters}
                  onChange={(e) => setEpsilonMeters(Number(e.target.value))}
                  className="px-2 py-1 rounded-lg border border-slate-200 bg-white text-xs"
                >
                  <option value={250}>250m</option>
                  <option value={450}>450m</option>
                  <option value={1000}>1000m</option>
                </select>
              </div>
            </div>
            {mapsReady ? (
              <div className="w-full h-[460px]">
                <GoogleMap
                  mapId="DEMO_MAP_ID"
                  internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
                  defaultCenter={mapCenter}
                  defaultZoom={12}
                  gestureHandling="greedy"
                  style={{ width: '100%', height: '100%' }}
                >
                  {geotaggedComplaints.map((c) => (
                    <ComplaintMapMarker
                      key={c.id}
                      complaint={c}
                      isSelected={mapSelected?.id === c.id}
                      onSelect={setMapSelected}
                    />
                  ))}
                </GoogleMap>
              </div>
            ) : (
              <div className="p-8 text-center text-sm text-slate-500">
                Interactive map requires Google Maps API availability. Coordinates remain visible in the cluster list.
              </div>
            )}
          </div>

          <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">DBSCAN Spatial Clusters</h3>
              {isClustering && <Loader2 className="w-4 h-4 animate-spin text-violet-700" />}
            </div>
            <p className="text-xs text-slate-500">
              Groups 2 or more complaints within {epsilonMeters}m Haversine distance to identify recurring neighborhood
              hotspots.
            </p>
            {clusters.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-500 border border-dashed border-slate-200 rounded-xl">
                No multi-complaint spatial clusters detected within {epsilonMeters}m right now.
              </div>
            ) : (
              <div className="space-y-3">
                {clusters.map((cl) => (
                  <div key={cl.clusterId} className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-mono font-bold text-violet-800">{cl.clusterId}</span>
                      <span className="tabular-nums font-semibold text-orange-700">
                        {cl.complaintIds.length} reports · Avg Severity {cl.avgSeverity}/100
                      </span>
                    </div>
                    <p className="text-xs text-slate-600">{cl.categories.join(', ')}</p>
                    <p className="text-[11px] font-mono tabular-nums text-slate-400">
                      Centroid: {cl.centroidLat}, {cl.centroidLng} · Radius ~{cl.radiusMeters}m
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: AI & Predictive Analytics */}
      {tab === 'analytics' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
            <h3 className="text-base font-bold text-slate-900">Complaints by Category</h3>
            {categoryBreakdown.length === 0 ? (
              <p className="text-sm text-slate-500">No complaints recorded yet.</p>
            ) : (
              <div className="space-y-3">
                {categoryBreakdown.map(([cat, count]) => {
                  const pct = Math.round((count / Math.max(1, complaints.length)) * 100);
                  return (
                    <div key={cat} className="space-y-1">
                      <div className="flex justify-between text-xs font-medium text-slate-700">
                        <span>{cat}</span>
                        <span className="tabular-nums">
                          {count} ({pct}%)
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                        <div className="h-full bg-violet-700 rounded-full" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
            <h3 className="text-base font-bold text-slate-900">AI Modules & Predictive Readiness</h3>
            <div className="divide-y divide-slate-100 text-xs sm:text-sm">
              <div className="py-2.5 flex items-center justify-between gap-2">
                <span className="text-slate-700">NLP Classification & Severity (Gemini 4 Hydrogen)</span>
                <span className={`font-semibold ${aiConfigured ? 'text-emerald-700' : 'text-orange-700'}`}>
                  {aiConfigured ? 'Active' : 'Pending GEMINI_API_KEY'}
                </span>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-2">
                <span className="text-slate-700">Sentence Embeddings & Cosine Duplicate Check</span>
                <span className={`font-semibold ${aiConfigured ? 'text-emerald-700' : 'text-orange-700'}`}>
                  {aiConfigured ? 'Active (gemini-embedding-2)' : 'Pending GEMINI_API_KEY'}
                </span>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-2">
                <span className="text-slate-700">DBSCAN Geographical Clustering</span>
                <span className="font-semibold text-emerald-700">Active (Haversine)</span>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-2">
                <span className="text-slate-700">Multimodal Vision Hazard Inspection</span>
                <span className={`font-semibold ${aiConfigured ? 'text-emerald-700' : 'text-orange-700'}`}>
                  {aiConfigured ? 'Active (Gemini Vision)' : 'Pending GEMINI_API_KEY'}
                </span>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-2">
                <span className="text-slate-700">Standalone Custom YOLO Weight Inference</span>
                <span className="font-medium text-slate-500">Pending External Model Endpoint</span>
              </div>
            </div>

            <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 text-xs text-slate-600 leading-relaxed">
              <p className="font-semibold text-slate-900 mb-1">Predictive Hotspot Summary</p>
              {complaints.length < 3 ? (
                <p>
                  Insufficient historical volume ({complaints.length} complaint(s) recorded). At least 3 submitted
                  complaints are required before computing trend forecasts—no synthetic predictions are shown.
                </p>
              ) : (
                <p>
                  Based on {complaints.length} recorded complaints, highest demand is in{' '}
                  <strong>{categoryBreakdown[0]?.[0]}</strong> ({categoryBreakdown[0]?.[1]} reports), with{' '}
                  <strong>{clusters.length}</strong> spatial hotspot cluster(s) identified across geotagged submissions.
                </p>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
