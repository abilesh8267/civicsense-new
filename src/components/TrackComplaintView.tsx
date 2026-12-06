import React, { useEffect, useState } from 'react';
import { Search, MapPin, Clock, AlertCircle, Loader2 } from 'lucide-react';
import { fetchPublicComplaints, formatFirestoreDate, trackComplaintById } from '../lib/complaintService.ts';
import type { PublicComplaintRecord } from '../types/civic.ts';
import { PriorityLabel, StatusLabel } from './StatusViews.tsx';

interface TrackComplaintViewProps {
  initialTrackingId?: string;
}

export const TrackComplaintView: React.FC<TrackComplaintViewProps> = ({ initialTrackingId }) => {
  const [trackingInput, setTrackingInput] = useState(initialTrackingId || '');
  const [tracked, setTracked] = useState<PublicComplaintRecord | null>(null);
  const [isSearching, setIsSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  const [publicFeed, setPublicFeed] = useState<PublicComplaintRecord[]>([]);
  const [loadingFeed, setLoadingFeed] = useState(true);

  const runLookup = async (id: string) => {
    const clean = id.trim().toUpperCase();
    if (!clean) {
      setSearchError('Enter a valid tracking ID such as CS-2026-A1B2C3.');
      return;
    }
    setIsSearching(true);
    setSearchError(null);
    setTracked(null);
    try {
      const res = await trackComplaintById(clean);
      if (!res) {
        setSearchError(`No complaint found with tracking ID "${clean}". Check the code and try again.`);
      } else {
        setTracked(res);
      }
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : 'Unable to look up tracking ID right now.');
    } finally {
      setIsSearching(false);
    }
  };

  useEffect(() => {
    if (initialTrackingId) {
      setTrackingInput(initialTrackingId);
      void runLookup(initialTrackingId);
    }
  }, [initialTrackingId]);

  useEffect(() => {
    let active = true;
    setLoadingFeed(true);
    fetchPublicComplaints()
      .then((items) => {
        if (active) setPublicFeed(items);
      })
      .catch(() => {
        if (active) setPublicFeed([]);
      })
      .finally(() => {
        if (active) setLoadingFeed(false);
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="max-w-5xl mx-auto space-y-8">
      {/* Tracking Search Panel */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 space-y-5">
        <div>
          <h2 className="text-xl font-bold text-slate-900">Track a Civic Complaint</h2>
          <p className="text-sm text-slate-500 mt-1">
            Enter your unique CivicSense tracking ID to inspect live resolution progress and municipal remarks.
          </p>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void runLookup(trackingInput);
          }}
          className="flex flex-col sm:flex-row gap-3"
        >
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={trackingInput}
              onChange={(e) => setTrackingInput(e.target.value.toUpperCase())}
              placeholder="Enter Tracking ID (e.g. CS-2026-8F4A2C)"
              className="w-full min-h-[44px] pl-10 pr-4 py-2.5 rounded-xl border border-slate-200 bg-white font-mono text-sm text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-violet-600/20 focus:border-violet-600"
            />
          </div>
          <button
            type="submit"
            disabled={isSearching}
            className="min-h-[44px] px-6 py-2.5 rounded-xl bg-violet-700 text-white text-sm font-medium hover:bg-violet-800 disabled:opacity-60 transition-colors cursor-pointer shrink-0"
          >
            {isSearching ? 'Looking up...' : 'Track Status'}
          </button>
        </form>

        {searchError && (
          <div className="flex items-start gap-2.5 p-3.5 rounded-xl bg-orange-50 border border-orange-200 text-sm text-orange-900">
            <AlertCircle className="w-4 h-4 text-orange-600 shrink-0 mt-0.5" />
            <span>{searchError}</span>
          </div>
        )}

        {tracked && (
          <div className="pt-4 border-t border-slate-100 space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2.5 text-xs text-slate-500">
                  <span className="font-mono font-semibold text-violet-800 tabular-nums">{tracked.trackingId}</span>
                  <span aria-hidden="true">·</span>
                  <span>{tracked.category}</span>
                  <span aria-hidden="true">·</span>
                  <PriorityLabel priority={tracked.priority} />
                </div>
                <h3 className="text-lg font-bold text-slate-900">{tracked.title}</h3>
                <p className="text-xs text-slate-600 flex items-center gap-1.5">
                  <MapPin className="w-3.5 h-3.5 text-slate-400" />
                  <span>{[tracked.area, tracked.locality].filter(Boolean).join(', ')}</span>
                </p>
              </div>
              <div className="shrink-0">
                <StatusLabel status={tracked.status} />
              </div>
            </div>

            {tracked.imageUrl && (
              <div>
                <img
                  src={tracked.imageUrl}
                  alt={tracked.title}
                  referrerPolicy="no-referrer"
                  className="w-full max-w-sm h-48 object-cover rounded-xl border border-slate-200"
                />
              </div>
            )}

            {tracked.adminRemarks && (
              <div className="rounded-xl bg-violet-50/70 border border-violet-200 p-4 text-sm">
                <p className="text-xs font-semibold text-violet-900 mb-1">Latest Municipal Remark</p>
                <p className="text-slate-800">{tracked.adminRemarks}</p>
              </div>
            )}

            {/* Status Timeline */}
            <div className="space-y-3">
              <h4 className="text-sm font-semibold text-slate-900">Status Timeline</h4>
              <ol className="space-y-3">
                {(tracked.timeline || []).map((entry, idx) => (
                  <li key={`${entry.timestamp}-${idx}`} className="flex items-start gap-3 text-sm">
                    <div className="w-6 h-6 rounded-full bg-violet-100 text-violet-800 flex items-center justify-center text-xs font-semibold shrink-0 mt-0.5 tabular-nums">
                      {idx + 1}
                    </div>
                    <div className="flex-1 min-w-0 pb-3 border-b border-slate-100 last:border-b-0">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <StatusLabel status={entry.status} />
                        <span className="text-xs text-slate-400 tabular-nums flex items-center gap-1">
                          <Clock className="w-3 h-3" />
                          {formatFirestoreDate(entry.timestamp)}
                        </span>
                      </div>
                      <p className="text-slate-700 mt-1 text-xs sm:text-sm">{entry.note}</p>
                      <p className="text-xs text-slate-400 mt-0.5">Updated by {entry.actor}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        )}
      </div>

      {/* Public Community Feed */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-lg font-bold text-slate-900">Public Community Reports</h3>
            <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
              Complaints citizens chose to share publicly (private records are hidden).
            </p>
          </div>
        </div>

        {loadingFeed ? (
          <div className="py-10 flex items-center justify-center text-slate-500 text-sm gap-2">
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>Loading community reports...</span>
          </div>
        ) : publicFeed.length === 0 ? (
          <div className="py-10 text-center text-sm text-slate-500">
            No public civic complaints have been posted yet. Be the first to report a local issue.
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {publicFeed.map((item) => (
              <div
                key={item.trackingId}
                className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    <span className="font-mono font-semibold text-violet-800 tabular-nums">{item.trackingId}</span>
                    <span aria-hidden="true">·</span>
                    <span>{item.category}</span>
                    <span aria-hidden="true">·</span>
                    <span>{item.area}</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">{formatFirestoreDate(item.createdAt)}</span>
                  </div>
                  <p className="font-semibold text-slate-900 truncate">{item.title}</p>
                </div>
                <div className="flex items-center gap-4 shrink-0">
                  <StatusLabel status={item.status} />
                  <button
                    type="button"
                    onClick={() => {
                      setTrackingInput(item.trackingId);
                      void runLookup(item.trackingId);
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }}
                    className="min-h-[40px] px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
                  >
                    Inspect
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
