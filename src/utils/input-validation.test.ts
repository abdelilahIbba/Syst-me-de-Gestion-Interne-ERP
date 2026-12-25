/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createExpressApp, resetServerState } from '../../server.ts';
import {
  MAX_RECEIPT_DATA_URL_LENGTH,
  MAX_URL_LENGTH,
  MAX_VISIT_EXPENSES,
  isSafeDocumentOrImageUrl,
  isSafeHttpUrl,
  isSafeImageUrl,
  isValidBadgeColor,
  isValidDateStr,
  isValidEmailValue,
  isValidMonthStr,
  isValidPhoneValue,
  isValidTimeStr,
  stripDangerousKeys,
  validateSettingsPatch,
  validateSiteVisitFields,
  validateSyncCollectionRows,
} from '../../server/validation.ts';
import { createSeedDatabase } from '../../server/store.ts';
import { toSafeExternalHref, toSafeImageSrc } from './safeUrl.ts';

// Minimal valid magic-byte payloads
const VALID_JPEG = 'data:image/jpeg;base64,' + Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]).toString('base64');
const VALID_PNG =
  'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64');
const VALID_WEBP = 'data:image/webp;base64,' + Buffer.from('RIFF\x00\x00\x00\x00WEBP', 'binary').toString('base64');
const VALID_PDF = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4\n', 'ascii').toString('base64');
const SVG_DATA_URL = 'data:image/svg+xml;base64,' + Buffer.from('<svg onload="alert(1)"/>').toString('base64');
const HTML_DATA_URL = 'data:text/html;base64,' + Buffer.from('<script>alert(1)</script>').toString('base64');
const SPOOFED_JPEG = 'data:image/jpeg;base64,' + Buffer.from('<script>alert(1)</script>').toString('base64');
const SPOOFED_PDF = 'data:application/pdf;base64,' + Buffer.from('not-a-pdf').toString('base64');

let server: http.Server;
let baseUrl: string;
let tempStorePath: string;
let superAdminToken: string;

const SUPER_PASS = 'InputValid!2026';

test.before(async () => {
  delete process.env.ADMIN_PASSWORD;
  tempStorePath = path.join(os.tmpdir(), `devnapp-validation-test-${process.pid}-${Date.now()}.json`);
  resetServerState({ storePath: tempStorePath });
  const app = await createExpressApp();
  server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });

  const setupRes = await (
    await fetch(`${baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: SUPER_PASS, confirmPassword: SUPER_PASS }),
    })
  ).json();
  superAdminToken = setupRes.token;
});

test.after(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  if (tempStorePath && fs.existsSync(tempStorePath)) {
    fs.unlinkSync(tempStorePath);
  }
});

test('isSafeHttpUrl allows http/https and rejects unsafe schemes, credentials, control chars, and oversized URLs', () => {
  assert.equal(isSafeHttpUrl(''), true);
  assert.equal(isSafeHttpUrl(undefined), true);
  assert.equal(isSafeHttpUrl('https://devnapp.ma/app?ok=1'), true);
  assert.equal(isSafeHttpUrl('http://example.com'), true);

  assert.equal(isSafeHttpUrl('javascript:alert(1)'), false);
  assert.equal(isSafeHttpUrl('JAVASCRIPT:alert(1)'), false);
  assert.equal(isSafeHttpUrl('data:text/html,<script>alert(1)</script>'), false);
  assert.equal(isSafeHttpUrl('file:///etc/passwd'), false);
  assert.equal(isSafeHttpUrl('https://user:pass@example.com'), false);
  assert.equal(isSafeHttpUrl('https://example.com/\nheader'), false);
  assert.equal(isSafeHttpUrl('https://example.com/' + 'a'.repeat(MAX_URL_LENGTH)), false);
  assert.equal(isSafeHttpUrl(12345), false);
});

test('isSafeImageUrl and isSafeDocumentOrImageUrl verify MIME types, magic bytes, local paths, and size limits', () => {
  assert.equal(isSafeImageUrl(VALID_JPEG), true);
  assert.equal(isSafeImageUrl(VALID_PNG), true);
  assert.equal(isSafeImageUrl(VALID_WEBP), true);
  assert.equal(isSafeImageUrl('/assets/logo.png'), true);
  assert.equal(isSafeImageUrl('https://cdn.example.com/logo.png'), true);

  assert.equal(isSafeImageUrl(VALID_PDF), false);
  assert.equal(isSafeImageUrl(SVG_DATA_URL), false);
  assert.equal(isSafeImageUrl(HTML_DATA_URL), false);
  assert.equal(isSafeImageUrl(SPOOFED_JPEG), false);
  assert.equal(isSafeImageUrl('//evil.com/x.png'), false);
  assert.equal(isSafeImageUrl('/assets/../secret.png'), false);
  assert.equal(isSafeImageUrl('/assets\\secret.png'), false);
  assert.equal(isSafeImageUrl('javascript:alert(1)'), false);

  const oversizedJpeg = VALID_JPEG + 'A'.repeat(MAX_RECEIPT_DATA_URL_LENGTH);
  assert.equal(isSafeImageUrl(oversizedJpeg), false);

  assert.equal(isSafeDocumentOrImageUrl(VALID_PDF), true);
  assert.equal(isSafeDocumentOrImageUrl(VALID_PNG), true);
  assert.equal(isSafeDocumentOrImageUrl(SPOOFED_PDF), false);
  assert.equal(isSafeDocumentOrImageUrl(SVG_DATA_URL), false);
});

test('toSafeExternalHref and toSafeImageSrc guard client href/src sinks', () => {
  assert.equal(toSafeExternalHref('https://devnapp.ma'), 'https://devnapp.ma/');
  assert.equal(toSafeExternalHref('javascript:alert(1)'), undefined);
  assert.equal(toSafeExternalHref('https://user:pass@devnapp.ma'), undefined);
  assert.equal(toSafeExternalHref('data:text/html,hi'), undefined);

  assert.equal(toSafeImageSrc(VALID_JPEG), VALID_JPEG);
  assert.equal(toSafeImageSrc('/assets/logo.png'), '/assets/logo.png');
  assert.equal(toSafeImageSrc('https://cdn.example.com/a.png'), 'https://cdn.example.com/a.png');
  assert.equal(toSafeImageSrc(SVG_DATA_URL), undefined);
  assert.equal(toSafeImageSrc('//evil.com/a.png'), undefined);
  assert.equal(toSafeImageSrc('/../etc/passwd'), undefined);
  assert.equal(toSafeImageSrc('javascript:alert(1)'), undefined);
});

test('stripDangerousKeys removes prototype-polluting keys', () => {
  const input = JSON.parse('{"name":"ok","__proto__":{"polluted":true},"constructor":{"bad":1},"prototype":{"bad":2}}');
  const clean = stripDangerousKeys(input);
  assert.equal(clean.name, 'ok');
  assert.equal(Object.prototype.hasOwnProperty.call(clean, '__proto__'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(clean, 'constructor'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(clean, 'prototype'), false);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
});

test('Format helpers validate dates, months, times, emails, phones, and badge colors', () => {
  assert.equal(isValidDateStr('2026-02-28'), true);
  assert.equal(isValidDateStr('2026-02-30'), false);
  assert.equal(isValidDateStr('21-12-2026'), false);

  assert.equal(isValidMonthStr('2026-12'), true);
  assert.equal(isValidMonthStr('2026-13'), false);

  assert.equal(isValidTimeStr('09:30'), true);
  assert.equal(isValidTimeStr('24:00'), false);
  assert.equal(isValidTimeStr('9:30'), false);

  assert.equal(isValidEmailValue('user@devnapp.ma'), true);
  assert.equal(isValidEmailValue('not-an-email'), false);
  assert.equal(isValidEmailValue('a@b.co\r\nBcc:evil@x.com'), false);

  assert.equal(isValidPhoneValue('+212 6 12-34-56-78'), true);
  assert.equal(isValidPhoneValue('+212<script>'), false);

  assert.equal(isValidBadgeColor('bg-emerald-50 text-emerald-700 border-emerald-200'), true);
  assert.equal(isValidBadgeColor('red; background:url(javascript:alert(1))'), false);
});

test('validateSettingsPatch enforces ranges, formats, safe logo_url, and allowlists keys', () => {
  const ok = validateSettingsPatch(
    JSON.parse(
      `{"company_name":"DEVNAPP","default_vat_rate":20,"enable_gps":true,"daily_report_cutoff_hour":"18:30","evilKey":"drop","__proto__":{"x":1}}`
    )
  );
  assert.equal(ok.valid, true);
  if (ok.valid) {
    assert.equal(ok.sanitized.company_name, 'DEVNAPP');
    assert.equal('evilKey' in ok.sanitized, false);
    assert.equal(Object.prototype.hasOwnProperty.call(ok.sanitized, '__proto__'), false);
  }

  assert.equal(validateSettingsPatch({ default_vat_rate: 150 }).valid, false);
  assert.equal(validateSettingsPatch({ cnss_rate_employee: -1 }).valid, false);
  assert.equal(validateSettingsPatch({ session_timeout_hours: 0 }).valid, false);
  assert.equal(validateSettingsPatch({ session_timeout_hours: 2.5 }).valid, false);
  assert.equal(validateSettingsPatch({ daily_report_cutoff_hour: '25:00' }).valid, false);
  assert.equal(validateSettingsPatch({ enable_gps: 'yes' }).valid, false);
  assert.equal(validateSettingsPatch({ logo_url: SVG_DATA_URL }).valid, false);
  assert.equal(validateSettingsPatch({ logo_url: 'javascript:alert(1)' }).valid, false);
});

test('validateSiteVisitFields checks GPS bounds, times, expense count, amounts, and nested receipt magic bytes', () => {
  assert.equal(
    validateSiteVisitFields({
      gps_lat: 33.5731,
      gps_lng: -7.5898,
      heure_depart: '09:00',
      heure_arrivee: '09:45',
      justificatif_url: VALID_JPEG,
      expenses: [{ type: 'transport', montant: 50, statut: 'en attente', justificatif_url: VALID_PNG }],
    }).valid,
    true
  );

  assert.equal(validateSiteVisitFields({ gps_lat: 95 }).valid, false);
  assert.equal(validateSiteVisitFields({ gps_lng: -181 }).valid, false);
  assert.equal(validateSiteVisitFields({ heure_depart: '99:00' }).valid, false);
  assert.equal(
    validateSiteVisitFields({
      expenses: [{ type: 'transport', montant: 10, justificatif_url: SPOOFED_JPEG }],
    }).valid,
    false
  );
  assert.equal(
    validateSiteVisitFields({
      expenses: [{ type: 'transport', montant: -5 }],
    }).valid,
    false
  );
  assert.equal(
    validateSiteVisitFields({
      expenses: Array.from({ length: MAX_VISIT_EXPENSES + 1 }, () => ({ type: 'autre', montant: 1 })),
    }).valid,
    false
  );
});

test('API routes reject unsafe URLs, spoofed/SVG images, invalid enums/ranges, and strip unknown/dangerous keys', async () => {
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${superAdminToken}` };

  // Projects: javascript: URL and negative price rejected
  const badProjUrl = await fetch(`${baseUrl}/api/projects`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ client_id: 'CLI-001', nom_systeme: 'Bad URL', url_production: 'javascript:alert(1)' }),
  });
  assert.equal(badProjUrl.status, 400);

  const badProjPrice = await fetch(`${baseUrl}/api/projects`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ client_id: 'CLI-001', nom_systeme: 'Neg Price', prix_vente_ht: -100 }),
  });
  assert.equal(badProjPrice.status, 400);

  // Settings: SVG logo & out-of-range VAT rejected; unknown key stripped
  const badLogo = await fetch(`${baseUrl}/api/settings`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ logo_url: SVG_DATA_URL }),
  });
  assert.equal(badLogo.status, 400);

  const badVat = await fetch(`${baseUrl}/api/settings`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ default_vat_rate: 150 }),
  });
  assert.equal(badVat.status, 400);

  const cleanSettingsRes = await fetch(`${baseUrl}/api/settings`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ company_name: 'DEVNAPP VALIDATED', evilKey: 'should-not-persist' }),
  });
  assert.equal(cleanSettingsRes.status, 200);
  const cleanSettingsBody = await cleanSettingsRes.json();
  assert.equal(cleanSettingsBody.data.company_name, 'DEVNAPP VALIDATED');
  assert.equal('evilKey' in cleanSettingsBody.data, false);

  // Site visits: spoofed JPEG, SVG, and invalid nested expense receipt rejected; valid JPEG accepted
  const spoofVisit = await fetch(`${baseUrl}/api/site-visits`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      employee_id: 'EMP-001',
      client_id: 'CLI-001',
      date: '2026-12-21',
      justificatif_url: SPOOFED_JPEG,
    }),
  });
  assert.equal(spoofVisit.status, 400);

  const svgVisit = await fetch(`${baseUrl}/api/site-visits`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      employee_id: 'EMP-001',
      client_id: 'CLI-001',
      date: '2026-12-21',
      justificatif_url: SVG_DATA_URL,
    }),
  });
  assert.equal(svgVisit.status, 400);

  const badNestedVisit = await fetch(`${baseUrl}/api/site-visits`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      employee_id: 'EMP-001',
      client_id: 'CLI-001',
      date: '2026-12-21',
      expenses: [{ type: 'essence', montant: 120, justificatif_url: SPOOFED_JPEG }],
    }),
  });
  assert.equal(badNestedVisit.status, 400);

  const validVisit = await fetch(`${baseUrl}/api/site-visits`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      employee_id: 'EMP-001',
      client_id: 'CLI-001',
      date: '2026-12-21',
      motif: 'Valid magic bytes',
      justificatif_url: VALID_JPEG,
    }),
  });
  assert.equal(validVisit.status, 201);

  // Sync: invalid nested receipt rejected; prototype keys ignored cleanly
  const badSync = await fetch(`${baseUrl}/api/erp/sync`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({
      siteVisits: [
        {
          id: 'VIS-BAD-SYNC',
          employee_id: 'EMP-001',
          client_id: 'CLI-001',
          expenses: [{ type: 'repas', montant: 45, justificatif_url: SVG_DATA_URL }],
        },
      ],
    }),
  });
  assert.equal(badSync.status, 400);

  const protoSync = await fetch(`${baseUrl}/api/erp/sync`, {
    method: 'PUT',
    headers,
    body: '{"clients":[{"id":"CLI-PROTO-1","raison_sociale":"Safe","__proto__":{"isAdmin":true},"constructor":{"bad":1},"prototype":{"bad":2}}]}',
  });
  assert.equal(protoSync.status, 200);
  assert.equal(({} as Record<string, unknown>).isAdmin, undefined);

  // Roles: invalid badgeColor & oversized description rejected
  const badRoleColor = await fetch(`${baseUrl}/api/roles`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ name: 'BadColor', key: 'bad_color', badgeColor: 'red;url(javascript:alert(1))' }),
  });
  assert.equal(badRoleColor.status, 400);

  const badRoleDesc = await fetch(`${baseUrl}/api/roles`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ name: 'LongDesc', key: 'long_desc', description: 'a'.repeat(501) }),
  });
  assert.equal(badRoleDesc.status, 400);

  // Workflow cancel-pack: oversized contractId/motif rejected
  const badCancelId = await fetch(`${baseUrl}/api/actions/cancel-pack`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ contractId: 'C'.repeat(81), motif: 'Test' }),
  });
  assert.equal(badCancelId.status, 400);

  const badCancelMotif = await fetch(`${baseUrl}/api/actions/cancel-pack`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ contractId: 'CTR-001', motif: 'M'.repeat(501) }),
  });
  assert.equal(badCancelMotif.status, 400);

  // Clients: invalid email/phone/enum rejected; valid client defaults type to 'société'
  const badClientEmail = await fetch(`${baseUrl}/api/clients`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ raison_sociale: 'Test', email: 'bad-email' }),
  });
  assert.equal(badClientEmail.status, 400);

  const badClientPhone = await fetch(`${baseUrl}/api/clients`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ raison_sociale: 'Test', telephone: '0612<script>' }),
  });
  assert.equal(badClientPhone.status, 400);

  const badClientType = await fetch(`${baseUrl}/api/clients`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ raison_sociale: 'Test', type: 'invalid-type' }),
  });
  assert.equal(badClientType.status, 400);

  const validClientRes = await fetch(`${baseUrl}/api/clients`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      raison_sociale: 'Valid SARL',
      email: 'contact@valid.ma',
      telephone: '+212 5 22 00 11 22',
    }),
  });
  assert.equal(validClientRes.status, 201);
  const validClientBody = await validClientRes.json();
  assert.equal(validClientBody.data.type, 'société');
});

test('All seeded ERP collections and settings pass /api/erp/sync validation', () => {
  const seed = createSeedDatabase();
  const settingsRes = validateSettingsPatch(seed.settings as unknown as Record<string, unknown>);
  assert.equal(settingsRes.valid, true, `Seeded settings invalid: ${JSON.stringify(settingsRes)}`);

  const arrayKeys = [
    'payrolls',
    'clients',
    'projects',
    'contracts',
    'invoices',
    'quotes',
    'payments',
    'expenses',
    'expenseCategories',
    'dailyReports',
    'attendanceRecords',
    'siteVisits',
  ] as const;

  for (const key of arrayKeys) {
    const res = validateSyncCollectionRows(key, seed[key] as unknown[]);
    assert.equal(res.valid, true, `Seeded ${key} invalid: ${JSON.stringify(res)}`);
  }
});

