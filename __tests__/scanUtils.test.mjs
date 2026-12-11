import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractApiErrorMessage,
  formatResultForCopy,
  normalizeScanResult,
} from '../src/app/deep-check-ai/scanUtils.js';

test('extractApiErrorMessage surfaces rate-limit and API errors verbatim', () => {
  const msg429 = extractApiErrorMessage(
    {
      error: 'Too many requests',
      message: 'API quota exceeded. Please wait 60 seconds.',
    },
    '',
    429,
    'Too Many Requests'
  );
  assert.equal(msg429, 'Too many requests: API quota exceeded. Please wait 60 seconds.');

  const plainText = extractApiErrorMessage(null, 'Rate limit reached: retry in 30s', 429, '');
  assert.equal(plainText, 'Rate limit reached: retry in 30s');
});

test('normalizeScanResult applies private-IP and test-page rules even if backend returned Safe', () => {
  const routerResult = normalizeScanResult('http://192.168.1.1/login', {
    status: 'Safe',
    score: 15,
    reason: 'Standard router address.',
  });
  assert.equal(routerResult.status, 'Suspicious');
  assert.equal(routerResult.score, 65);
  assert.match(routerResult.appliedRule, /Private IP \+ \/login path/);

  const testPageResult = normalizeScanResult(
    'http://testsafebrowsing.appspot.com/s/phishing.html',
    {
      status: 'Safe',
      score: 0,
      reason: 'Google test page.',
    }
  );
  assert.equal(testPageResult.status, 'Test page - not a real threat');
  assert.equal(testPageResult.verdictTitle, 'Test page - not a real threat');
});

test('formatResultForCopy includes URL, risk score, scan time, and checks', () => {
  const normalized = normalizeScanResult('https://www.gooogle.com', {
    status: 'Suspicious',
    score: 75,
    reason: 'Typosquatting detected.',
  });
  const formatted = formatResultForCopy({
    ...normalized,
    url: 'https://www.gooogle.com',
    durationSeconds: '1.9',
    scannedAt: '16:15:00',
  });
  assert.match(formatted, /URL: https:\/\/www\.gooogle\.com/);
  assert.match(formatted, /Risk score: 75%/);
  assert.match(formatted, /Scan time: 1\.9s \(16:15:00\)/);
  assert.match(formatted, /- Domain typosquat: FAIL/);
  assert.match(formatted, /- SSL: PASS/);
});
