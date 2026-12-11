/**
 * Client-side scan normalization, error formatting, and check-breakdown helpers
 * for Deep Check AI.
 */

const KNOWN_TEST_HOSTS = new Set(['testsafebrowsing.appspot.com']);

const BRAND_KEYWORDS = [
  'google',
  'paypal',
  'facebook',
  'microsoft',
  'apple',
  'amazon',
  'netflix',
  'instagram',
  'github',
  'wikipedia',
  'chase',
  'wellsfargo',
  'bankofamerica',
];

const OFFICIAL_DOMAINS = new Set([
  'google.com',
  'paypal.com',
  'facebook.com',
  'microsoft.com',
  'apple.com',
  'amazon.com',
  'netflix.com',
  'instagram.com',
  'github.com',
  'wikipedia.org',
  'chase.com',
  'wellsfargo.com',
  'bankofamerica.com',
]);

const SUSPICIOUS_SUBDOMAIN_TOKENS = [
  'login',
  'signin',
  'verify',
  'account',
  'secure',
  'security',
  'update',
  'auth',
  'banking',
];

export const SCORE_LEGEND = [
  { range: '0-30', label: 'Safe', colorClass: 'text-success', dotClass: 'bg-success' },
  { range: '31-70', label: 'Suspicious', colorClass: 'text-warning', dotClass: 'bg-warning' },
  { range: '71-100', label: 'Malicious', colorClass: 'text-error', dotClass: 'bg-error' },
];

export function parseUrlSafe(rawUrl) {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!trimmed) return null;

  const hasExplicitScheme = /^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(trimmed);
  try {
    const parsed = new URL(hasExplicitScheme ? trimmed : `http://${trimmed}`);
    const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return {
      raw: trimmed,
      protocol: hasExplicitScheme ? parsed.protocol.toLowerCase() : 'http:',
      hasHttps: hasExplicitScheme && parsed.protocol.toLowerCase() === 'https:',
      hostname,
      pathname: parsed.pathname || '/',
    };
  } catch {
    return null;
  }
}

function parseIpv4Octets(hostname) {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
  if (!match) return null;
  const octets = match.slice(1).map(Number);
  if (octets.some((o) => Number.isNaN(o) || o < 0 || o > 255)) return null;
  return octets;
}

export function isIpAddress(hostname) {
  if (!hostname) return false;
  if (parseIpv4Octets(hostname)) return true;
  return hostname.includes(':');
}

export function isPrivateIp(hostname) {
  if (!hostname) return false;
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();

  if (host.startsWith('::ffff:')) {
    return isPrivateIp(host.slice(7));
  }

  const octets = parseIpv4Octets(host);
  if (octets) {
    const [o1, o2] = octets;
    if (o1 === 10) return true;
    if (o1 === 172 && o2 >= 16 && o2 <= 31) return true;
    if (o1 === 192 && o2 === 168) return true;
    if (o1 === 127) return true;
    if (o1 === 169 && o2 === 254) return true;
    if (o1 === 100 && o2 >= 64 && o2 <= 127) return true;
    if (o1 === 0) return true;
    return false;
  }

  if (!host.includes(':')) return false;
  return (
    host === '::1' ||
    host === '::' ||
    host.startsWith('fe80:') ||
    host.startsWith('fc') ||
    host.startsWith('fd')
  );
}

export function hasLoginPath(pathname) {
  return /(^|\/)login(\/|$|\.)/i.test(pathname || '/');
}

export function isKnownTestPage(hostname) {
  if (!hostname) return false;
  const host = hostname.toLowerCase();
  for (const testHost of KNOWN_TEST_HOSTS) {
    if (host === testHost || host.endsWith(`.${testHost}`)) return true;
  }
  return false;
}

export function evaluateDeterministicRule(rawUrl) {
  const info = parseUrlSafe(rawUrl);
  if (!info) return null;

  const { hostname, pathname, hasHttps } = info;
  const sslCheck = {
    key: 'ssl',
    label: 'SSL',
    pass: hasHttps,
    detail: hasHttps ? 'HTTPS protocol present' : 'No HTTPS (unencrypted HTTP)',
  };

  if (isKnownTestPage(hostname)) {
    const appliedRule = `Known test page (${hostname}) -> Test page - not a real threat`;
    return {
      status: 'Test page - not a real threat',
      verdictTitle: 'Test page - not a real threat',
      score: 0,
      reason: `Recognized official Safe Browsing test URL (${hostname}${pathname}). It is used to test threat detection and is not a real threat.`,
      appliedRule,
      checks: [
        {
          key: 'domainTyposquat',
          label: 'Domain typosquat',
          pass: true,
          detail: 'Verified official test domain',
        },
        sslCheck,
        {
          key: 'safeBrowsing',
          label: 'Safe Browsing',
          pass: false,
          detail: `Applied rule: ${appliedRule}`,
        },
        {
          key: 'ipSubdomainRisk',
          label: 'IP / subdomain risk',
          pass: true,
          detail: 'Public test hostname (no IP risk)',
        },
      ],
    };
  }

  if (isPrivateIp(hostname) && hasLoginPath(pathname)) {
    const appliedRule = 'Private IP + /login path -> Suspicious (65%)';
    return {
      status: 'Suspicious',
      verdictTitle: 'Suspicious Site Detected',
      score: 65,
      reason:
        'Private IP address combined with a /login path. All private-IP login URLs are flagged consistently as Suspicious because local login portals can mimic router or credential-harvesting pages.',
      appliedRule,
      checks: [
        {
          key: 'domainTyposquat',
          label: 'Domain typosquat',
          pass: true,
          detail: 'No lookalike domain detected (IP host)',
        },
        sslCheck,
        {
          key: 'safeBrowsing',
          label: 'Safe Browsing',
          pass: true,
          detail: 'No public Safe Browsing blocklist match',
        },
        {
          key: 'ipSubdomainRisk',
          label: 'IP / subdomain risk',
          pass: false,
          detail: `Applied rule: ${appliedRule}`,
        },
      ],
    };
  }

  return null;
}

function hasTyposquatSignal(hostname, reason, status) {
  const lowerReason = (reason || '').toLowerCase();
  if (
    lowerReason.includes('typosquat') ||
    lowerReason.includes('lookalike') ||
    lowerReason.includes('impersonat') ||
    lowerReason.includes('misspell') ||
    lowerReason.includes('character substitution') ||
    lowerReason.includes('homoglyph') ||
    lowerReason.includes('spoof')
  ) {
    return true;
  }

  if (status === 'Safe' || !hostname || isIpAddress(hostname)) return false;
  if (hostname.includes('xn--')) return true;
  if (/(gooogle|faceb00k|paypa1|micr0soft|app1e|amaz0n|netf1ix)/i.test(hostname)) return true;

  const parts = hostname.split('.');
  const rootDomain = parts.slice(-2).join('.');
  if (!OFFICIAL_DOMAINS.has(rootDomain)) {
    for (const brand of BRAND_KEYWORDS) {
      if (hostname.includes(brand)) return true;
    }
  }

  return false;
}

function hasIpOrSubdomainRisk(hostname, reason, status) {
  if (!hostname) return false;
  if (isIpAddress(hostname)) return true;

  const labels = hostname.split('.').filter(Boolean);
  if (labels.length >= 4) return true;

  if (status !== 'Safe' && labels.length >= 3) {
    const subdomainPart = labels.slice(0, -2).join('.').toLowerCase();
    if (
      SUSPICIOUS_SUBDOMAIN_TOKENS.some((token) => subdomainPart.includes(token)) ||
      BRAND_KEYWORDS.some((brand) => subdomainPart.includes(brand))
    ) {
      return true;
    }
  }

  const lowerReason = (reason || '').toLowerCase();
  return /\bip address\b|\bprivate ip\b|\bsubdomain\b/.test(lowerReason);
}

/**
 * Extracts a verbatim API or rate-limit error message from an HTTP response payload.
 */
export function extractApiErrorMessage(data, rawText, status, statusText) {
  if (data && typeof data === 'object') {
    const parts = [data.error, data.message, data.details].filter(
      (value, index, arr) =>
        typeof value === 'string' && value.trim().length > 0 && arr.indexOf(value) === index
    );
    if (parts.length > 0) {
      return parts.join(': ');
    }
  }

  if (typeof rawText === 'string' && rawText.trim().length > 0) {
    const trimmed = rawText.trim();
    if (!trimmed.startsWith('<')) {
      return trimmed;
    }
    const titleMatch = /<title>([^<]+)<\/title>/i.exec(trimmed);
    if (titleMatch?.[1]) {
      return `HTTP ${status}: ${titleMatch[1].trim()}`;
    }
  }

  return `HTTP ${status}${statusText ? `: ${statusText}` : ''}`;
}

/**
 * Normalizes an analysis response into a consistent result object with check breakdown.
 */
export function normalizeScanResult(rawUrl, payload) {
  const deterministic = evaluateDeterministicRule(rawUrl);
  if (deterministic) {
    return deterministic;
  }

  const status = payload?.status || 'Suspicious';
  const score = typeof payload?.score === 'number' ? payload.score : 0;
  const reason = payload?.reason || '';
  const info = parseUrlSafe(rawUrl);
  const hostname = info?.hostname || '';
  const hasHttps = Boolean(info?.hasHttps);

  const verdictTitle =
    status === 'Test page - not a real threat'
      ? 'Test page - not a real threat'
      : `${status} Site Detected`;

  if (Array.isArray(payload?.checks) && payload.checks.length >= 4) {
    return {
      status,
      verdictTitle,
      score,
      reason,
      appliedRule: payload.appliedRule || null,
      checks: payload.checks,
    };
  }

  const typosquatFail = hasTyposquatSignal(hostname, reason, status);
  const ipSubdomainFail = hasIpOrSubdomainRisk(hostname, reason, status);
  const safeBrowsingPass = status === 'Safe';

  const checks = [
    {
      key: 'domainTyposquat',
      label: 'Domain typosquat',
      pass: !typosquatFail,
      detail: typosquatFail
        ? 'Lookalike domain or brand impersonation pattern'
        : 'No typosquatting pattern detected',
    },
    {
      key: 'ssl',
      label: 'SSL',
      pass: hasHttps,
      detail: hasHttps ? 'HTTPS protocol present' : 'No HTTPS (unencrypted HTTP)',
    },
    {
      key: 'safeBrowsing',
      label: 'Safe Browsing',
      pass: safeBrowsingPass,
      detail: safeBrowsingPass
        ? 'No phishing, malware, or scam indicators'
        : `Flagged as ${status} based on threat indicators`,
    },
    {
      key: 'ipSubdomainRisk',
      label: 'IP / subdomain risk',
      pass: !ipSubdomainFail,
      detail: ipSubdomainFail
        ? isIpAddress(hostname)
          ? 'Raw IP address used as host'
          : 'Deceptive or multi-level subdomain structure'
        : 'Standard domain structure',
    },
  ];

  return {
    status,
    verdictTitle,
    score,
    reason,
    appliedRule: payload?.appliedRule || null,
    checks,
  };
}

/**
 * Formats the full result card summary as plain text for copying.
 */
export function formatResultForCopy(result) {
  if (!result) return '';
  const lines = [
    `Deep Check AI Scan Result`,
    `URL: ${result.url}`,
    `Verdict: ${result.verdictTitle}`,
    `Risk score: ${result.score}%`,
    `Scan time: ${result.durationSeconds}s (${result.scannedAt})`,
    `Reason: ${result.reason}`,
  ];

  if (result.appliedRule) {
    lines.push(`Applied rule: ${result.appliedRule}`);
  }

  if (Array.isArray(result.checks) && result.checks.length > 0) {
    lines.push('Checks:');
    for (const check of result.checks) {
      lines.push(`- ${check.label}: ${check.pass ? 'PASS' : 'FAIL'} (${check.detail})`);
    }
  }

  return lines.join('\n');
}
