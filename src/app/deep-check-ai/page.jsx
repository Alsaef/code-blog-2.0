'use client'
import React, { useEffect, useRef, useState } from 'react';
import {
  FaCheck,
  FaCheckCircle,
  FaClock,
  FaCopy,
  FaExclamationTriangle,
  FaRedo,
  FaTimesCircle,
} from 'react-icons/fa';
import {
  SCORE_LEGEND,
  extractApiErrorMessage,
  formatResultForCopy,
  normalizeScanResult,
} from './scanUtils';
import LiveScreenCheckPanel from './LiveScreenCheckPanel';

const SCAN_TIMEOUT_MS = 12000;
const API_BASE_URL =
  process.env.NEXT_PUBLIC_URI_API || 'https://codeblog-server.vercel.app';

function getStatusTheme(status) {
  if (status === 'Safe') {
    return {
      card: 'bg-success/10 border-success/50',
      text: 'text-success',
    };
  }
  if (status === 'Suspicious') {
    return {
      card: 'bg-warning/10 border-warning/50',
      text: 'text-warning',
    };
  }
  if (status === 'Test page - not a real threat') {
    return {
      card: 'bg-info/10 border-info/50',
      text: 'text-info',
    };
  }
  return {
    card: 'bg-error/10 border-error/50',
    text: 'text-error',
  };
}

const DeepCheckAI = () => {
  const [activeTab, setActiveTab] = useState('link');
  const [url, setUrl] = useState('');
  const [lastUrl, setLastUrl] = useState('');
  const [isScanning, setIsScanning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [copied, setCopied] = useState(false);

  const abortControllerRef = useRef(null);
  const progressIntervalRef = useRef(null);
  const timeoutIdRef = useRef(null);
  const finishTimeoutRef = useRef(null);
  const copyTimeoutRef = useRef(null);
  const scanIdRef = useRef(0);

  const clearScanTimers = () => {
    if (progressIntervalRef.current) {
      clearInterval(progressIntervalRef.current);
      progressIntervalRef.current = null;
    }
    if (timeoutIdRef.current) {
      clearTimeout(timeoutIdRef.current);
      timeoutIdRef.current = null;
    }
    if (finishTimeoutRef.current) {
      clearTimeout(finishTimeoutRef.current);
      finishTimeoutRef.current = null;
    }
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      clearScanTimers();
      if (copyTimeoutRef.current) {
        clearTimeout(copyTimeoutRef.current);
      }
    };
  }, []);

  const handleScan = async (overrideUrl) => {
    const rawTarget = typeof overrideUrl === 'string' ? overrideUrl : url;
    const targetUrl = rawTarget.trim();
    if (!targetUrl) return;

    if (typeof overrideUrl === 'string') {
      setUrl(targetUrl);
    }
    setLastUrl(targetUrl);

    clearScanTimers();
    const currentScanId = ++scanIdRef.current;

    setIsScanning(true);
    setProgress(0);
    setResult(null);
    setError(null);
    setCopied(false);

    const startedAt = Date.now();

    progressIntervalRef.current = setInterval(() => {
      setProgress((prev) => {
        if (prev >= 90) {
          if (progressIntervalRef.current) {
            clearInterval(progressIntervalRef.current);
            progressIntervalRef.current = null;
          }
          return 90;
        }
        return prev + 5;
      });
    }, 150);

    const controller = new AbortController();
    abortControllerRef.current = controller;
    let didTimeout = false;

    timeoutIdRef.current = setTimeout(() => {
      didTimeout = true;
      controller.abort();
    }, SCAN_TIMEOUT_MS);

    try {
      const response = await fetch(`${API_BASE_URL}/analyze-link`, {
        method: 'POST',
        body: JSON.stringify({ url: targetUrl }),
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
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

      if (!response.ok) {
        const apiErrorMessage = extractApiErrorMessage(
          data,
          rawText,
          response.status,
          response.statusText
        );
        throw new Error(apiErrorMessage);
      }

      if (!data || typeof data.status !== 'string' || typeof data.score !== 'number') {
        const invalidMessage = extractApiErrorMessage(
          data,
          rawText,
          response.status,
          'Invalid response from analysis server'
        );
        throw new Error(invalidMessage);
      }

      const elapsedBeforeUiMs = Date.now() - startedAt;
      const remainingTimeoutMs = SCAN_TIMEOUT_MS - elapsedBeforeUiMs;
      const uiFinishDelayMs =
        remainingTimeoutMs > 400 ? Math.max(0, Math.min(800, 1200 - elapsedBeforeUiMs)) : 0;

      await new Promise((resolve, reject) => {
        if (didTimeout) {
          reject(new DOMException('Scan timed out', 'AbortError'));
          return;
        }
        const onAbort = () => {
          if (finishTimeoutRef.current) {
            clearTimeout(finishTimeoutRef.current);
            finishTimeoutRef.current = null;
          }
          reject(new DOMException('Scan timed out', 'AbortError'));
        };
        controller.signal.addEventListener('abort', onAbort, { once: true });

        finishTimeoutRef.current = setTimeout(() => {
          controller.signal.removeEventListener('abort', onAbort);
          finishTimeoutRef.current = null;
          resolve();
        }, uiFinishDelayMs);
      });

      if (currentScanId !== scanIdRef.current) return;

      if (timeoutIdRef.current) {
        clearTimeout(timeoutIdRef.current);
        timeoutIdRef.current = null;
      }
      if (progressIntervalRef.current) {
        clearInterval(progressIntervalRef.current);
        progressIntervalRef.current = null;
      }
      abortControllerRef.current = null;

      const normalized = normalizeScanResult(targetUrl, data);
      const durationSeconds = ((Date.now() - startedAt) / 1000).toFixed(1);
      const scannedAt = new Date().toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });

      setProgress(100);
      setIsScanning(false);
      setResult({
        ...normalized,
        url: targetUrl,
        durationSeconds,
        scannedAt,
      });
    } catch (err) {
      if (currentScanId !== scanIdRef.current) return;

      if (progressIntervalRef.current) {
        clearInterval(progressIntervalRef.current);
        progressIntervalRef.current = null;
      }
      if (timeoutIdRef.current) {
        clearTimeout(timeoutIdRef.current);
        timeoutIdRef.current = null;
      }
      if (finishTimeoutRef.current) {
        clearTimeout(finishTimeoutRef.current);
        finishTimeoutRef.current = null;
      }
      abortControllerRef.current = null;

      const isTimeoutError = didTimeout || err?.name === 'AbortError';
      const errorMessage = isTimeoutError
        ? 'Scan timed out - please try again'
        : err?.message || 'Scan failed - please try again';

      console.error('Deep Check AI scan failed:', {
        url: targetUrl,
        isTimeout: isTimeoutError,
        message: errorMessage,
        error: err,
      });

      setIsScanning(false);
      setError({
        message: errorMessage,
        isTimeout: isTimeoutError,
      });
    }
  };

  const handleRetry = () => {
    const retryTarget = lastUrl || url;
    if (!retryTarget.trim()) return;
    handleScan(retryTarget);
  };

  const handleCopyResult = async () => {
    if (!result) return;
    const text = formatResultForCopy(result);
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
      }
      setCopied(true);
      if (copyTimeoutRef.current) {
        clearTimeout(copyTimeoutRef.current);
      }
      copyTimeoutRef.current = setTimeout(() => setCopied(false), 2000);
    } catch (copyError) {
      console.error('Failed to copy scan result:', copyError);
    }
  };

  const theme = result ? getStatusTheme(result.status) : null;

  return (
    <div className="min-h-screen text-neutral-content">
      {/* Main Container */}
      <main className="max-w-4xl mx-auto py-16 px-4 sm:px-6 mt-16">
        {/* Title Section */}
        <div className="text-center mb-12">
          <h2 className="text-4xl md:text-6xl font-extrabold mb-4">
            Is that link{' '}
            <span className="text-primary underline">Safe?</span>
          </h2>
          <p className="text-neutral-content/85 text-lg md:text-xl max-w-2xl mx-auto">
            Scan any URL to detect phishing, scams, and malicious intent.
          </p>
        </div>

        {/* Input Section */}
        <div className="card bg-base-200 shadow-xl border border-white/5">
          <div className="card-body p-4 sm:p-6 md:p-10">
            {/* Mode Tabs */}
            <div
              role="tablist"
              aria-label="Deep Check AI modes"
              className="grid grid-cols-2 gap-2 p-1.5 rounded-2xl bg-base-300/80 border border-white/10 mb-6"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'link'}
                onClick={() => setActiveTab('link')}
                className={`btn btn-sm sm:btn-md h-auto min-h-10 py-2 leading-tight border-0 rounded-xl font-bold transition-all ${
                  activeTab === 'link'
                    ? 'btn-primary text-primary-content shadow'
                    : 'btn-ghost text-neutral-content/80 hover:text-neutral-content'
                }`}
              >
                Link Scan
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'screen'}
                onClick={() => setActiveTab('screen')}
                className={`btn btn-sm sm:btn-md h-auto min-h-10 py-2 leading-tight border-0 rounded-xl font-bold transition-all ${
                  activeTab === 'screen'
                    ? 'btn-primary text-primary-content shadow'
                    : 'btn-ghost text-neutral-content/80 hover:text-neutral-content'
                }`}
              >
                Live Screen Check
              </button>
            </div>

            <div className={activeTab === 'link' ? '' : 'hidden'}>
            <form
              className="form-control"
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                handleScan();
              }}
            >
              <div className="flex flex-col md:flex-row gap-3">
                <input
                  type="url"
                  inputMode="url"
                  placeholder="https://suspicious-link.com/login"
                  aria-label="URL to scan"
                  data-gramm="false"
                  data-gramm_editor="false"
                  data-enable-grammarly="false"
                  className="input input-bordered input-primary w-full min-w-0 flex-grow text-base sm:text-lg focus:ring-2 focus:ring-primary/50"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                />
                <button
                  type="submit"
                  disabled={isScanning || !url.trim()}
                  className="btn btn-primary btn-lg w-full md:w-auto md:px-10 font-bold shrink-0"
                >
                  {isScanning ? 'Analyzing...' : 'Analyze'}
                </button>
              </div>
            </form>

            {/* Progress Bar Area */}
            {isScanning && (
              <div className="mt-10 animate-pulse" aria-live="polite">
                <div className="flex justify-between mb-2 font-mono text-xs text-primary">
                  <span>PHASE: HEURISTIC_ANALYSIS</span>
                  <span>{progress}%</span>
                </div>
                <progress
                  className="progress progress-primary w-full h-4 shadow-inner"
                  value={progress}
                  max="100"
                ></progress>
              </div>
            )}

            {/* Error / Timeout Area */}
            {error && !isScanning && (
              <div
                role="alert"
                className="mt-8 p-5 rounded-2xl border-2 bg-error/10 border-error/50 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
              >
                <div className="flex items-start gap-3 min-w-0">
                  <FaExclamationTriangle className="text-error text-xl shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <p className="font-bold text-error">
                      {error.isTimeout ? 'Scan Timed Out' : 'Scan Error'}
                    </p>
                    <p className="text-sm text-neutral-content/90 break-words mt-1">
                      {error.message}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleRetry}
                  disabled={!lastUrl && !url.trim()}
                  className="btn btn-outline btn-error btn-sm sm:btn-md w-full sm:w-auto shrink-0 gap-2"
                >
                  <FaRedo className="text-xs" />
                  Retry
                </button>
              </div>
            )}

            {/* Result Area */}
            {result && !isScanning && theme && (
              <div
                className={`mt-10 p-4 sm:p-6 rounded-2xl border-2 transition-all duration-500 ${theme.card}`}
              >
                <div className="flex flex-col md:flex-row items-center md:items-start gap-6">
                  {/* Radial Progress Score + Label */}
                  <div className="flex flex-col items-center shrink-0">
                    <div
                      className={`radial-progress font-bold text-xl ${theme.text}`}
                      style={{
                        '--value': result.score,
                        '--size': '6rem',
                        '--thickness': '8px',
                      }}
                      role="progressbar"
                      aria-label={`Risk score ${result.score} percent`}
                      aria-valuenow={result.score}
                      aria-valuemin={0}
                      aria-valuemax={100}
                    >
                      {result.score}%
                    </div>
                    <span className="mt-2 text-xs font-semibold uppercase tracking-wider text-neutral-content/85">
                      Risk score
                    </span>
                  </div>

                  {/* Verdict, Explanation, Metadata, Actions & Check Breakdown */}
                  <div className="flex-1 min-w-0 w-full text-center md:text-left">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <h3 className={`text-2xl font-bold break-words ${theme.text}`}>
                        {result.verdictTitle}
                      </h3>
                      <button
                        type="button"
                        onClick={handleCopyResult}
                        className="btn btn-sm btn-ghost border border-white/15 hover:bg-white/10 self-center sm:self-auto gap-2 shrink-0"
                      >
                        {copied ? (
                          <>
                            <FaCheck className="text-success" />
                            <span>Copied</span>
                          </>
                        ) : (
                          <>
                            <FaCopy />
                            <span>Copy result</span>
                          </>
                        )}
                      </button>
                    </div>

                    <p className="mt-2 text-neutral-content/85 max-w-2xl break-words">
                      {result.reason}
                    </p>

                    {/* Scan Time */}
                    <div className="mt-3 flex flex-wrap items-center justify-center md:justify-start gap-x-4 gap-y-1 text-xs text-neutral-content/75">
                      <span className="inline-flex items-center gap-1.5">
                        <FaClock />
                        Scan time: {result.durationSeconds}s ({result.scannedAt})
                      </span>
                    </div>

                    {/* Score Legend */}
                    <div
                      aria-label="Risk score legend"
                      className="mt-4 flex flex-wrap items-center justify-center md:justify-start gap-3 text-xs bg-base-300/60 border border-white/10 rounded-xl px-3 py-2"
                    >
                      {SCORE_LEGEND.map((item) => (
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

                    {/* Check Breakdown */}
                    <div className="mt-5 pt-4 border-t border-white/10 text-left">
                      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                        <h4 className="text-xs font-bold uppercase tracking-wider text-neutral-content/85">
                          Check breakdown
                        </h4>
                        {result.appliedRule && (
                          <span className="badge badge-sm badge-outline text-xs py-2.5 h-auto text-left break-words">
                            Applied rule: {result.appliedRule}
                          </span>
                        )}
                      </div>

                      <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        {result.checks.map((check) => (
                          <li
                            key={check.key}
                            className="flex items-start gap-2.5 rounded-xl bg-base-300/50 border border-white/10 p-3 min-w-0"
                          >
                            {check.pass ? (
                              <FaCheckCircle
                                className="text-success text-base shrink-0 mt-0.5"
                                aria-hidden="true"
                              />
                            ) : (
                              <FaTimesCircle
                                className="text-error text-base shrink-0 mt-0.5"
                                aria-hidden="true"
                              />
                            )}
                            <div className="min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="text-sm font-semibold text-neutral-content">
                                  {check.label}
                                </span>
                                <span
                                  className={`text-[11px] font-bold uppercase px-1.5 py-0.5 rounded ${
                                    check.pass
                                      ? 'bg-success/15 text-success'
                                      : 'bg-error/15 text-error'
                                  }`}
                                >
                                  {check.pass ? 'Pass' : 'Fail'}
                                </span>
                              </div>
                              <p className="text-xs text-neutral-content/75 mt-0.5 break-words">
                                {check.detail}
                              </p>
                            </div>
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                </div>
              </div>
            )}
            </div>

            <div className={activeTab === 'screen' ? '' : 'hidden'}>
              <LiveScreenCheckPanel
                apiBaseUrl={API_BASE_URL}
                onSwitchToLinkScan={() => setActiveTab('link')}
              />
            </div>
          </div>
        </div>

        {/* Info Grid */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mt-20 text-center">
          <div className="p-4">
            <p className="text-base uppercase tracking-widest font-bold text-neutral-content/95">
              Deep Scan
            </p>
            <span className="text-sm text-neutral-content/80 mt-1 block">
              Examines Domain Typos
            </span>
          </div>
          <div className="p-4 border-y md:border-y-0 md:border-x border-white/15">
            <p className="text-base uppercase tracking-widest font-bold text-neutral-content/95">
              Gemini AI
            </p>
            <span className="text-sm text-neutral-content/80 mt-1 block">
              Contextual Awareness
            </span>
          </div>
          <div className="p-4">
            <p className="text-base uppercase tracking-widest font-bold text-neutral-content/95">
              Safe Browsing
            </p>
            <span className="text-sm text-neutral-content/80 mt-1 block">
              Prevents Identity Theft
            </span>
          </div>
        </div>
      </main>
    </div>
  );
};

export default DeepCheckAI;
