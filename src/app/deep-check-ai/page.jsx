'use client'
import React, { useState } from 'react';

const DeepCheckAI = () => {
  const [url, setUrl] = useState('');
  const [isScanning, setIsScanning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState(null);

  const handleScan = async () => {
    if (!url) return;

    setIsScanning(true);
    setProgress(0);
    setResult(null);

    // 1. Progress Bar Animation (Fake for UI feel)
    const interval = setInterval(() => {
      setProgress((prev) => {
        if (prev >= 90) {
          clearInterval(interval);
          return 90;
        }
        return prev + 5;
      });
    }, 150);

    try {
      // 2. Apnar Backend API Call eikhane hobe:
      const response = await fetch(`${process.env.NEXT_PUBLIC_URI_API}/analyze-link`, {
        method: 'POST',
        body: JSON.stringify({ url }),
        headers: { 'Content-Type': 'application/json' }
      });
      const data = await response.json();

      console.log(data);
      
      // Mocking a delay for the AI process
      setTimeout(() => {
        setProgress(100);
        setIsScanning(false);
        setResult({
          status: data.status, 
          score: data.score,          
          reason: data.reason
        });
      }, 2000);

    } catch (error) {
      console.error("Error scanning link:", error);
      setIsScanning(false);
    }
  };

  return (
    <div className="min-h-screen  text-neutral-content">
      

      {/* Main Container */}
      <main className="max-w-4xl mx-auto py-16 px-6 mt-16">
        
        {/* Title Section */}
        <div className="text-center mb-12">
          <h2 className="text-4xl md:text-6xl font-extrabold mb-4">
            Is that link <span className="text-primary underline">Safe?</span>
          </h2>
          <p className="text-neutral-content/60 text-lg">
            Scan any URL to detect phishing, scams, and malicious intent.
          </p>
        </div>

        {/* Input Section */}
        <div className="card bg-base-200 shadow-xl border border-white/5">
          <div className="card-body p-6 md:p-10">
            <div className="form-control">
              <div className="flex flex-col md:flex-row gap-3">
                <input
                  type="url"
                  placeholder="https://suspicious-link.com/login"
                  className="input input-bordered input-primary flex-grow text-lg focus:ring-2 focus:ring-primary/50"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                />
                <button 
                  onClick={handleScan}
                  disabled={isScanning || !url}
                  className="btn btn-primary btn-lg md:px-10 font-bold"
                >
                  {isScanning ? 'Analyzing...' : 'Analyze'}
                </button>
              </div>
            </div>

            {/* Progress Bar Area */}
            {isScanning && (
              <div className="mt-10 animate-pulse">
                <div className="flex justify-between mb-2 font-mono text-xs text-primary">
                  <span>PHASE: HEURISTIC_ANALYSIS</span>
                  <span>{progress}%</span>
                </div>
                <progress 
                  className="progress progress-primary w-full h-4 shadow-inner" 
                  value={progress} 
                  max="100">
                </progress>
              </div>
            )}

            {/* Result Area */}
         {result && !isScanning && (
  <div className={`mt-10 p-6 rounded-2xl border-2 transition-all duration-500 ${
    result.status === "Safe" ? 'bg-success/10 border-success/50' : 
    result.status === "Suspicious" ? 'bg-warning/10 border-warning/50' : 
    'bg-error/10 border-error/50'
  }`}>
    <div className="flex flex-col md:flex-row items-center gap-6">
      {/* Radial Progress Score */}
      <div 
        className={`radial-progress font-bold text-xl ${
          result.status === "Safe" ? 'text-success' : 
          result.status === "Suspicious" ? 'text-warning' : 
          'text-error'
        }`} 
        style={{ "--value": result.score, "--size": "6rem", "--thickness": "8px" }}
        role="progressbar"
      >
        {result.score}%
      </div>
      
      <div className="text-center md:text-left">
        <h3 className={`text-2xl font-bold ${
          result.status === "Safe" ? 'text-success' : 
          result.status === "Suspicious" ? 'text-warning' : 
          'text-error'
        }`}>
          {result.status} Site Detected
        </h3>
        <p className="mt-2 text-neutral-content/80 max-w-md">
          {result.reason}
        </p>
      </div>
    </div>
  </div>
)}
          </div>
        </div>

        {/* Info Grid */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mt-20 opacity-50 text-center">
            <div className="p-4">
                <p className="text-sm uppercase tracking-widest font-bold">Deep Scan</p>
                <span className="text-xs">Examines Domain Typos</span>
            </div>
            <div className="p-4 border-x border-white/10">
                <p className="text-sm uppercase tracking-widest font-bold">Gemini AI</p>
                <span className="text-xs">Contextual Awareness</span>
            </div>
            <div className="p-4">
                <p className="text-sm uppercase tracking-widest font-bold">Safe Browsing</p>
                <span className="text-xs">Prevents Identity Theft</span>
            </div>
        </div>
      </main>
    </div>
  );
};

export default DeepCheckAI;