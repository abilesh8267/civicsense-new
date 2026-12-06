import React, { useState } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  Loader2,
  MapPin,
  Send,
  Sparkles,
} from 'lucide-react';
import {
  analyzeComplaintAiApi,
  submitComplaintApi,
  type SubmitComplaintResult,
} from '../lib/apiClient.ts';
import type { PreparedImage } from '../lib/imageUtils.ts';
import {
  CIVIC_CATEGORIES,
  type AiAnalysisResult,
  type CivicCategory,
  type ComplaintLocation,
} from '../types/civic.ts';
import { ImageUploader, type UploadedEvidence } from './ImageUploader.tsx';
import { LocationSelector } from './LocationSelector.tsx';
import { PriorityLabel, StatusLabel } from './StatusViews.tsx';

interface ComplaintWizardProps {
  user: User | null;
  idToken: string | null;
  hasMapsKey: boolean;
  storageConfigured: boolean | null;
  onRequireSignIn: () => Promise<void>;
  onTrackCreated: (trackingId: string) => void;
  onGoMyComplaints: () => void;
}

export const ComplaintWizard: React.FC<ComplaintWizardProps> = ({
  user,
  idToken,
  hasMapsKey,
  storageConfigured,
  onRequireSignIn,
  onTrackCreated,
  onGoMyComplaints,
}) => {
  const [step, setStep] = useState<1 | 2 | 3>(1);

  // Form fields
  const [category, setCategory] = useState<CivicCategory>('Roads & Potholes');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [isPublic, setIsPublic] = useState(true);
  const [evidence, setEvidence] = useState<UploadedEvidence | null>(null);
  const [preparedImage, setPreparedImage] = useState<PreparedImage | null>(null);
  const [location, setLocation] = useState<ComplaintLocation>({
    address: '',
    area: '',
    street: '',
    locality: '',
    landmark: '',
    source: 'manual',
  });

  // Submission & AI state
  const [stepError, setStepError] = useState<string | null>(null);
  const [isAnalyzingPreview, setIsAnalyzingPreview] = useState(false);
  const [aiPreview, setAiPreview] = useState<AiAnalysisResult | null>(null);
  const [aiPreviewError, setAiPreviewError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submittedResult, setSubmittedResult] = useState<SubmitComplaintResult | null>(null);
  const [copiedId, setCopiedId] = useState(false);

  const validateStep1 = (): boolean => {
    if (title.trim().length < 4) {
      setStepError('Please enter a short complaint title (at least 4 characters).');
      return false;
    }
    if (description.trim().length < 10) {
      setStepError('Please describe the civic issue in at least 10 characters.');
      return false;
    }
    setStepError(null);
    return true;
  };

  const validateStep2 = (): boolean => {
    if (location.address.trim().length < 3) {
      setStepError('Please select a location on the map, use GPS, or enter a manual address.');
      return false;
    }
    setStepError(null);
    return true;
  };

  const handleRunAiPreview = async () => {
    if (!validateStep1()) return;
    setIsAnalyzingPreview(true);
    setAiPreviewError(null);
    const res = await analyzeComplaintAiApi({
      title: title.trim(),
      description: description.trim(),
      selectedCategory: category,
      area: location.area || location.locality || undefined,
      lat: location.lat,
      lng: location.lng,
      imageBase64: preparedImage?.base64,
      imageMimeType: preparedImage?.mimeType,
    });
    setIsAnalyzingPreview(false);
    if (!res.ok || !res.data) {
      setAiPreviewError(res.error || 'AI pre-assessment is unavailable right now.');
      return;
    }
    setAiPreview(res.data);
  };

  const handleSubmit = async () => {
    if (isSubmitting) return;
    if (!validateStep1() || !validateStep2()) return;

    if (!user || !idToken) {
      setSubmitError('Please sign in with Google to verify your submission and receive a tracking ID.');
      await onRequireSignIn();
      return;
    }

    setIsSubmitting(true);
    setSubmitError(null);

    try {
      const freshToken = await user.getIdToken();
      const res = await submitComplaintApi(
        {
          category,
          title: title.trim(),
          description: description.trim(),
          location,
          imageUrl: evidence?.url,
          imageStorageProvider: evidence?.provider,
          imageBase64: preparedImage?.base64,
          imageMimeType: preparedImage?.mimeType,
          isPublic,
        },
        freshToken
      );

      if (!res.ok || !res.data?.trackingId) {
        setSubmitError(res.error || 'Unable to register complaint. Please check your details and retry.');
        setIsSubmitting(false);
        return;
      }

      setSubmittedResult(res.data);
      setIsSubmitting(false);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Network failure while submitting complaint.');
      setIsSubmitting(false);
    }
  };

  const resetWizard = () => {
    setStep(1);
    setCategory('Roads & Potholes');
    setTitle('');
    setDescription('');
    setIsPublic(true);
    setEvidence(null);
    setPreparedImage(null);
    setLocation({
      address: '',
      area: '',
      street: '',
      locality: '',
      landmark: '',
      source: 'manual',
    });
    setAiPreview(null);
    setAiPreviewError(null);
    setSubmittedResult(null);
    setSubmitError(null);
    setStepError(null);
  };

  if (submittedResult) {
    return (
      <div className="max-w-2xl mx-auto bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 space-y-6">
        <div className="flex items-start gap-4">
          <div className="w-11 h-11 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-center text-emerald-700 shrink-0">
            <CheckCircle2 className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <h2 className="text-xl font-bold text-slate-900">Complaint Registered Successfully</h2>
            <p className="text-sm text-slate-600">
              Your complaint has been saved permanently to the municipal database and queued for review.
            </p>
          </div>
        </div>

        <div className="rounded-xl bg-violet-50/80 border border-violet-200 p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <p className="text-xs font-medium text-violet-800">Unique Tracking ID</p>
            <p className="text-2xl font-mono font-bold text-violet-950 tracking-tight tabular-nums mt-0.5">
              {submittedResult.trackingId}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard?.writeText(submittedResult.trackingId);
              setCopiedId(true);
              setTimeout(() => setCopiedId(false), 2000);
            }}
            className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2 rounded-xl bg-white border border-violet-200 text-violet-900 text-sm font-medium hover:bg-violet-100 transition-colors cursor-pointer"
          >
            <Copy className="w-4 h-4" />
            <span>{copiedId ? 'Copied' : 'Copy ID'}</span>
          </button>
        </div>

        <div className="border-t border-slate-100 pt-4 space-y-3 text-sm">
          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
            <StatusLabel status="submitted" />
            <span aria-hidden="true">·</span>
            <PriorityLabel priority={submittedResult.priority as 'low' | 'medium' | 'high' | 'critical'} />
            <span aria-hidden="true">·</span>
            <span>{category}</span>
          </div>
          <p className="font-semibold text-slate-900">{title}</p>
          <p className="text-slate-600 text-xs">{location.address}</p>

          {submittedResult.aiAnalysis?.status === 'completed' && (
            <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 space-y-1.5 text-xs">
              <p className="font-semibold text-slate-800 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-violet-700" />
                AI Triage Summary (Severity {submittedResult.aiAnalysis.severityScore}/100)
              </p>
              {submittedResult.aiAnalysis.visionFindings && (
                <p className="text-slate-600">{submittedResult.aiAnalysis.visionFindings}</p>
              )}
            </div>
          )}
        </div>

        <div className="flex flex-col sm:flex-row gap-3 pt-2">
          <button
            type="button"
            onClick={() => onTrackCreated(submittedResult.trackingId)}
            className="flex-1 min-h-[44px] px-4 py-2.5 rounded-xl bg-violet-700 text-white text-sm font-medium hover:bg-violet-800 transition-colors cursor-pointer"
          >
            Track Complaint Status
          </button>
          <button
            type="button"
            onClick={onGoMyComplaints}
            className="flex-1 min-h-[44px] px-4 py-2.5 rounded-xl border border-slate-200 bg-white text-slate-800 text-sm font-medium hover:bg-slate-50 transition-colors cursor-pointer"
          >
            View My Complaints
          </button>
          <button
            type="button"
            onClick={resetWizard}
            className="min-h-[44px] px-4 py-2.5 rounded-xl border border-slate-200 bg-slate-50 text-slate-700 text-sm font-medium hover:bg-slate-100 transition-colors cursor-pointer"
          >
            Report Another
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      {/* Stepper Header */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5">
        <div className="grid grid-cols-3 gap-2 sm:gap-4">
          {[
            { num: 1 as const, label: '1. Issue & Photo' },
            { num: 2 as const, label: '2. Location' },
            { num: 3 as const, label: '3. Review & Submit' },
          ].map((item) => {
            const active = step === item.num;
            const completed = step > item.num;
            return (
              <button
                key={item.num}
                type="button"
                onClick={() => {
                  if (item.num < step) {
                    setStepError(null);
                    setStep(item.num);
                  }
                }}
                className={`min-h-[44px] px-3 py-2 rounded-xl text-xs sm:text-sm font-medium text-center transition-colors whitespace-nowrap truncate ${
                  active
                    ? 'bg-violet-700 text-white'
                    : completed
                    ? 'bg-violet-50 text-violet-800 border border-violet-200 cursor-pointer'
                    : 'bg-slate-50 text-slate-500 border border-slate-200'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Main Step Card */}
      <div className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-8 space-y-6">
        {stepError && (
          <div className="flex items-start gap-2.5 p-3.5 rounded-xl bg-orange-50 border border-orange-200 text-xs sm:text-sm text-orange-900">
            <AlertCircle className="w-4 h-4 text-orange-600 shrink-0 mt-0.5" />
            <span>{stepError}</span>
          </div>
        )}

        {step === 1 && (
          <div className="space-y-6">
            <div>
              <h2 className="text-lg font-bold text-slate-900">Describe the Civic Issue</h2>
              <p className="text-sm text-slate-500 mt-1">
                Provide clear details and an optional photograph so municipal crews can respond quickly.
              </p>
            </div>

            <div>
              <label className="block text-sm font-semibold text-slate-900 mb-2">Category *</label>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                {CIVIC_CATEGORIES.map((cat) => {
                  const selected = category === cat;
                  return (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setCategory(cat)}
                      className={`min-h-[44px] px-3.5 py-2.5 rounded-xl text-left text-xs sm:text-sm font-medium border transition-colors cursor-pointer ${
                        selected
                          ? 'bg-violet-50 border-violet-600 text-violet-900'
                          : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {cat}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label htmlFor="cmp-title" className="block text-sm font-semibold text-slate-900 mb-1.5">
                Complaint Title *
              </label>
              <input
                id="cmp-title"
                type="text"
                maxLength={160}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Deep pothole near school crosswalk causing traffic hazard"
                className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-violet-600/20 focus:border-violet-600"
              />
            </div>

            <div>
              <label htmlFor="cmp-desc" className="block text-sm font-semibold text-slate-900 mb-1.5">
                Detailed Description *
              </label>
              <textarea
                id="cmp-desc"
                rows={4}
                maxLength={2500}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Explain what is damaged or unsafe, how long it has persisted, and any immediate hazards..."
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-violet-600/20 focus:border-violet-600"
              />
              <p className="text-xs text-slate-400 mt-1 text-right tabular-nums">{description.length}/2500</p>
            </div>

            <ImageUploader
              idToken={idToken}
              storageConfigured={storageConfigured}
              value={evidence}
              onChange={setEvidence}
              onPreparedChange={setPreparedImage}
              onRequireSignIn={() => void onRequireSignIn()}
            />

            <div className="pt-2 border-t border-slate-100 flex items-center justify-between gap-4">
              <div className="flex items-start gap-2.5">
                {isPublic ? (
                  <Eye className="w-4 h-4 text-violet-700 mt-0.5 shrink-0" />
                ) : (
                  <EyeOff className="w-4 h-4 text-slate-500 mt-0.5 shrink-0" />
                )}
                <div>
                  <p className="text-sm font-medium text-slate-900">
                    {isPublic ? 'Show on Public Community Feed' : 'Keep Complaint Private'}
                  </p>
                  <p className="text-xs text-slate-500">
                    Your email and personal account details are always kept private.
                  </p>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={isPublic}
                onClick={() => setIsPublic((p) => !p)}
                className={`min-h-[36px] px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer shrink-0 ${
                  isPublic
                    ? 'bg-violet-100 text-violet-900 border border-violet-300'
                    : 'bg-slate-100 text-slate-700 border border-slate-200'
                }`}
              >
                {isPublic ? 'Public' : 'Private'}
              </button>
            </div>

            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={() => {
                  if (validateStep1()) setStep(2);
                }}
                className="inline-flex items-center justify-center gap-2 min-h-[44px] px-6 py-2.5 rounded-xl bg-violet-700 text-white text-sm font-medium hover:bg-violet-800 transition-colors cursor-pointer"
              >
                <span>Continue to Location</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-6">
            <LocationSelector value={location} onChange={setLocation} hasMapsKey={hasMapsKey} />

            <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-between gap-3 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => {
                  setStepError(null);
                  setStep(1);
                }}
                className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-2.5 rounded-xl border border-slate-200 bg-white text-slate-700 text-sm font-medium hover:bg-slate-50 transition-colors cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>Back</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (validateStep2()) setStep(3);
                }}
                className="inline-flex items-center justify-center gap-2 min-h-[44px] px-6 py-2.5 rounded-xl bg-violet-700 text-white text-sm font-medium hover:bg-violet-800 transition-colors cursor-pointer"
              >
                <span>Review Complaint</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-6">
            <div>
              <h2 className="text-lg font-bold text-slate-900">Review & Submit Complaint</h2>
              <p className="text-sm text-slate-500 mt-1">
                Verify your report details before sending them to the municipal system.
              </p>
            </div>

            <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 sm:p-5 space-y-4 text-sm">
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                <span className="font-medium text-violet-800">{category}</span>
                <span aria-hidden="true">·</span>
                <span>{isPublic ? 'Public Community Feed' : 'Private Record'}</span>
                <span aria-hidden="true">·</span>
                <span>Location via {location.source.toUpperCase()}</span>
              </div>

              <div>
                <h3 className="text-base font-bold text-slate-900">{title}</h3>
                <p className="text-slate-700 mt-1.5 leading-relaxed whitespace-pre-line">{description}</p>
              </div>

              <div className="pt-3 border-t border-slate-200/80 flex items-start gap-2.5 text-xs text-slate-600">
                <MapPin className="w-4 h-4 text-violet-700 shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <p className="font-medium text-slate-900">{location.address}</p>
                  {(location.area || location.locality || location.landmark) && (
                    <p>
                      {[location.area, location.street, location.locality, location.landmark]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  )}
                  {typeof location.lat === 'number' && typeof location.lng === 'number' && (
                    <p className="font-mono tabular-nums text-slate-500">
                      GPS: {location.lat.toFixed(6)}, {location.lng.toFixed(6)}
                    </p>
                  )}
                </div>
              </div>

              {evidence?.url && (
                <div className="pt-3 border-t border-slate-200/80 space-y-2">
                  <p className="text-xs font-medium text-emerald-700">
                    Uploaded Evidence Verified ({evidence.provider})
                  </p>
                  <img
                    src={evidence.url}
                    alt="Uploaded complaint evidence preview"
                    referrerPolicy="no-referrer"
                    className="w-44 h-32 object-cover rounded-xl border border-slate-200"
                  />
                </div>
              )}

              {!evidence?.url && preparedImage && (
                <div className="pt-3 border-t border-slate-200/80 text-xs text-orange-800">
                  Note: Local photo was inspected for AI preview, but cloud storage upload was not completed. Submitting
                  will save this complaint without a persistent photo URL.
                </div>
              )}
            </div>

            {/* Optional AI Pre-Assessment */}
            <div className="rounded-xl border border-violet-200 bg-violet-50/50 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-semibold text-violet-950">
                  <Sparkles className="w-4 h-4 text-violet-700" />
                  <span>AI Priority & Hazard Pre-Check</span>
                </div>
                <button
                  type="button"
                  onClick={() => void handleRunAiPreview()}
                  disabled={isAnalyzingPreview}
                  className="min-h-[40px] px-3.5 py-1.5 rounded-lg bg-white border border-violet-200 text-xs font-medium text-violet-900 hover:bg-violet-100 disabled:opacity-60 transition-colors cursor-pointer"
                >
                  {isAnalyzingPreview ? 'Analyzing...' : aiPreview ? 'Re-run AI Check' : 'Run AI Pre-Check'}
                </button>
              </div>

              {aiPreview && (
                <div className="text-xs space-y-1.5 text-slate-700">
                  <div className="flex flex-wrap items-center gap-2">
                    <PriorityLabel priority={aiPreview.recommendedPriority || 'medium'} />
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums font-medium">
                      Severity {aiPreview.severityScore}/100 ({aiPreview.severityLabel})
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">
                      Suggested: {aiPreview.detectedCategory} ({Math.round((aiPreview.confidence || 0) * 100)}%)
                    </span>
                  </div>
                  {aiPreview.visionFindings && <p className="text-slate-600">{aiPreview.visionFindings}</p>}
                  {aiPreview.explainabilityReasons && aiPreview.explainabilityReasons.length > 0 && (
                    <ul className="list-disc pl-4 space-y-0.5 text-slate-600">
                      {aiPreview.explainabilityReasons.map((r, i) => (
                        <li key={i}>{r}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {aiPreviewError && <p className="text-xs text-orange-800">{aiPreviewError}</p>}
            </div>

            {!user && (
              <div className="rounded-xl bg-amber-50 border border-amber-200 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <p className="text-xs sm:text-sm text-amber-950">
                  Sign in with Google so your complaint is linked securely to your My Complaints tracker.
                </p>
                <button
                  type="button"
                  onClick={() => void onRequireSignIn()}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-900 text-white text-xs sm:text-sm font-medium hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
                >
                  Sign In with Google
                </button>
              </div>
            )}

            {submitError && (
              <div className="flex items-start gap-2.5 p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-xs sm:text-sm text-rose-900">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <span>{submitError}</span>
              </div>
            )}

            <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-between gap-3 pt-2 border-t border-slate-100">
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => {
                  setSubmitError(null);
                  setStep(2);
                }}
                className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-2.5 rounded-xl border border-slate-200 bg-white text-slate-700 text-sm font-medium hover:bg-slate-50 disabled:opacity-50 transition-colors cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>Edit Location</span>
              </button>

              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => void handleSubmit()}
                className="inline-flex items-center justify-center gap-2 min-h-[48px] px-6 py-3 rounded-xl bg-violet-700 text-white text-sm font-semibold hover:bg-violet-800 disabled:opacity-60 transition-colors cursor-pointer"
              >
                {isSubmitting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Saving Complaint...</span>
                  </>
                ) : (
                  <>
                    <Send className="w-4 h-4" />
                    <span>Submit Complaint</span>
                  </>
                )}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
