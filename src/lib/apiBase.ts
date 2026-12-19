/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Strips any trailing slashes from an API base URL.
 * Returns an empty string when unset (same-origin local development).
 */
export function normalizeApiBase(rawBase?: string | null): string {
  if (!rawBase || typeof rawBase !== 'string') return '';
  return rawBase.trim().replace(/\/+$/, '');
}

const envBase =
  typeof import.meta !== 'undefined' && import.meta.env
    ? (import.meta.env.VITE_API_URL as string | undefined)
    : undefined;

export const API_BASE = normalizeApiBase(envBase);

/**
 * Resolves an API path against the configured backend base URL.
 * Leaves already-absolute http(s) URLs untouched.
 */
export function apiUrl(path: string, baseOverride?: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const base = baseOverride !== undefined ? normalizeApiBase(baseOverride) : API_BASE;
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return base ? `${base}${normalizedPath}` : normalizedPath;
}
