'use client'
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  FaBroadcastTower,
  FaCheckCircle,
  FaDesktop,
  FaExclamationTriangle,
  FaEyeSlash,
  FaImage,
  FaInfoCircle,
  FaMinusCircle,
  FaRedo,
  FaShieldAlt,
  FaStopCircle,
  FaSyncAlt,
  FaTimesCircle,
  FaTrash,
  FaUpload,
} from 'react-icons/fa';
import { extractApiErrorMessage } from './scanUtils';
import {
  JPEG_QUALITY,
  LIVE_AUTO_INTERVAL_MS,
  LIVE_MANUAL_MIN_GAP_MS,
  MAX_COMPRESSED_SIDE_PX,
  SCREEN_CHECK_TIMEOUT_MS,
  SCREEN_SCORE_LEGEND,
  captureVideoFrameBlob,
  compressImageFile,
  computeFrameSignature,
  formatBytes,
  formatUpdatedAgo,
  getOrCreateClientId,
  getScreenVerdictTheme,
  hasFrameChanged,
  validateScreenshotFile,
} from './screenCheckUtils';

function renderCheckBadge(status) {
  switch (status) {
    case 'pass':
      return {
        icon: <FaCheckCircle className="text-success text-base shrink-0 mt-0.5" aria-hidden="true" />,
        label: 'Pass',
        pill: 'bg-success/15 text-success',
      };
    case 'warning':
      return {
        icon: <FaExclamationTriangle className="text-warning text-base shrink-0 mt-0.5" aria-hidden="true" />,
        label: 'Warning',
        pill: 'bg-warning/15 text-warning',
      };
    case 'fail':
      return {
        icon: <FaTimesCircle className="text-error text-base shrink-0 mt-0.5" aria-hidden="true" />,
        label: 'Fail',
        pill: 'bg-error/15 text-error',
      };
    case 'not_visible':
      return {
        icon: <FaEyeSlash className="text-neutral-content/70 text-base shrink-0 mt-0.5" aria-hidden="true" />,
        label: 'Not visible',
        pill: 'bg-white/10 text-neutral-content/80',
      };
    default:
      return {
        icon: <FaMinusCircle className="text-neutral-content/60 text-base shrink-0 mt-0.5" aria-hidden="true" />,
        label: 'Not applicable',
        pill: 'bg-white/10 text-neutral-content/70',
      };
  }
}

function renderVerdictIcon(verdict) {
  switch (verdict) {
    case 'official_looking':
      return <FaCheckCircle className="text-success text-2xl shrink-0" aria-hidden="true" />;
    case 'suspicious':
      return <FaExclamationTriangle className="text-warning text-2xl shrink-0" aria-hidden="true" />;
    case 'likely_scam':
      return <FaTimesCircle className="text-error text-2xl shrink-0" aria-hidden="true" />;
    default:
      return <FaInfoCircle className="text-info text-2xl shrink-0" aria-hidden="true" />;
  }
}

const LiveScreenCheckPanel = ({ apiBaseUrl, onSwitchToLinkScan }) => {
  // Credits state (synced with server; persisted across tab switches)
  const [credits, setCredits] = useState({
    remaining: 20,
    limit: 20,
    used: 0,
    liveChecksUsed: 0,
  });

  // Live screen share state
  const [supportsScreenShare, setSupportsScreenShare] = useState(false);
  const [isSharing, setIsSharing] = useState(false);
  const [sharingStoppedNote, setSharingStoppedNote] = useState(false);
  const [isLiveChecking, setIsLiveChecking] = useState(false);
  const [liveChecksUsed, setLiveChecksUsed] = useState(0);
  const [liveStatusHint, setLiveStatusHint] = useState('');
  const [lastUpdatedMs, setLastUpdatedMs] = useState(null);
  const [nowTickMs, setNowTickMs] = useState(Date.now());

  // Fallback screenshot upload state
  const [selectedFile, setSelectedFile] = useState(null);
  const [previewUrl, setPreviewUrl] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const [optionalUrl, setOptionalUrl] = useState('');
  const [isUploadingScan, setIsUploadingScan] = useState(false);

  // Shared result & error state
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);

  // Refs for live stream, canvases, timers, and race guards
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const captureCanvasRef = useRef(null);
  const sampleCanvasRef = useRef(null);
  const autoIntervalRef = useRef(null);
  const liveSessionIdRef = useRef('');
  const lastAnalysedSigRef = useRef(null);
  const lastAnalysisStartMsRef = useRef(0);
  const liveInFlightRef = useRef(false);
  const liveAbortRef = useRef(null);
  const uploadAbortRef = useRef(null);
  const fileInputRef = useRef(null);
  const isMountedRef = useRef(true);

  const clientIdRef = useRef('anonymous');

  const fetchCredits = useCallback(async () => {
    try {
      const res = await fetch(`${apiBaseUrl}/api/deep-check/credits`, {
        headers: { 'x-client-id': clientIdRef.current },
      });
      if (res.ok) {
        const data = await res.json();
        if (data?.credits && isMountedRef.current) {
          setCredits((prev) => ({ ...prev, ...data.credits }));
        }
      }
    } catch {
      // Non-fatal: credits will also sync on first scan
    }
  }, [apiBaseUrl]);

  useEffect(() => {
    isMountedRef.current = true;
    clientIdRef.current = getOrCreateClientId();
    const canShare =
      typeof navigator !== 'undefined' &&
      Boolean(navigator.mediaDevices?.getDisplayMedia);
    setSupportsScreenShare(canShare);
    fetchCredits();

    return () => {
      isMountedRef.current = false;
    };
  }, [fetchCredits]);

  // Update "Updated Xs ago" label periodically while a live timestamp exists
  useEffect(() => {
    if (!lastUpdatedMs) return undefined;
    const timer = setInterval(() => {
      setNowTickMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [lastUpdatedMs]);

  // Clean up local preview object URL on change/unmount
  useEffect(() => {
    return () => {
      if (previewUrl) {
        URL.revokeObjectURL(previewUrl);
      }
    };
  }, [previewUrl]);

  const stopScreenSharing = useCallback((showStoppedNote = true) => {
    if (autoIntervalRef.current) {
      clearInterval(autoIntervalRef.current);
      autoIntervalRef.current = null;
    }
    if (liveAbortRef.current) {
      liveAbortRef.current.abort();
      liveAbortRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // ignore
        }
      });
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    liveInFlightRef.current = false;
    lastAnalysedSigRef.current = null;

    if (isMountedRef.current) {
      setIsSharing(false);
      setIsLiveChecking(false);
      setLiveStatusHint('');
      if (showStoppedNote) {
        setSharingStoppedNote(true);
      }
    }
  }, []);

  // Ensure capture & uploads abort cleanly on page unload or unmount
  useEffect(() => {
    const onPageLeave = () => {
      stopScreenSharing(false);
      if (uploadAbortRef.current) {
        uploadAbortRef.current.abort();
      }
    };
    window.addEventListener('beforeunload', onPageLeave);
    return () => {
      window.removeEventListener('beforeunload', onPageLeave);
      onPageLeave();
    };
  }, [stopScreenSharing]);

  const sendScreenshotForAnalysis = useCallback(
    async ({ imageBlob, mode, liveSessionId, signal }) => {
      const formData = new FormData();
      formData.append('image', imageBlob, 'screen-check.jpg');
      formData.append('mode', mode);
      if (liveSessionId) {
        formData.append('liveSessionId', liveSessionId);
      }
      if (optionalUrl.trim()) {
        formData.append('url', optionalUrl.trim());
      }

      const response = await fetch(`${apiBaseUrl}/api/deep-check/screenshot`, {
        method: 'POST',
        headers: {
          'x-client-id': clientIdRef.current,
        },
        body: formData,
        signal,
      });

      const rawText = await response.text();
      let data = null;
      if (rawText) {
        try {
          data = JSON.parse(rawText);
        } catch {
          data = null;
        }
      }

      if (data?.credits && isMountedRef.current) {
        setCredits((prev) => ({ ...prev, ...data.credits }));
      }

      if (!response.ok) {
        const message = extractApiErrorMessage(
          data,
          rawText,
          response.status,
          response.statusText
        );
        const err = new Error(message);
        err.status = response.status;
        throw err;
      }

      if (!data || !data.verdict || !Array.isArray(data.checks)) {
        throw new Error('The analysis server returned an unexpected response.');
      }

      return data;
    },
    [apiBaseUrl, optionalUrl]
  );

  const analyseLiveFrame = useCallback(
    async (manual = false) => {
      const videoEl = videoRef.current;
      if (!streamRef.current || !videoEl || videoEl.readyState < 2) {
        return;
      }
      if (liveInFlightRef.current) {
        return;
      }

      const now = Date.now();
      if (manual && now - lastAnalysisStartMsRef.current < LIVE_MANUAL_MIN_GAP_MS) {
        const waitSec = Math.ceil(
          (LIVE_MANUAL_MIN_GAP_MS - (now - lastAnalysisStartMsRef.current)) / 1000
        );
        setLiveStatusHint(`Please wait ${waitSec}s before running another manual check.`);
        return;
      }

      if (!captureCanvasRef.current) {
        captureCanvasRef.current = document.createElement('canvas');
      }
      if (!sampleCanvasRef.current) {
        sampleCanvasRef.current = document.createElement('canvas');
      }

      const nextSig = computeFrameSignature(videoEl, sampleCanvasRef.current);
      if (!manual && !hasFrameChanged(lastAnalysedSigRef.current, nextSig)) {
        setLiveStatusHint('Screen unchanged - skipping duplicate check.');
        return;
      }

      liveInFlightRef.current = true;
      lastAnalysisStartMsRef.current = now;
      setIsLiveChecking(true);
      setLiveStatusHint('');
      setError(null);

      const controller = new AbortController();
      liveAbortRef.current = controller;
      let didTimeout = false;
      const timeoutId = setTimeout(() => {
        didTimeout = true;
        controller.abort();
      }, SCREEN_CHECK_TIMEOUT_MS);

      try {
        const frameBlob = await captureVideoFrameBlob(
          videoEl,
          captureCanvasRef.current,
          MAX_COMPRESSED_SIDE_PX,
          JPEG_QUALITY
        );

        const data = await sendScreenshotForAnalysis({
          imageBlob: frameBlob,
          mode: 'live',
          liveSessionId: liveSessionIdRef.current,
          signal: controller.signal,
        });

        clearTimeout(timeoutId);
        if (!isMountedRef.current || !streamRef.current) return;

        lastAnalysedSigRef.current = nextSig;
        const completedAt = Date.now();
        setLastUpdatedMs(completedAt);
        setNowTickMs(completedAt);
        setResult(data);

        if (typeof data?.credits?.liveChecksUsed === 'number') {
          setLiveChecksUsed(data.credits.liveChecksUsed);
        }
      } catch (err) {
        clearTimeout(timeoutId);
        if (!isMountedRef.current) return;

        const isAbortedByStop = !streamRef.current && err?.name === 'AbortError' && !didTimeout;
        if (isAbortedByStop) return;

        const message = didTimeout
          ? 'Live frame check timed out - please try again.'
          : err?.message || 'Could not analyse the live screen frame.';

        console.error('Live frame analysis failed:', { status: err?.status, message });
        setError({ message, isTimeout: didTimeout, source: 'live' });

        if (err?.status === 429) {
          stopScreenSharing(true);
        }
      } finally {
        clearTimeout(timeoutId);
        liveAbortRef.current = null;
        liveInFlightRef.current = false;
        if (isMountedRef.current) {
          setIsLiveChecking(false);
        }
      }
    },
    [sendScreenshotForAnalysis, stopScreenSharing]
  );

  // Attach MediaStream to <video> and start 5s change-detection polling when sharing starts
  useEffect(() => {
    if (!isSharing || !streamRef.current || !videoRef.current) return undefined;

    const videoEl = videoRef.current;
    videoEl.srcObject = streamRef.current;

    const startInitialCheck = () => {
      videoEl.play().catch(() => {});
      setTimeout(() => {
        if (streamRef.current) {
          analyseLiveFrame(false);
        }
      }, 350);
    };

    if (videoEl.readyState >= 2) {
      startInitialCheck();
    } else {
      videoEl.addEventListener('loadedmetadata', startInitialCheck, { once: true });
    }

    autoIntervalRef.current = setInterval(() => {
      analyseLiveFrame(false);
    }, LIVE_AUTO_INTERVAL_MS);

    return () => {
      videoEl.removeEventListener('loadedmetadata', startInitialCheck);
      if (autoIntervalRef.current) {
        clearInterval(autoIntervalRef.current);
        autoIntervalRef.current = null;
      }
    };
  }, [isSharing, analyseLiveFrame]);

  const handleStartScreenShare = async () => {
    if (!supportsScreenShare || isSharing) return;

    if (credits.remaining <= 0) {
      setError({
        message:
          'Daily Live Screen Check limit reached (0 credits remaining). Please try again tomorrow.',
        isTimeout: false,
        source: 'live',
      });
      return;
    }

    setError(null);
    setSharingStoppedNote(false);
    setLiveStatusHint('');

    let stream = null;
    try {
      try {
        stream = await navigator.mediaDevices.getDisplayMedia({
          video: { displaySurface: 'browser' },
          audio: false,
          preferCurrentTab: false,
        });
      } catch (constraintErr) {
        if (
          constraintErr?.name === 'NotAllowedError' ||
          constraintErr?.name === 'AbortError'
        ) {
          throw constraintErr;
        }
        stream = await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: false,
        });
      }
    } catch (err) {
      // Quietly return when user cancels the browser screen picker
      if (
        err?.name === 'NotAllowedError' ||
        err?.name === 'AbortError' ||
        err?.name === 'NotFoundError'
      ) {
        return;
      }
      setError({
        message: err?.message || 'Could not start screen sharing.',
        isTimeout: false,
        source: 'live',
      });
      return;
    }

    const [videoTrack] = stream.getVideoTracks();
    if (!videoTrack) {
      stream.getTracks().forEach((t) => t.stop());
      setError({
        message: 'No video track was shared. Please select a tab, window, or screen.',
        isTimeout: false,
        source: 'live',
      });
      return;
    }

    liveSessionIdRef.current = `live-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    lastAnalysedSigRef.current = null;
    lastAnalysisStartMsRef.current = 0;
    streamRef.current = stream;
    setLiveChecksUsed(0);
    setLastUpdatedMs(null);
    setResult(null);

    videoTrack.addEventListener('ended', () => {
      stopScreenSharing(true);
    });

    setIsSharing(true);
  };

  const handleFileSelection = (file) => {
    setError(null);
    if (!file) return;

    const validation = validateScreenshotFile(file);
    if (!validation.valid) {
      setError({ message: validation.error, isTimeout: false, source: 'upload' });
      return;
    }

    try {
      const nextPreview = URL.createObjectURL(file);
      setSelectedFile(file);
      setPreviewUrl(nextPreview);
      setResult(null);
      setSharingStoppedNote(false);
    } catch {
      setError({
        message: 'Could not preview the selected image. Please try another file.',
        isTimeout: false,
        source: 'upload',
      });
    }
  };

  const handleRemoveImage = () => {
    setSelectedFile(null);
    setPreviewUrl('');
    setError(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleResetPanel = () => {
    handleRemoveImage();
    setResult(null);
    setSharingStoppedNote(false);
    setLastUpdatedMs(null);
  };

  const handleCheckScreenshot = async (e) => {
    if (e) e.preventDefault();
    if (isUploadingScan || !selectedFile) return;

    const validation = validateScreenshotFile(selectedFile);
    if (!validation.valid) {
      setError({ message: validation.error, isTimeout: false, source: 'upload' });
      return;
    }

    if (credits.remaining <= 0) {
      setError({
        message:
          'Daily Live Screen Check limit reached (0 credits remaining). Please try again tomorrow.',
        isTimeout: false,
        source: 'upload',
      });
      return;
    }

    setIsUploadingScan(true);
    setError(null);
    setSharingStoppedNote(false);

    let compressedBlob;
    try {
      compressedBlob = await compressImageFile(
        selectedFile,
        MAX_COMPRESSED_SIDE_PX,
        JPEG_QUALITY
      );
    } catch (compressErr) {
      setIsUploadingScan(false);
      setError({
        message:
          compressErr?.message ||
          'Could not process this image in your browser. Please try another screenshot.',
        isTimeout: false,
        source: 'upload',
      });
      return;
    }

    const controller = new AbortController();
    uploadAbortRef.current = controller;
    let didTimeout = false;
    const timeoutId = setTimeout(() => {
      didTimeout = true;
      controller.abort();
    }, SCREEN_CHECK_TIMEOUT_MS);

    try {
      const data = await sendScreenshotForAnalysis({
        imageBlob: compressedBlob,
        mode: 'upload',
        liveSessionId: null,
        signal: controller.signal,
      });

      clearTimeout(timeoutId);
      if (!isMountedRef.current) return;

      setResult(data);
      setLastUpdatedMs(Date.now());
      setNowTickMs(Date.now());
    } catch (err) {
      clearTimeout(timeoutId);
      if (!isMountedRef.current) return;

      const message = didTimeout
        ? 'Screenshot check timed out - please try again.'
        : err?.message || 'Could not analyse the screenshot. Please try again.';

      console.error('Screenshot analysis failed:', { status: err?.status, message });
      setError({
        message,
        isTimeout: didTimeout,
        source: 'upload',
      });
    } finally {
      clearTimeout(timeoutId);
      uploadAbortRef.current = null;
      if (isMountedRef.current) {
        setIsUploadingScan(false);
      }
    }
  };

  const verdictTheme = result ? getScreenVerdictTheme(result.verdict) : null;
  const showScore =
    result &&
    result.verdict !== 'not_applicable' &&
    result.verdict !== 'unreadable' &&
    typeof result.riskScore === 'number';

  return (
    <div className="space-y-6">
      {/* 3.2 a) Short heading and one-line explanation + Credits bar */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-xl sm:text-2xl font-bold text-neutral-content">
            Live Screen Check
          </h3>
          <p className="mt-1 text-sm sm:text-base text-neutral-content/85">
            Share your screen showing the suspicious banking page or app screen (for example a
            bKash or bank app you are not sure about). We will check live whether it looks official
            or like a scam - no link needed.
          </p>
        </div>

        <div className="shrink-0 flex flex-wrap items-center gap-2">
          <span className="badge badge-outline border-primary/50 text-primary font-semibold px-3 py-3 text-xs">
            Credits left: {credits.remaining} / {credits.limit}
          </span>
        </div>
      </div>

      {/* 3.2 a2) HEADLINE ACTION - Live Screen Share */}
      <div className="rounded-2xl border border-primary/30 bg-primary/5 p-4 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <FaBroadcastTower className="text-primary" aria-hidden="true" />
              <span className="font-bold text-base sm:text-lg text-neutral-content">
                Live Screen Share
              </span>
              {isSharing && (
                <span className="badge badge-success badge-sm font-bold gap-1.5 py-2.5">
                  <span className="w-2 h-2 rounded-full bg-current animate-ping" />
                  LIVE - checking
                </span>
              )}
              {isSharing && isLiveChecking && (
                <span className="inline-flex items-center gap-1.5 text-xs text-primary font-medium">
                  <span className="loading loading-spinner loading-xs" />
                  Checking...
                </span>
              )}
            </div>
            <p className="text-xs text-neutral-content/80">
              Live mode credits: starting a live session uses 1 credit and includes up to 10
              analysed screens; each additional analysed screen after 10 uses 1 credit. Unchanged,
              non-banking, unreadable, or failed checks cost 0 credits.
            </p>
          </div>

          {isSharing && (
            <span className="badge badge-ghost border border-white/15 font-mono text-xs py-2.5 shrink-0">
              Live checks used: {liveChecksUsed}
            </span>
          )}
        </div>

        {supportsScreenShare ? (
          !isSharing ? (
            <button
              type="button"
              onClick={handleStartScreenShare}
              disabled={credits.remaining <= 0}
              className="btn btn-primary btn-lg w-full font-bold gap-2"
            >
              <FaDesktop />
              Share Screen &amp; Check Live
            </button>
          ) : (
            <div className="space-y-4">
              {/* Live preview thumbnail + controls */}
              <div className="flex flex-col sm:flex-row items-center gap-4 rounded-xl bg-base-300/70 border border-white/10 p-3">
                <video
                  ref={videoRef}
                  muted
                  playsInline
                  autoPlay
                  aria-label="Live shared screen preview"
                  className="w-full sm:w-44 h-28 object-contain rounded-lg bg-black border border-white/10 shrink-0"
                />
                <div className="flex-1 min-w-0 w-full space-y-3 text-center sm:text-left">
                  <p className="text-xs text-neutral-content/80">
                    Switch to the suspicious tab, window, or phone-mirroring window. Deep Check AI
                    checks every 5 seconds only when the screen changes.
                  </p>
                  {liveStatusHint && (
                    <p className="text-xs text-info">{liveStatusHint}</p>
                  )}
                  <div className="flex flex-col sm:flex-row gap-2">
                    <button
                      type="button"
                      onClick={() => analyseLiveFrame(true)}
                      disabled={isLiveChecking}
                      className="btn btn-outline btn-primary btn-sm flex-1 gap-1.5"
                    >
                      <FaSyncAlt className={isLiveChecking ? 'animate-spin' : ''} />
                      Check Now
                    </button>
                    <button
                      type="button"
                      onClick={() => stopScreenSharing(true)}
                      className="btn btn-error btn-sm flex-1 gap-1.5"
                    >
                      <FaStopCircle />
                      Stop Sharing
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )
        ) : (
          <div className="rounded-xl bg-base-300/70 border border-white/10 p-3.5 text-sm text-neutral-content/85">
            Live screen check needs a desktop browser - on this device, upload a screenshot instead
          </div>
        )}

        {sharingStoppedNote && !isSharing && (
          <div className="text-xs font-medium text-neutral-content/80 flex items-center gap-1.5">
            <FaInfoCircle className="text-info shrink-0" />
            Sharing stopped. Your last verdict remains visible below.
          </div>
        )}
      </div>

      {/* Divider separating headline live action from screenshot fallback */}
      <div className="divider text-xs uppercase tracking-wider text-neutral-content/60">
        Or upload a screenshot (fallback)
      </div>

      {/* 3.2 b) Safety warning box BEFORE upload area */}
      <div
        role="note"
        className="rounded-xl border border-warning/50 bg-warning/10 p-4 flex items-start gap-3"
      >
        <FaExclamationTriangle className="text-warning text-lg shrink-0 mt-0.5" aria-hidden="true" />
        <p className="text-xs sm:text-sm text-neutral-content/90">
          Before you upload: make sure the screenshot does NOT show your password, PIN, OTP or
          account number. If it does, crop or blur that part first. We never ask for your banking
          details.
        </p>
      </div>

      {/* 3.2 c) Screenshot upload area + 3.2 d) Optional URL + 3.2 f) Check Screenshot button */}
      <form noValidate onSubmit={handleCheckScreenshot} className="space-y-4">
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            const dropped = e.dataTransfer?.files?.[0];
            if (dropped) handleFileSelection(dropped);
          }}
          className={`rounded-2xl border-2 border-dashed p-5 transition-colors ${
            isDragging
              ? 'border-primary bg-primary/10'
              : 'border-white/20 bg-base-300/40 hover:border-primary/50'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
            aria-label="Upload screenshot image"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) handleFileSelection(file);
            }}
          />

          {!selectedFile ? (
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="w-full flex flex-col items-center justify-center gap-2 py-4 text-center cursor-pointer"
            >
              <FaUpload className="text-2xl text-primary" aria-hidden="true" />
              <span className="text-sm sm:text-base font-semibold text-neutral-content">
                Drag &amp; drop a screenshot here, or tap to choose an image
              </span>
              <span className="text-xs text-neutral-content/70">
                JPG, JPEG, PNG, or WEBP only (max 8 MB)
              </span>
            </button>
          ) : (
            <div className="flex flex-col sm:flex-row items-center gap-4">
              {previewUrl ? (
                <img
                  src={previewUrl}
                  alt="Selected screenshot preview"
                  className="w-full sm:w-32 h-32 object-contain rounded-xl bg-black/50 border border-white/10 shrink-0"
                />
              ) : (
                <div className="w-32 h-32 rounded-xl bg-base-300 flex items-center justify-center shrink-0">
                  <FaImage className="text-2xl text-neutral-content/50" />
                </div>
              )}

              <div className="flex-1 min-w-0 w-full text-center sm:text-left">
                <p className="text-sm font-semibold text-neutral-content break-all">
                  {selectedFile.name}
                </p>
                <p className="text-xs text-neutral-content/70 mt-0.5">
                  {formatBytes(selectedFile.size)}
                </p>
                <div className="mt-3 flex flex-wrap items-center justify-center sm:justify-start gap-2">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={isUploadingScan}
                    className="btn btn-sm btn-outline"
                  >
                    Change image
                  </button>
                  <button
                    type="button"
                    onClick={handleRemoveImage}
                    disabled={isUploadingScan}
                    className="btn btn-sm btn-ghost text-error gap-1.5"
                  >
                    <FaTrash className="text-xs" />
                    Remove
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Privacy wording near upload area */}
        <p className="text-xs text-neutral-content/75 flex items-start gap-2">
          <FaShieldAlt className="text-primary shrink-0 mt-0.5" aria-hidden="true" />
          <span>
            Your screenshot is analysed and then deleted. It is not stored. Never upload a
            screenshot that shows your password, PIN or OTP.
          </span>
        </p>

        {/* 3.2 d) Optional URL field */}
        <div className="form-control">
          <label htmlFor="screen-check-optional-url" className="label pb-1">
            <span className="label-text text-xs sm:text-sm text-neutral-content/85 whitespace-normal">
              Page link (optional - paste it if you have it, the result will be more accurate)
            </span>
          </label>
          <input
            id="screen-check-optional-url"
            type="url"
            inputMode="url"
            placeholder="https://..."
            data-gramm="false"
            data-gramm_editor="false"
            data-enable-grammarly="false"
            value={optionalUrl}
            onChange={(e) => setOptionalUrl(e.target.value)}
            className="input input-bordered input-primary w-full min-w-0 text-base"
          />
        </div>

        {/* 3.2 f) Check Screenshot button */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <span className="text-xs text-neutral-content/75">
            1 credit per screenshot verdict (0 credits if unreadable, non-banking, or failed).
            Credits left: <strong className="text-neutral-content">{credits.remaining}</strong>
          </span>
          <button
            type="submit"
            disabled={!selectedFile || isUploadingScan || credits.remaining <= 0}
            className="btn btn-primary btn-lg w-full sm:w-auto md:px-10 font-bold shrink-0"
          >
            {isUploadingScan ? 'Checking...' : 'Check Screenshot'}
          </button>
        </div>
      </form>

      {/* Upload Loading State */}
      {isUploadingScan && (
        <div
          aria-live="polite"
          className="rounded-2xl border border-primary/40 bg-primary/10 p-4 flex items-center gap-3"
        >
          <span className="loading loading-spinner loading-md text-primary shrink-0" />
          <p className="text-sm font-medium text-neutral-content">
            Analysing screenshot... this can take a few seconds.
          </p>
        </div>
      )}

      {/* Error State (No silent failures) */}
      {error && (
        <div
          role="alert"
          className="p-4 sm:p-5 rounded-2xl border-2 bg-error/10 border-error/50 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
        >
          <div className="flex items-start gap-3 min-w-0">
            <FaExclamationTriangle className="text-error text-xl shrink-0 mt-0.5" />
            <div className="min-w-0">
              <p className="font-bold text-error">
                {error.isTimeout ? 'Screen Check Timed Out' : 'Screen Check Error'}
              </p>
              <p className="text-sm text-neutral-content/90 break-words mt-1">
                {error.message}
              </p>
            </div>
          </div>
          {(error.source === 'upload' && selectedFile) || (error.source === 'live' && isSharing) ? (
            <button
              type="button"
              onClick={() => {
                if (error.source === 'live') {
                  analyseLiveFrame(true);
                } else {
                  handleCheckScreenshot();
                }
              }}
              disabled={isUploadingScan || isLiveChecking}
              className="btn btn-outline btn-error btn-sm sm:btn-md w-full sm:w-auto shrink-0 gap-2"
            >
              <FaRedo className="text-xs" />
              Try again
            </button>
          ) : null}
        </div>
      )}

      {/* 7. Result UI */}
      {result && verdictTheme && (
        <div
          className={`p-4 sm:p-6 rounded-2xl border-2 transition-all duration-300 ${verdictTheme.card}`}
        >
          <div className="flex flex-col md:flex-row items-center md:items-start gap-6">
            {/* Risk Score Ring (hidden for not_applicable / unreadable) */}
            {showScore && (
              <div className="flex flex-col items-center shrink-0">
                <div
                  className={`radial-progress font-bold text-xl ${verdictTheme.text}`}
                  style={{
                    '--value': result.riskScore,
                    '--size': '6rem',
                    '--thickness': '8px',
                  }}
                  role="progressbar"
                  aria-label={`Risk score ${result.riskScore} percent`}
                  aria-valuenow={result.riskScore}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  {result.riskScore}%
                </div>
                <span className="mt-2 text-xs font-semibold uppercase tracking-wider text-neutral-content/85">
                  Risk score
                </span>
                {result.riskLabel && (
                  <span className={`mt-1 text-xs font-bold ${verdictTheme.text}`}>
                    {result.riskLabel}
                  </span>
                )}
              </div>
            )}

            <div className="flex-1 min-w-0 w-full text-center md:text-left">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center justify-center md:justify-start gap-2.5 min-w-0">
                  {renderVerdictIcon(result.verdict)}
                  <h3 className={`text-xl sm:text-2xl font-bold break-words ${verdictTheme.text}`}>
                    {verdictTheme.title}
                  </h3>
                </div>
                {lastUpdatedMs && (
                  <span className="text-xs text-neutral-content/75 shrink-0">
                    {formatUpdatedAgo(lastUpdatedMs, nowTickMs)}
                  </span>
                )}
              </div>

              {result.claimedInstitution && (
                <p className="mt-2 text-sm font-semibold text-neutral-content">
                  This page claims to be:{' '}
                  <span className="text-primary">{result.claimedInstitution}</span>
                </p>
              )}

              <p className="mt-2 text-sm sm:text-base text-neutral-content/90 break-words">
                {result.summary}
              </p>

              {/* Friendly guidance for not_applicable / unreadable */}
              {result.verdict === 'not_applicable' && (
                <div className="mt-3 rounded-xl bg-base-300/60 border border-white/10 p-3 text-xs sm:text-sm text-neutral-content/85 space-y-2">
                  <p>
                    This does not look like a banking login/transaction page or app screen, so
                    Live Screen Check cannot judge it. If you have the page link, try Link Scan
                    instead.
                  </p>
                  {typeof onSwitchToLinkScan === 'function' && (
                    <button
                      type="button"
                      onClick={onSwitchToLinkScan}
                      className="btn btn-xs btn-outline btn-primary"
                    >
                      Switch to Link Scan
                    </button>
                  )}
                </div>
              )}

              {result.verdict === 'unreadable' && (
                <div className="mt-3 rounded-xl bg-base-300/60 border border-white/10 p-3 text-xs sm:text-sm text-neutral-content/85">
                  We could not read this screenshot clearly. Please upload a clearer, full-screen
                  screenshot.
                </div>
              )}

              {/* Score legend when score is displayed */}
              {showScore && (
                <div
                  aria-label="Risk score legend"
                  className="mt-4 flex flex-wrap items-center justify-center md:justify-start gap-3 text-xs bg-base-300/60 border border-white/10 rounded-xl px-3 py-2"
                >
                  {SCREEN_SCORE_LEGEND.map((item) => (
                    <span
                      key={item.label}
                      className="inline-flex items-center gap-1.5 font-medium"
                    >
                      <span
                        className={`inline-block w-2.5 h-2.5 rounded-full ${item.dotClass}`}
                        aria-hidden="true"
                      />
                      <span className={item.colorClass}>
                        {item.range} {item.label}
                      </span>
                    </span>
                  ))}
                </div>
              )}

              {/* Per-check breakdown list */}
              {Array.isArray(result.checks) && result.checks.length > 0 && (
                <div className="mt-5 pt-4 border-t border-white/10 text-left">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-neutral-content/85 mb-3">
                    Check breakdown
                  </h4>
                  <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {result.checks.map((check) => {
                      const badge = renderCheckBadge(check.status);
                      return (
                        <li
                          key={check.id}
                          className="flex items-start gap-2.5 rounded-xl bg-base-300/50 border border-white/10 p-3 min-w-0"
                        >
                          {badge.icon}
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-sm font-semibold text-neutral-content">
                                {check.title}
                              </span>
                              <span
                                className={`text-[11px] font-bold uppercase px-1.5 py-0.5 rounded ${badge.pill}`}
                              >
                                {badge.label}
                              </span>
                            </div>
                            <p className="text-xs text-neutral-content/80 mt-0.5 break-words">
                              {check.detail}
                            </p>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}

              {/* "What you should do" advice list */}
              {Array.isArray(result.advice) && result.advice.length > 0 && (
                <div className="mt-5 pt-4 border-t border-white/10 text-left">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-neutral-content/85 mb-2">
                    What you should do
                  </h4>
                  <ul className="list-disc list-inside space-y-1 text-sm text-neutral-content/90">
                    {result.advice.map((tip, idx) => (
                      <li key={idx} className="break-words">
                        {tip}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Check another screenshot button */}
              {!isSharing && (
                <div className="mt-5 flex justify-center md:justify-start">
                  <button
                    type="button"
                    onClick={handleResetPanel}
                    className="btn btn-sm btn-outline border-white/20"
                  >
                    Check another screenshot
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 3.2 h) Disclaimer under the tool */}
      <p className="text-xs text-neutral-content/70 text-center pt-2 border-t border-white/10">
        Deep Check AI is an awareness tool. It cannot guarantee that a page is safe. When in doubt,
        do not enter your password or OTP - contact your bank through its official app, website or
        hotline number.
      </p>
    </div>
  );
};

export default LiveScreenCheckPanel;
