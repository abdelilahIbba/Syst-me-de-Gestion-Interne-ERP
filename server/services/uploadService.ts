/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const ALLOWED_UPLOAD_MIME_TYPES: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'application/pdf': '.pdf',
};

export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024; // 2 MB

export function resolveUploadsDir(customDir?: string): string {
  if (customDir) return path.resolve(customDir);
  if (process.env.UPLOADS_DIR) return path.resolve(process.env.UPLOADS_DIR);
  return path.resolve(process.cwd(), 'data', 'uploads');
}

export function saveUploadedFile(params: {
  uploadsDir: string;
  mimeType: string;
  dataBase64: string;
}): { ok: true; filename: string; mimeType: string; size: number } | { ok: false; status: number; error: string } {
  const mime = String(params.mimeType || '').trim().toLowerCase();
  const ext = ALLOWED_UPLOAD_MIME_TYPES[mime];
  if (!ext) {
    return {
      ok: false,
      status: 400,
      error: 'Type de fichier non autorisé (JPEG, PNG, WEBP ou PDF uniquement).',
    };
  }

  let rawBase64 = String(params.dataBase64 || '').trim();
  const dataUrlPrefixMatch = /^data:([^;]+);base64,(.+)$/i.exec(rawBase64);
  if (dataUrlPrefixMatch) {
    rawBase64 = dataUrlPrefixMatch[2];
  }
  if (!rawBase64 || !/^[A-Za-z0-9+/=\r\n]+$/.test(rawBase64)) {
    return { ok: false, status: 400, error: 'Contenu base64 invalide.' };
  }

  const buffer = Buffer.from(rawBase64, 'base64');
  if (buffer.length === 0) {
    return { ok: false, status: 400, error: 'Le fichier est vide.' };
  }
  if (buffer.length > MAX_UPLOAD_BYTES) {
    return {
      ok: false,
      status: 413,
      error: `Fichier trop volumineux (max ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} Mo).`,
    };
  }

  if (!fs.existsSync(params.uploadsDir)) {
    fs.mkdirSync(params.uploadsDir, { recursive: true });
  }

  const filename = `${crypto.randomUUID()}${ext}`;
  const targetPath = path.join(params.uploadsDir, filename);
  fs.writeFileSync(targetPath, buffer);

  return {
    ok: true,
    filename,
    mimeType: mime,
    size: buffer.length,
  };
}

export function resolveSafeUploadFile(
  uploadsDir: string,
  requestedFilename: string
): { ok: true; filePath: string; mimeType: string } | { ok: false; status: number; error: string } {
  const clean = String(requestedFilename || '').trim();
  if (!clean || !/^[a-f0-9-]+\.(jpg|png|webp|pdf)$/i.test(clean)) {
    return { ok: false, status: 400, error: 'Nom de fichier invalide.' };
  }

  const resolvedBase = path.resolve(uploadsDir);
  const resolvedTarget = path.resolve(resolvedBase, clean);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) {
    return { ok: false, status: 400, error: 'Chemin de fichier non autorisé.' };
  }
  if (!fs.existsSync(resolvedTarget)) {
    return { ok: false, status: 404, error: 'Fichier introuvable.' };
  }

  const ext = path.extname(clean).toLowerCase();
  const mimeType =
    Object.entries(ALLOWED_UPLOAD_MIME_TYPES).find(([, e]) => e === ext)?.[0] ||
    'application/octet-stream';

  return { ok: true, filePath: resolvedTarget, mimeType };
}
