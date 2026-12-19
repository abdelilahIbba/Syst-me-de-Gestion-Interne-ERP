/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

const value = (process.env.VITE_API_URL || '').trim();
if (!value) {
  console.error(
    'ERROR: VITE_API_URL is required for production frontend builds (set it to the Cloud Run backend URL).'
  );
  process.exit(1);
}
try {
  const parsed = new URL(value);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Invalid protocol');
  }
} catch {
  console.error('ERROR: VITE_API_URL must be a valid http(s) URL.');
  process.exit(1);
}
console.log('OK: VITE_API_URL is configured.');
