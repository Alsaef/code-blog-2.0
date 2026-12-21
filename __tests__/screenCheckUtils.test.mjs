import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_UPLOAD_BYTES,
  validateScreenshotFile,
  hasFrameChanged,
  getScreenVerdictTheme,
  formatUpdatedAgo,
} from '../src/app/deep-check-ai/screenCheckUtils.js';

test('validateScreenshotFile accepts valid image types <= 8 MB and rejects invalid files', () => {
  assert.equal(
    validateScreenshotFile({ name: 'login.png', type: 'image/png', size: 1024 }).valid,
    true
  );
  assert.equal(
    validateScreenshotFile({ name: 'app.webp', type: 'image/webp', size: 500_000 }).valid,
    true
  );
  assert.equal(
    validateScreenshotFile({ name: 'photo.jpg', type: 'image/jpeg', size: MAX_UPLOAD_BYTES }).valid,
    true
  );

  const pdf = validateScreenshotFile({ name: 'doc.pdf', type: 'application/pdf', size: 2048 });
  assert.equal(pdf.valid, false);
  assert.match(pdf.error, /JPG, JPEG, PNG, or WEBP/i);

  const tooBig = validateScreenshotFile({
    name: 'huge.png',
    type: 'image/png',
    size: MAX_UPLOAD_BYTES + 10,
  });
  assert.equal(tooBig.valid, false);
  assert.match(tooBig.error, /Maximum allowed size is 8 MB/i);
});

test('hasFrameChanged skips identical frames and triggers when screen content changes', () => {
  const frameA = new Uint8Array(24 * 24).fill(100);
  const frameASame = new Uint8Array(24 * 24).fill(101);
  const frameB = new Uint8Array(24 * 24).fill(100);
  for (let i = 0; i < 120; i++) frameB[i] = 220;

  assert.equal(hasFrameChanged(null, frameA), true);
  assert.equal(hasFrameChanged(frameA, frameASame), false);
  assert.equal(hasFrameChanged(frameA, frameB), true);
});

test('getScreenVerdictTheme never promises guaranteed safety for official_looking', () => {
  const official = getScreenVerdictTheme('official_looking');
  assert.match(official.title, /Looks Official/i);
  assert.match(official.title, /Not Guaranteed Safe/i);
  assert.equal(formatUpdatedAgo(10_000, 12_000), 'Updated just now');
  assert.equal(formatUpdatedAgo(10_000, 18_000), 'Updated 8s ago');
});
