/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Returns a safe http/https URL string for external <a href> sinks, or undefined if unsafe.
 */
export function toSafeExternalHref(raw?: string | null): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined;
    if (parsed.username || parsed.password) return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

/**
 * Returns a safe image src for <img> tags (local relative path, http/https, or jpeg/png/webp data URL).
 */
export function toSafeImageSrc(raw?: string | null): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('data:')) {
    return /^data:image\/(jpeg|png|webp);base64,/i.test(trimmed) ? trimmed : undefined;
  }
  if (trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.includes('..') && !trimmed.includes('\\')) {
    return trimmed;
  }
  return toSafeExternalHref(trimmed);
}
