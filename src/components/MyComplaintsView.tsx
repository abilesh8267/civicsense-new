import React, { useCallback, useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Loader2,
  MapPin,
  Plus,
  RefreshCw,
  Search,
} from 'lucide-react';
import {
  fetchMyComplaints,
  formatFirestoreDate,
  toggleComplaintVisibility,
} from '../lib/complaintService.ts';
import type { ComplaintRecord, ComplaintStatus } from '../types/civic.ts';
import { PriorityLabel, StatusLabel } from './StatusViews.tsx';

interface MyComplaintsViewProps {
  user: User | null;
  onRequireSignIn: () => Promise<void>;
  onReportNew: () => void;
}

export const MyComplaintsView: React.FC<MyComplaintsViewProps> = ({
  user,
  onRequireSignIn,
  onReportNew,
}) => {
  const [complaints, setComplaints] = useState<ComplaintRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<'all' | ComplaintStatus>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const loadComplaints = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    setError(null);
    try {
      const items = await fetchMyComplaints(user.uid);
      setComplaints(items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load your complaints.');
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    void loadComplaints();
  }, [loadComplaints]);

  if (!user) {
    return (
      <div className="max-w-xl mx-auto bg-white border border-slate-200 rounded-2xl p-8 text-center space-y-4">
        <h2 className="text-xl font-bold text-slate-900">Sign in to View Your Complaints</h2>
        <p className="text-sm text-slate-600">
          Your private complaint records, uploaded evidence, and resolution updates are protected and only visible to
          your account.
        </p>
        <button
          type="button"
          onClick={() => void onRequireSignIn()}
          className="min-h-[44px] px-6 py-2.5 rounded-xl bg-violet-700 text-white text-sm font-medium hover:bg-violet-800 transition-colors cursor-pointer"
        >
          Sign In with Google
        </button>
      </div>
    );
  }

  const filtered = complaints.filter((c) => {
    if (statusFilter !== 'all' && c.status !== statusFilter) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      return (
        c.trackingId.toLowerCase().includes(q) ||
        c.title.toLowerCase().includes(q) ||
        c.location.address.toLowerCase().includes(q)
      );
    }
    return true;
  });

  const handleToggleVisibility = async (cmp: ComplaintRecord) => {
    if (cmp.status === 'resolved' || cmp.status === 'rejected') return;
    setTogglingId(cmp.id);
    try {
      await toggleComplaintVisibility(cmp, !cmp.isPublic);
      setComplaints((prev) =>
        prev.map((item) => (item.id === cmp.id ? { ...item, isPublic: !cmp.isPublic } : item))
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update complaint visibility.');
    } finally {
      setTogglingId(null);
    }
  };

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">My Complaints</h2>
          <p className="text-sm text-slate-500 mt-0.5">
            Track your submitted civic reports, municipal remarks, and status timelines.
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => void loadComplaints()}
            disabled={loading}
            className="inline-flex items-center gap-2 min-h-[44px] px-4 py-2 rounded-xl border border-slate-200 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={onReportNew}
            className="inline-flex items-center gap-2 min-h-[44px] px-4 py-2 rounded-xl bg-violet-700 text-white text-sm font-medium hover:bg-violet-800 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>New Report</span>
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 flex flex-col md:flex-row gap-3 md:items-center justify-between">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by tracking ID, title, or address..."
            className="w-full min-h-[44px] pl-10 pr-3 py-2 rounded-xl border border-slate-200 bg-slate-50 text-sm focus:bg-white focus:outline-none focus:ring-2 focus:ring-violet-600/20"
          />
        </div>
        <div className="flex flex-wrap items-center gap-1.5 p-1 bg-slate-100 rounded-xl">
          {(
            [
              { id: 'all', label: 'All' },
              { id: 'submitted', label: 'Submitted' },
              { id: 'under_review', label: 'Under Review' },
              { id: 'in_progress', label: 'In Progress' },
              { id: 'resolved', label: 'Resolved' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setStatusFilter(tab.id)}
              className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                statusFilter === tab.id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-sm text-rose-900">{error}</div>
      )}

      {loading ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-12 flex items-center justify-center gap-2 text-slate-500 text-sm">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>Loading your complaints...</span>
        </div>
      ) : filtered.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center space-y-3">
          <p className="text-base font-semibold text-slate-900">
            {complaints.length === 0 ? 'You have not submitted any complaints yet' : 'No matching complaints found'}
          </p>
          <p className="text-sm text-slate-500">
            {complaints.length === 0
              ? 'Submit your first civic report with GPS or map pinning to receive a tracking ID.'
              : 'Try adjusting your status filter or search terms.'}
          </p>
          {complaints.length === 0 && (
            <button
              type="button"
              onClick={onReportNew}
              className="min-h-[44px] px-5 py-2.5 rounded-xl bg-violet-700 text-white text-sm font-medium hover:bg-violet-800 cursor-pointer"
            >
              Report an Issue
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((cmp) => {
            const isExpanded = expandedId === cmp.id;
            return (
              <div key={cmp.id} className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
                <button
                  type="button"
                  onClick={() => setExpandedId(isExpanded ? null : cmp.id)}
                  className="w-full text-left p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/70 transition-colors cursor-pointer"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <span className="font-mono font-semibold text-violet-800 tabular-nums">{cmp.trackingId}</span>
                      <span aria-hidden="true">·</span>
                      <span>{cmp.category}</span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">{formatFirestoreDate(cmp.createdAt)}</span>
                      <span aria-hidden="true">·</span>
                      <span>{cmp.isPublic ? 'Public' : 'Private'}</span>
                    </div>
                    <p className="text-base font-semibold text-slate-900 truncate">{cmp.title}</p>
                    <p className="text-xs text-slate-500 truncate flex items-center gap-1">
                      <MapPin className="w-3.5 h-3.5 shrink-0" />
                      <span>{cmp.location.address}</span>
                    </p>
                  </div>

                  <div className="flex items-center justify-between sm:justify-end gap-4 shrink-0">
                    <StatusLabel status={cmp.status} />
                    {isExpanded ? (
                      <ChevronUp className="w-4 h-4 text-slate-400" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-slate-400" />
                    )}
                  </div>
                </button>

                {isExpanded && (
                  <div className="px-4 sm:px-5 pb-5 pt-2 border-t border-slate-100 space-y-5">
                    <div className="grid grid-cols-1 md:grid-cols-[1fr_220px] gap-5">
                      <div className="space-y-3 text-sm">
                        <p className="text-slate-700 leading-relaxed whitespace-pre-line">{cmp.description}</p>
                        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500">
                          <PriorityLabel priority={cmp.priority} />
                          {typeof cmp.location.lat === 'number' && typeof cmp.location.lng === 'number' && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums">
                                {cmp.location.lat.toFixed(5)}, {cmp.location.lng.toFixed(5)}
                              </span>
                            </>
                          )}
                        </div>
                        {cmp.adminRemarks && (
                          <div className="rounded-xl bg-violet-50 border border-violet-200 p-3 text-xs text-violet-950">
                            <span className="font-semibold">Municipal Remarks: </span>
                            {cmp.adminRemarks}
                          </div>
                        )}
                      </div>

                      {cmp.imageUrl && (
                        <div className="aspect-[4/3] rounded-xl overflow-hidden border border-slate-200 bg-slate-100">
                          <img
                            src={cmp.imageUrl}
                            alt={cmp.title}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover"
                          />
                        </div>
                      )}
                    </div>

                    {/* Timeline */}
                    <div className="space-y-2.5">
                      <p className="text-xs font-semibold text-slate-800">Status Timeline</p>
                      <div className="space-y-2">
                        {(cmp.timeline || []).map((t, idx) => (
                          <div key={`${t.timestamp}-${idx}`} className="flex items-start gap-2.5 text-xs">
                            <span className="w-5 h-5 rounded-full bg-slate-100 text-slate-700 font-semibold flex items-center justify-center shrink-0 tabular-nums">
                              {idx + 1}
                            </span>
                            <div className="flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <StatusLabel status={t.status} />
                                <span className="text-slate-400 tabular-nums">{formatFirestoreDate(t.timestamp)}</span>
                              </div>
                              <p className="text-slate-600 mt-0.5">{t.note}</p>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>

                    {!(cmp.status === 'resolved' || cmp.status === 'rejected') && (
                      <div className="pt-2 border-t border-slate-100 flex items-center justify-end">
                        <button
                          type="button"
                          disabled={togglingId === cmp.id}
                          onClick={() => void handleToggleVisibility(cmp)}
                          className="inline-flex items-center gap-2 min-h-[40px] px-3.5 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                        >
                          {cmp.isPublic ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                          <span>{cmp.isPublic ? 'Make Private' : 'Share on Community Feed'}</span>
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
