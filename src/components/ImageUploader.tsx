import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, ImagePlus, RefreshCw, Trash2, UploadCloud, AlertCircle, CheckCircle2, Info } from 'lucide-react';
import { uploadEvidenceImage } from '../lib/apiClient.ts';
import { auth } from '../lib/firebase.ts';
import { validateAndCompressImage, type PreparedImage } from '../lib/imageUtils.ts';

export interface UploadedEvidence {
  url: string;
  storageKey: string;
  provider: string;
  prepared: PreparedImage;
}

interface ImageUploaderProps {
  idToken: string | null;
  storageConfigured: boolean | null;
  value: UploadedEvidence | null;
  onChange: (evidence: UploadedEvidence | null) => void;
  onPreparedChange?: (prepared: PreparedImage | null) => void;
  onRequireSignIn: () => Promise<void> | void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const ImageUploader: React.FC<ImageUploaderProps> = ({
  idToken,
  storageConfigured,
  value,
  onChange,
  onPreparedChange,
  onRequireSignIn,
}) => {
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);

  const [prepared, setPrepared] = useState<PreparedImage | null>(value?.prepared ?? null);
  const [progress, setProgress] = useState<number>(0);
  const [isUploading, setIsUploading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);

  const getFreshToken = useCallback(async (): Promise<string | null> => {
    if (auth.currentUser) {
      try {
        return await auth.currentUser.getIdToken();
      } catch {
        return idToken;
      }
    }
    return idToken;
  }, [idToken]);

  const runUpload = useCallback(
    async (img: PreparedImage) => {
      let activeToken = await getFreshToken();

      if (!activeToken) {
        await onRequireSignIn();
        activeToken = await getFreshToken();
      }

      if (!activeToken) {
        setErrorMsg('Please sign in with Google before uploading evidence photos.');
        setErrorCode('AUTH_REQUIRED');
        return;
      }

      setIsUploading(true);
      setProgress(5);
      setErrorMsg(null);
      setErrorCode(null);

      const res = await uploadEvidenceImage(img.blob, img.filename, activeToken, (pct) => {
        setProgress(pct);
      });

      setIsUploading(false);

      if (!res.ok || !res.data?.url) {
        setErrorMsg(res.error || 'Server or cloud storage error while saving the photo. Please try again.');
        setErrorCode(res.errorCode || 'UPLOAD_FAILED');
        onChange(null);
        return;
      }

      onChange({
        url: res.data.url,
        storageKey: res.data.storageKey,
        provider: res.data.provider,
        prepared: img,
      });
    },
    [getFreshToken, onChange, onRequireSignIn]
  );

  // Automatically upload a selected photo once the user finishes signing in
  useEffect(() => {
    if (idToken && prepared && !value?.url && !isUploading && errorCode === 'AUTH_REQUIRED') {
      void runUpload(prepared);
    }
  }, [idToken, prepared, value?.url, isUploading, errorCode, runUpload]);

  const handleFileSelect = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setErrorMsg(null);
    setErrorCode(null);

    try {
      if (prepared?.previewUrl) {
        URL.revokeObjectURL(prepared.previewUrl);
      }
      const nextPrepared = await validateAndCompressImage(file);
      setPrepared(nextPrepared);
      onPreparedChange?.(nextPrepared);
      await runUpload(nextPrepared);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to process the selected image.';
      setErrorMsg(msg);
      setErrorCode('VALIDATION_ERROR');
    }
  };

  const handleRemove = () => {
    if (prepared?.previewUrl) {
      URL.revokeObjectURL(prepared.previewUrl);
    }
    setPrepared(null);
    onPreparedChange?.(null);
    onChange(null);
    setProgress(0);
    setErrorMsg(null);
    setErrorCode(null);
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <label className="block text-sm font-semibold text-slate-900">
            Evidence Photograph <span className="font-normal text-slate-500">(Optional)</span>
          </label>
          <p className="text-xs text-slate-500 mt-0.5">
            Supports JPG, JPEG, PNG, and WebP. Large photos are safely compressed before upload.
          </p>
        </div>
      </div>

      {storageConfigured === false && (
        <div className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600">
          <Info className="w-4 h-4 text-violet-700 shrink-0 mt-0.5" />
          <span>
            Cloud storage credentials are not yet configured on this server. You can still attach a photo for AI hazard
            inspection or submit your complaint without an uploaded photo URL.
          </span>
        </div>
      )}

      <input
        ref={galleryInputRef}
        type="file"
        accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/jpg,image/png,image/webp"
        className="hidden"
        onChange={handleFileSelect}
        aria-label="Choose evidence photo from gallery"
      />
      <input
        ref={cameraInputRef}
        type="file"
        accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/jpg,image/png,image/webp"
        capture="environment"
        className="hidden"
        onChange={handleFileSelect}
        aria-label="Capture evidence photo with camera"
      />

      {!prepared && (
        <div className="border border-dashed border-slate-300 rounded-2xl bg-slate-50/70 p-5 sm:p-6 text-center space-y-4">
          <div className="mx-auto w-11 h-11 rounded-xl bg-violet-50 border border-violet-100 flex items-center justify-center text-violet-700">
            <UploadCloud className="w-5 h-5" />
          </div>
          <div className="space-y-1">
            <p className="text-sm font-medium text-slate-800">Attach a clear photo of the civic issue</p>
            <p className="text-xs text-slate-500">
              Select from your device gallery or capture directly using your mobile camera.
            </p>
          </div>
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => galleryInputRef.current?.click()}
              className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2.5 rounded-xl bg-violet-700 text-white text-sm font-medium hover:bg-violet-800 transition-colors cursor-pointer"
            >
              <ImagePlus className="w-4 h-4" />
              Choose from Gallery
            </button>
            <button
              type="button"
              onClick={() => cameraInputRef.current?.click()}
              className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2.5 rounded-xl bg-white border border-slate-200 text-slate-700 text-sm font-medium hover:bg-slate-50 transition-colors cursor-pointer"
            >
              <Camera className="w-4 h-4 text-orange-600" />
              Take Photo
            </button>
          </div>
        </div>
      )}

      {prepared && (
        <div className="border border-slate-200 rounded-2xl bg-white overflow-hidden">
          <div className="grid grid-cols-1 sm:grid-cols-[200px_1fr] gap-4 p-4 items-center">
            <div className="aspect-[4/3] w-full rounded-xl overflow-hidden bg-slate-100 border border-slate-200">
              <img
                src={value?.url || prepared.previewUrl}
                alt="Selected civic complaint evidence"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            </div>
            <div className="space-y-3 min-w-0">
              <div className="space-y-1">
                <p className="text-sm font-semibold text-slate-900 truncate">{prepared.filename}</p>
                <p className="text-xs text-slate-500 tabular-nums">
                  {prepared.width}×{prepared.height}px · {formatBytes(prepared.originalBytes)} compressed to{' '}
                  {formatBytes(prepared.compressedBytes)}
                </p>
              </div>

              {isUploading && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs text-violet-700 font-medium">
                    <span>Uploading to persistent cloud storage...</span>
                    <span className="tabular-nums">{progress}%</span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-violet-100 overflow-hidden">
                    <div
                      className="h-full bg-violet-700 transition-all duration-150"
                      style={{ width: `${progress}%` }}
                    />
                  </div>
                </div>
              )}

              {!isUploading && value?.url && (
                <div className="flex items-center gap-2 text-xs font-medium text-emerald-700">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span className="truncate">
                    Stored & verified ({value.provider})
                  </span>
                </div>
              )}

              {!isUploading && errorMsg && (
                <div className="rounded-xl bg-orange-50 border border-orange-200 p-3 space-y-2">
                  <div className="flex items-start gap-2 text-xs text-orange-900">
                    <AlertCircle className="w-4 h-4 text-orange-600 shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <p className="font-semibold">
                        {errorCode === 'STORAGE_NOT_CONFIGURED'
                          ? 'Cloud storage setup required for saving photo'
                          : 'Photo upload did not complete'}
                      </p>
                      <p className="text-orange-800 leading-relaxed">{errorMsg}</p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => void runUpload(prepared)}
                      className="inline-flex items-center gap-1.5 min-h-[40px] px-3 py-1.5 rounded-lg bg-orange-600 text-white text-xs font-medium hover:bg-orange-700 transition-colors cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Retry Upload
                    </button>
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => galleryInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  <ImagePlus className="w-3.5 h-3.5" />
                  Replace Photo
                </button>
                <button
                  type="button"
                  onClick={handleRemove}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-rose-700 hover:bg-rose-50 transition-colors cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Remove
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
