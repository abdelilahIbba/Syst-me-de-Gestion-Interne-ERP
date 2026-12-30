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
import { createExpressApp, reloadServerStateFromDisk, resetServerState, setPersistOverrideForTests } from '../../server.ts';
import { adminAuth } from '../lib/firebase-admin.ts';
import {
  evaluateAccountLock,
  filterPublicSettings,
  isAllowedGoogleDomain,
  isCallerOwnRole,
  isPrivateOrReservedIp,
  mergeCollectionRowsById,
  passesOptionalGoogleDomainRestriction,
  validateSheetsWebhookUrlStrict,
} from '../../server/security.ts';

let server: http.Server;
let baseUrl: string;
let tempStorePath: string;
let superAdminToken: string;
let adminToken: string;
let adminUserId: string;
let empToken: string;
let empUserId: string;

const SUPER_PASS = 'SuperSec!2026';
const ADMIN_PASS = 'AdminSec!2026';
const EMP_PASS = 'EmpSec!2026';

test.before(async () => {
  delete process.env.ADMIN_PASSWORD;
  delete process.env.ALLOWED_GOOGLE_DOMAIN;
  tempStorePath = path.join(os.tmpdir(), `devnapp-sec-test-${process.pid}-${Date.now()}.json`);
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

  // Setup super admin
  const statusRes = await (await fetch(`${baseUrl}/api/auth/bootstrap-status`)).json();
  assert.equal('adminEmail' in statusRes, false, 'bootstrap-status must not leak adminEmail');

  const setupRes = await (
    await fetch(`${baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: SUPER_PASS, confirmPassword: SUPER_PASS }),
    })
  ).json();
  superAdminToken = setupRes.token;

  // Create regular admin (has manage_users & manage_roles, NOT super_admin)
  const adminCreate = await (
    await fetch(`${baseUrl}/api/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superAdminToken}` },
      body: JSON.stringify({
        name: 'Admin Test',
        email: 'admin.sec@devnapp.ma',
        role: 'admin',
        password: ADMIN_PASS,
      }),
    })
  ).json();
  adminUserId = adminCreate.data.id;

  const adminLogin = await (
    await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin.sec@devnapp.ma', password: ADMIN_PASS }),
    })
  ).json();
  adminToken = adminLogin.token;

  // Create employee bound to EMP-002
  const empCreate = await (
    await fetch(`${baseUrl}/api/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superAdminToken}` },
      body: JSON.stringify({
        name: 'Employe Sec',
        email: 'emp.sec@devnapp.ma',
        role: 'employe',
        employee_id: 'EMP-002',
        password: EMP_PASS,
      }),
    })
  ).json();
  empUserId = empCreate.data.id;

  const empLogin = await (
    await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'emp.sec@devnapp.ma', password: EMP_PASS }),
    })
  ).json();
  empToken = empLogin.token;
});

test.after(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  if (tempStorePath && fs.existsSync(tempStorePath)) {
    fs.unlinkSync(tempStorePath);
  }
});

test('isPrivateOrReservedIp blocks IPv4, IPv6, metadata, and IPv4-mapped loopback ranges', () => {
  assert.equal(isPrivateOrReservedIp('127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('10.0.0.5'), true);
  assert.equal(isPrivateOrReservedIp('172.16.4.1'), true);
  assert.equal(isPrivateOrReservedIp('192.168.1.10'), true);
  assert.equal(isPrivateOrReservedIp('169.254.169.254'), true);
  assert.equal(isPrivateOrReservedIp('::1'), true);
  assert.equal(isPrivateOrReservedIp('::ffff:127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('fe80::1'), true);
  assert.equal(isPrivateOrReservedIp('fd00::1'), true);
  assert.equal(isPrivateOrReservedIp('142.250.180.14'), false);
});

test('validateSheetsWebhookUrlStrict allows only Google Apps Script HTTPS hosts and rejects IP literals', async () => {
  const nonGoogle = await validateSheetsWebhookUrlStrict('https://evil.example.com/steal', { skipDns: true });
  assert.equal(nonGoogle.valid, false);

  const ipLiteral = await validateSheetsWebhookUrlStrict('https://142.250.180.14/macros/s/abc/exec', { skipDns: true });
  assert.equal(ipLiteral.valid, false);

  const httpScheme = await validateSheetsWebhookUrlStrict('http://script.google.com/macros/s/abc/exec', { skipDns: true });
  assert.equal(httpScheme.valid, false);

  const validGoogle = await validateSheetsWebhookUrlStrict('https://script.google.com/macros/s/abc/exec', { skipDns: true });
  assert.equal(validGoogle.valid, true);
});

test('isAllowedGoogleDomain requires explicit domain match', () => {
  assert.equal(isAllowedGoogleDomain('stranger@gmail.com', ''), false);
  assert.equal(isAllowedGoogleDomain('stranger@gmail.com', 'devnapp.ma'), false);
  assert.equal(isAllowedGoogleDomain('staff@devnapp.ma', '@devnapp.ma'), true);
});

test('evaluateAccountLock supports time-bounded expiry', () => {
  const future = new Date(Date.now() + 60_000).toISOString();
  const past = new Date(Date.now() - 60_000).toISOString();
  assert.deepEqual(evaluateAccountLock({ failed_attempts: 5, locked_until: future }), {
    locked: true,
    expired: false,
  });
  assert.deepEqual(evaluateAccountLock({ failed_attempts: 5, locked_until: past }), {
    locked: false,
    expired: true,
  });
  assert.deepEqual(evaluateAccountLock({ failed_attempts: 0, locked_until: null }), {
    locked: false,
    expired: false,
  });
});

test('Bootstrap and CRUD GET routes enforce RBAC and scrub sensitive fields for employe', async () => {
  const boot = await (
    await fetch(`${baseUrl}/api/erp/bootstrap`, {
      headers: { Authorization: `Bearer ${empToken}` },
    })
  ).json();

  assert.equal(boot.success, true);
  assert.equal(boot.data.payrolls, undefined);
  assert.equal(boot.data.invoices, undefined);
  assert.equal(boot.data.expenses, undefined);
  assert.equal(boot.data.auditLogs, undefined);
  assert.equal(boot.data.settings.sheets_webhook_url, undefined);
  assert.equal(boot.data.settings.rib, undefined);
  assert.equal(boot.data.settings.ice, undefined);
  assert.equal(boot.data.settings.session_timeout_hours, undefined);
  assert.ok(boot.data.settings.company_name);

  // Employee directory scrubbed to own record with zeroed sensitive fields
  for (const e of boot.data.employees || []) {
    assert.equal(e.id, 'EMP-002');
    assert.equal(e.salaire_brut_base, 0);
    assert.equal(e.rib, '');
    assert.equal(e.cin, '');
    assert.equal(e.numero_cnss, '');
  }

  // Client reference list scrubs tax IDs and contact details
  for (const c of boot.data.clients || []) {
    assert.equal(c.ice, '');
    assert.equal(c.email, '');
    assert.equal(c.telephone, '');
  }

  // Direct CRUD GET endpoints reject unauthorized roles
  for (const route of ['/api/employees', '/api/payrolls', '/api/invoices', '/api/expenses', '/api/quotes', '/api/payments', '/api/projects', '/api/contracts']) {
    const res = await fetch(`${baseUrl}${route}`, {
      headers: { Authorization: `Bearer ${empToken}` },
    });
    assert.equal(res.status, 403, `employe must receive 403 on ${route}`);
  }
});

test('PUT /api/erp/sync blocks audit log tampering and preserves other employees records', async () => {
  // Even super_admin cannot wipe auditLogs via bulk sync
  const wipeAudit = await fetch(`${baseUrl}/api/erp/sync`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superAdminToken}` },
    body: JSON.stringify({ auditLogs: [] }),
  });
  assert.equal(wipeAudit.status, 403);

  // Seed another employee's report via super_admin
  await fetch(`${baseUrl}/api/daily-reports`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superAdminToken}` },
    body: JSON.stringify({ employee_id: 'EMP-001', date: '2026-12-19', heures_total: 8 }),
  });

  // Employee sends empty dailyReports array trying to wipe EMP-001's report
  const empSync = await fetch(`${baseUrl}/api/erp/sync`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${empToken}` },
    body: JSON.stringify({ dailyReports: [] }),
  });
  assert.equal(empSync.status, 200);

  // EMP-001's report must still exist
  const allReports = await (
    await fetch(`${baseUrl}/api/daily-reports`, {
      headers: { Authorization: `Bearer ${superAdminToken}` },
    })
  ).json();
  assert.ok(
    allReports.data.some((r: { employee_id: string; date: string }) => r.employee_id === 'EMP-001' && r.date === '2026-12-19'),
    'EMP-001 daily report must survive employe sync'
  );
});

test('Sheets webhook proxy rejects non-admin callers and arbitrary domains', async () => {
  const empCall = await fetch(`${baseUrl}/api/integrations/sheets-sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${empToken}` },
    body: JSON.stringify({ webhookUrl: 'https://script.google.com/macros/s/test/exec' }),
  });
  assert.equal(empCall.status, 403);

  const arbitraryHost = await fetch(`${baseUrl}/api/integrations/sheets-sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ webhookUrl: 'https://evil.example.com/exfil' }),
  });
  assert.equal(arbitraryHost.status, 400);

  const unsavedGoogle = await fetch(`${baseUrl}/api/integrations/sheets-sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ webhookUrl: 'https://script.google.com/macros/s/unsaved/exec' }),
  });
  assert.equal(unsavedGoogle.status, 400);
});

test('Admin cannot escalate to super_admin, reset super_admin password, or create super_admin users', async () => {
  const createSa = await fetch(`${baseUrl}/api/users`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      name: 'Fake SA',
      email: 'fake.sa@devnapp.ma',
      role: 'super_admin',
      password: 'ValidPassword!123',
    }),
  });
  assert.equal(createSa.status, 403);

  const selfPromote = await fetch(`${baseUrl}/api/users/${adminUserId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ role: 'super_admin' }),
  });
  assert.equal(selfPromote.status, 403);

  const usersList = await (
    await fetch(`${baseUrl}/api/users`, { headers: { Authorization: `Bearer ${superAdminToken}` } })
  ).json();
  const superAdminUser = usersList.data.find((u: { role: string }) => u.role === 'super_admin');
  assert.ok(superAdminUser);

  const resetSa = await fetch(`${baseUrl}/api/users/${superAdminUser.id}/reset-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ password: 'HijackedPassword!99' }),
  });
  assert.equal(resetSa.status, 403);

  const delSa = await fetch(`${baseUrl}/api/users/${superAdminUser.id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(delSa.status, 403);

  // Confirm admin can still legitimately update normal employee
  const updateEmp = await fetch(`${baseUrl}/api/users/${empUserId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ name: 'Employe Sec Updated' }),
  });
  assert.equal(updateEmp.status, 200);
});

test('Login returns uniform error messages and locks temporarily after 5 failures', async () => {
  const unknownRes = await (
    await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'doesnotexist@devnapp.ma', password: 'WrongPassword!1' }),
    })
  ).json();

  const wrongPassRes = await (
    await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'emp.sec@devnapp.ma', password: 'WrongPassword!1' }),
    })
  ).json();

  assert.equal(unknownRes.error, wrongPassRes.error);

  for (let i = 0; i < 4; i++) {
    await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'emp.sec@devnapp.ma', password: 'WrongPassword!1' }),
    });
  }

  const lockedRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'emp.sec@devnapp.ma', password: EMP_PASS }),
  });
  assert.equal(lockedRes.status, 429);
});

test('Firebase login never auto-creates users, enforces domain restriction on link, and uses uniform refusal error', async () => {
  const originalVerify = adminAuth.verifyIdToken.bind(adminAuth);
  const previousDomain = process.env.ALLOWED_GOOGLE_DOMAIN;

  // Create a suspended user and an active user matching @devnapp.ma
  await fetch(`${baseUrl}/api/users`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superAdminToken}` },
    body: JSON.stringify({
      name: 'Suspended Google',
      email: 'suspended.g@devnapp.ma',
      role: 'employe',
      active: false,
      password: 'ValidPassword!123',
    }),
  });
  await fetch(`${baseUrl}/api/users`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superAdminToken}` },
    body: JSON.stringify({
      name: 'Outside Domain User',
      email: 'partner@external.org',
      role: 'employe',
      active: true,
      password: 'ValidPassword!123',
    }),
  });

  const beforeUsers = await (
    await fetch(`${baseUrl}/api/users`, { headers: { Authorization: `Bearer ${superAdminToken}` } })
  ).json();
  const initialCount = beforeUsers.data.length;

  try {
    process.env.ALLOWED_GOOGLE_DOMAIN = 'devnapp.ma';

    let nextPayload: Record<string, unknown> = {};
    let shouldThrow = false;
    (adminAuth as { verifyIdToken: typeof adminAuth.verifyIdToken }).verifyIdToken = (async () => {
      if (shouldThrow) throw Object.assign(new Error('bad token'), { code: 'auth/invalid-id-token' });
      return nextPayload as never;
    }) as typeof adminAuth.verifyIdToken;

    const errors = new Set<string>();

    // 1) Unverified email
    nextPayload = { uid: 'fb-1', email: 'admin.sec@devnapp.ma', email_verified: false };
    const rUnverified = await fetch(`${baseUrl}/api/auth/firebase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken: 'tok-unverified' }),
    });
    assert.equal(rUnverified.status, 401);
    errors.add((await rUnverified.json()).error);

    // 2) Unknown verified email matching ALLOWED_GOOGLE_DOMAIN must NOT auto-create a user; queued as waitlist_pending
    nextPayload = { uid: 'fb-2', email: 'newcomer@devnapp.ma', name: 'Newcomer Test', email_verified: true };
    const rUnknown = await fetch(`${baseUrl}/api/auth/firebase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken: 'tok-unknown' }),
    });
    assert.equal(rUnknown.status, 403);
    const unknownBody = await rUnknown.json();
    assert.equal(unknownBody.status, 'waitlist_pending');
    assert.equal(Boolean(unknownBody.token), false);

    // 3) Existing active user outside ALLOWED_GOOGLE_DOMAIN is refused when domain is set
    nextPayload = { uid: 'fb-3', email: 'partner@external.org', email_verified: true };
    const rWrongDomain = await fetch(`${baseUrl}/api/auth/firebase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken: 'tok-wrong-domain' }),
    });
    assert.equal(rWrongDomain.status, 401);
    errors.add((await rWrongDomain.json()).error);

    // 4) Suspended pre-existing user
    nextPayload = { uid: 'fb-4', email: 'suspended.g@devnapp.ma', email_verified: true };
    const rSuspended = await fetch(`${baseUrl}/api/auth/firebase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken: 'tok-suspended' }),
    });
    assert.equal(rSuspended.status, 401);
    errors.add((await rSuspended.json()).error);

    // 5) Invalid/throwing token
    shouldThrow = true;
    const rInvalid = await fetch(`${baseUrl}/api/auth/firebase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken: 'tok-invalid' }),
    });
    assert.equal(rInvalid.status, 401);
    errors.add((await rInvalid.json()).error);

    // All 401 refusal messages must be identical
    assert.equal(errors.size, 1, `Expected uniform Firebase refusal message, got: ${[...errors].join(' | ')}`);

    // No user was auto-created, and newcomer was queued in access-requests as pending
    const afterUsers = await (
      await fetch(`${baseUrl}/api/users`, { headers: { Authorization: `Bearer ${superAdminToken}` } })
    ).json();
    assert.equal(afterUsers.data.length, initialCount);

    const waitlistRes = await (
      await fetch(`${baseUrl}/api/access-requests?status=pending`, {
        headers: { Authorization: `Bearer ${superAdminToken}` },
      })
    ).json();
    assert.equal(waitlistRes.success, true);
    assert.ok(waitlistRes.data.some((r: { email: string; status: string }) => r.email === 'newcomer@devnapp.ma' && r.status === 'pending'));

    // 6) Existing active user matching ALLOWED_GOOGLE_DOMAIN succeeds
    shouldThrow = false;
    nextPayload = { uid: 'fb-ok', email: 'admin.sec@devnapp.ma', email_verified: true };
    const rOk = await fetch(`${baseUrl}/api/auth/firebase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken: 'tok-ok' }),
    });
    assert.equal(rOk.status, 200);
    const okData = await rOk.json();
    assert.ok(okData.token);
    assert.equal(okData.user.email, 'admin.sec@devnapp.ma');

    // Unit check for optional domain restriction helper
    assert.equal(passesOptionalGoogleDomainRestriction('anyone@example.org', ''), true);
    assert.equal(passesOptionalGoogleDomainRestriction('anyone@example.org', 'devnapp.ma'), false);
    assert.equal(passesOptionalGoogleDomainRestriction('staff@devnapp.ma', 'devnapp.ma'), true);
  } finally {
    (adminAuth as { verifyIdToken: typeof adminAuth.verifyIdToken }).verifyIdToken = originalVerify;
    if (previousDomain === undefined) delete process.env.ALLOWED_GOOGLE_DOMAIN;
    else process.env.ALLOWED_GOOGLE_DOMAIN = previousDomain;
  }
});

test('GET /api/settings enforces manage_settings and /api/settings/public exposes only allowlisted fields', async () => {
  const empFull = await fetch(`${baseUrl}/api/settings`, {
    headers: { Authorization: `Bearer ${empToken}` },
  });
  assert.equal(empFull.status, 403);

  const adminFull = await fetch(`${baseUrl}/api/settings`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(adminFull.status, 200);

  const pubRes = await (
    await fetch(`${baseUrl}/api/settings/public`, {
      headers: { Authorization: `Bearer ${empToken}` },
    })
  ).json();
  assert.equal(pubRes.success, true);
  assert.ok(pubRes.data.company_name);
  assert.equal('sheets_webhook_url' in pubRes.data, false);
  assert.equal('rib' in pubRes.data, false);
  assert.equal('ice' in pubRes.data, false);
  assert.equal('if_number' in pubRes.data, false);
  assert.equal('session_timeout_hours' in pubRes.data, false);

  const unitPub = filterPublicSettings({
    company_name: 'ACME',
    ice: '123',
    if_number: '456',
    rc: '789',
    patente: '000',
    rib: 'SECRET',
    adresse: 'Addr',
    ville: 'Rabat',
    telephone: '05',
    email: 'a@b.c',
    logo_url: '/logo.png',
    default_vat_rate: 20,
    cnss_rate_employee: 4.48,
    cnss_ceiling: 6000,
    amo_rate_employee: 2.26,
    daily_report_cutoff_hour: '18:30',
    reminder_delay_days: 15,
    session_timeout_hours: 8,
    invoice_legal_notes: 'legal',
    sheets_webhook_url: 'https://script.google.com/macros/s/secret/exec',
    enable_gps: true,
  });
  assert.deepEqual(Object.keys(unitPub).sort(), [
    'company_name',
    'daily_report_cutoff_hour',
    'enable_gps',
    'logo_url',
    'ville',
  ]);
});

test('PUT /api/erp/sync blocks non-admin whole-array replacement, merges rows for admin, and isolates siteVisits/dailyReports', async () => {
  // Create a commercial user (has manage_clients, NOT admin)
  const commPass = 'CommSec!2026';
  await fetch(`${baseUrl}/api/users`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superAdminToken}` },
    body: JSON.stringify({
      name: 'Commercial Sec',
      email: 'comm.sec@devnapp.ma',
      role: 'commercial',
      password: commPass,
    }),
  });
  const commLogin = await (
    await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'comm.sec@devnapp.ma', password: commPass }),
    })
  ).json();

  // Non-admin with manage_clients CANNOT replace whole clients array via sync
  const commWipe = await fetch(`${baseUrl}/api/erp/sync`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${commLogin.token}` },
    body: JSON.stringify({ clients: [] }),
  });
  assert.equal(commWipe.status, 403);

  // Admin sending empty clients array does NOT delete existing rows (row-level merge only)
  const clientsBefore = await (
    await fetch(`${baseUrl}/api/clients`, { headers: { Authorization: `Bearer ${adminToken}` } })
  ).json();
  assert.ok(clientsBefore.data.length > 0);
  const adminSyncEmpty = await fetch(`${baseUrl}/api/erp/sync`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ clients: [] }),
  });
  assert.equal(adminSyncEmpty.status, 200);
  const clientsAfter = await (
    await fetch(`${baseUrl}/api/clients`, { headers: { Authorization: `Bearer ${adminToken}` } })
  ).json();
  assert.equal(clientsAfter.data.length, clientsBefore.data.length);

  // Seed another employee's site visit and daily report via super_admin
  const seededVisit = await (
    await fetch(`${baseUrl}/api/site-visits`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superAdminToken}` },
      body: JSON.stringify({ employee_id: 'EMP-001', client_id: 'CLI-001', date: '2026-12-19', motif: 'Seed' }),
    })
  ).json();
  const seededReport = await (
    await fetch(`${baseUrl}/api/daily-reports`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superAdminToken}` },
      body: JSON.stringify({ employee_id: 'EMP-001', date: '2026-12-19', heures_total: 7 }),
    })
  ).json();

  // Re-login as employe (wait: emp.sec was locked by earlier test; create a fresh employee user)
  const emp2Pass = 'EmpTwo!2026';
  await fetch(`${baseUrl}/api/users`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superAdminToken}` },
    body: JSON.stringify({
      name: 'Employe Sync',
      email: 'emp.sync@devnapp.ma',
      role: 'employe',
      employee_id: 'EMP-002',
      password: emp2Pass,
    }),
  });
  const emp2Login = await (
    await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'emp.sync@devnapp.ma', password: emp2Pass }),
    })
  ).json();

  // Employee cannot overwrite another employee's daily report by ID
  const hijackReport = await fetch(`${baseUrl}/api/erp/sync`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${emp2Login.token}` },
    body: JSON.stringify({
      dailyReports: [{ id: seededReport.data.id, employee_id: 'EMP-002', date: '2026-12-19', heures_total: 0 }],
    }),
  });
  assert.equal(hijackReport.status, 403);

  // Employee cannot spoof another employee's employee_id in siteVisits
  const spoofVisit = await fetch(`${baseUrl}/api/erp/sync`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${emp2Login.token}` },
    body: JSON.stringify({
      siteVisits: [{ id: seededVisit.data.id, employee_id: 'EMP-001', client_id: 'CLI-001', date: '2026-12-19' }],
    }),
  });
  assert.equal(spoofVisit.status, 403);

  // Legitimate own-row upsert works and preserves EMP-001's visit
  const ownVisit = await fetch(`${baseUrl}/api/erp/sync`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${emp2Login.token}` },
    body: JSON.stringify({
      siteVisits: [{ id: 'VIS-EMP2-1', employee_id: 'EMP-002', client_id: 'CLI-001', date: '2026-12-19', motif: 'Mine' }],
    }),
  });
  assert.equal(ownVisit.status, 200);
  const allVisits = await (
    await fetch(`${baseUrl}/api/site-visits`, { headers: { Authorization: `Bearer ${superAdminToken}` } })
  ).json();
  assert.ok(allVisits.data.some((v: { id: string }) => v.id === seededVisit.data.id));
  assert.ok(allVisits.data.some((v: { id: string }) => v.id === 'VIS-EMP2-1'));

  // Unit test for mergeCollectionRowsById
  const merged = mergeCollectionRowsById(
    [
      { id: 'A', label: 'oldA' },
      { id: 'B', label: 'oldB' },
    ],
    [{ id: 'A', label: 'newA' }, { id: 'C', label: 'newC' }]
  );
  assert.equal(merged.length, 3);
  assert.deepEqual(
    merged.find((r) => r.id === 'A'),
    { id: 'A', label: 'newA' }
  );
  assert.deepEqual(
    merged.find((r) => r.id === 'B'),
    { id: 'B', label: 'oldB' }
  );
});

test('Users and roles block self-editing employee_id, lockout fields, and own role', async () => {
  const selfEmpId = await fetch(`${baseUrl}/api/users/${adminUserId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ employee_id: 'EMP-001' }),
  });
  assert.equal(selfEmpId.status, 403);

  const selfAttempts = await fetch(`${baseUrl}/api/users/${adminUserId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ failed_attempts: 0, locked_until: '2099-01-01T00:00:00.000Z' }),
  });
  assert.equal(selfAttempts.status, 403);

  const selfMustChange = await fetch(`${baseUrl}/api/users/${adminUserId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ must_change_password: true }),
  });
  assert.equal(selfMustChange.status, 403);

  const rolesRes = await (
    await fetch(`${baseUrl}/api/roles`, { headers: { Authorization: `Bearer ${adminToken}` } })
  ).json();
  const adminRole = rolesRes.data.find((r: { key: string }) => r.key === 'admin');
  assert.ok(adminRole);

  // Admin cannot edit own role via PUT /api/roles/:id or PUT /api/roles/:id/permissions
  const editOwnRole = await fetch(`${baseUrl}/api/roles/${adminRole.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ name: 'Hijacked Admin' }),
  });
  assert.equal(editOwnRole.status, 403);

  const editOwnPerms = await fetch(`${baseUrl}/api/roles/${adminRole.id}/permissions`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ permissions: ['view_dashboard'] }),
  });
  assert.equal(editOwnPerms.status, 403);

  // Admin cannot create a role with own key
  const createOwnKey = await fetch(`${baseUrl}/api/roles`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ name: 'Admin Clone', key: 'admin', permissions: ['view_dashboard'] }),
  });
  assert.equal(createOwnKey.status, 403);

  // Unit check for isCallerOwnRole
  assert.equal(isCallerOwnRole({ id: 'ROLE-002', key: 'admin' }, { role: 'admin', role_id: 'ROLE-002' }), true);
  assert.equal(isCallerOwnRole({ id: 'ROLE-002', key: 'custom' }, { role: 'admin', role_id: 'ROLE-002' }), true);
  assert.equal(isCallerOwnRole({ id: 'ROLE-003', key: 'rh' }, { role: 'admin', role_id: 'ROLE-002' }), false);
});

test('PUT /api/users/:id leaves stored record unchanged when self-edit validation fails', async () => {
  const beforeUsers = await (
    await fetch(`${baseUrl}/api/users`, { headers: { Authorization: `Bearer ${superAdminToken}` } })
  ).json();
  const beforeAdmin = beforeUsers.data.find((u: { id: string; name: string }) => u.id === adminUserId);
  assert.ok(beforeAdmin);

  const rejected = await fetch(`${baseUrl}/api/users/${adminUserId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ name: 'Should Not Persist', employee_id: 'EMP-999' }),
  });
  assert.equal(rejected.status, 403);

  const afterUsers = await (
    await fetch(`${baseUrl}/api/users`, { headers: { Authorization: `Bearer ${superAdminToken}` } })
  ).json();
  const afterAdmin = afterUsers.data.find((u: { id: string; name: string }) => u.id === adminUserId);
  assert.equal(afterAdmin.name, beforeAdmin.name);
  assert.equal(afterAdmin.employee_id || '', beforeAdmin.employee_id || '');
});

test('Mutating routes return 500 without internal details and roll back state when persistence fails', async () => {
  const beforeUsers = await (
    await fetch(`${baseUrl}/api/users`, { headers: { Authorization: `Bearer ${superAdminToken}` } })
  ).json();
  const beforeEmp = beforeUsers.data.find((u: { id: string; name: string }) => u.id === empUserId);
  assert.ok(beforeEmp);

  const beforeClients = await (
    await fetch(`${baseUrl}/api/clients`, { headers: { Authorization: `Bearer ${adminToken}` } })
  ).json();
  const initialClientCount = beforeClients.data.length;

  try {
    setPersistOverrideForTests(async () => {
      throw new Error('postgres://secret-host:5432/db password=leak');
    });

    const syncRes = await fetch(`${baseUrl}/api/erp/sync`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        clients: [{ id: 'CLI-FAIL-1', code_client: 'CLI-999', raison_sociale: 'Must Roll Back SARL' }],
      }),
    });
    assert.equal(syncRes.status, 500);
    const syncText = await syncRes.text();
    for (const secretFragment of ['postgres://', 'secret-host', 'password', 'leak', 'at ']) {
      assert.equal(syncText.includes(secretFragment), false, `sync error leaked "${secretFragment}"`);
    }

    const userRes = await fetch(`${baseUrl}/api/users/${empUserId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ name: 'Must Not Persist Name' }),
    });
    assert.equal(userRes.status, 500);
    const userText = await userRes.text();
    for (const secretFragment of ['postgres://', 'secret-host', 'password', 'leak', 'at ']) {
      assert.equal(userText.includes(secretFragment), false, `user error leaked "${secretFragment}"`);
    }

    const clientRes = await fetch(`${baseUrl}/api/clients`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ raison_sociale: 'Must Not Create Client SARL' }),
    });
    assert.equal(clientRes.status, 500);
    const clientText = await clientRes.text();
    for (const secretFragment of ['postgres://', 'secret-host', 'password', 'leak', 'at ']) {
      assert.equal(clientText.includes(secretFragment), false, `client error leaked "${secretFragment}"`);
    }
  } finally {
    setPersistOverrideForTests(null);
  }

  const afterClients = await (
    await fetch(`${baseUrl}/api/clients`, { headers: { Authorization: `Bearer ${adminToken}` } })
  ).json();
  assert.equal(afterClients.data.length, initialClientCount);
  assert.equal(
    afterClients.data.some((c: { id: string; raison_sociale: string }) => c.id === 'CLI-FAIL-1' || c.raison_sociale === 'Must Not Create Client SARL'),
    false
  );

  const afterUsers = await (
    await fetch(`${baseUrl}/api/users`, { headers: { Authorization: `Bearer ${superAdminToken}` } })
  ).json();
  const afterEmp = afterUsers.data.find((u: { id: string; name: string }) => u.id === empUserId);
  assert.equal(afterEmp.name, beforeEmp.name);
});

test('Manager with manage_team_reports can only sync own dailyReports and siteVisits rows', async () => {
  const rolesRes = await (
    await fetch(`${baseUrl}/api/roles`, { headers: { Authorization: `Bearer ${superAdminToken}` } })
  ).json();
  const chefRole = rolesRes.data.find((r: { key: string; permissions: string[] }) => r.key === 'chef_equipe');
  assert.ok(chefRole);
  assert.ok(chefRole.permissions.includes('manage_team_reports'));

  const managerPass = 'MgrSec!2026';
  const createMgr = await fetch(`${baseUrl}/api/users`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superAdminToken}` },
    body: JSON.stringify({
      name: 'Chef Equipe Sec',
      email: 'chef.sec@devnapp.ma',
      role: 'chef_equipe',
      employee_id: 'EMP-003',
      password: managerPass,
    }),
  });
  assert.equal(createMgr.status, 201);

  const mgrLogin = await (
    await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'chef.sec@devnapp.ma', password: managerPass }),
    })
  ).json();
  const mgrToken = mgrLogin.token;

  const seededReport = await (
    await fetch(`${baseUrl}/api/daily-reports`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superAdminToken}` },
      body: JSON.stringify({ employee_id: 'EMP-001', date: '2026-12-20', heures_total: 8 }),
    })
  ).json();
  const seededVisit = await (
    await fetch(`${baseUrl}/api/site-visits`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superAdminToken}` },
      body: JSON.stringify({ employee_id: 'EMP-001', client_id: 'CLI-001', date: '2026-12-20', motif: 'Seeded Mgr' }),
    })
  ).json();

  // Cannot create dailyReports row for another employee
  const createOtherReport = await fetch(`${baseUrl}/api/erp/sync`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mgrToken}` },
    body: JSON.stringify({
      dailyReports: [{ id: 'REP-MGR-OTHER', employee_id: 'EMP-001', date: '2026-12-20', heures_total: 3 }],
    }),
  });
  assert.equal(createOtherReport.status, 403);

  // Cannot modify existing dailyReports row belonging to another employee
  const modifyOtherReport = await fetch(`${baseUrl}/api/erp/sync`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mgrToken}` },
    body: JSON.stringify({
      dailyReports: [{ id: seededReport.data.id, employee_id: 'EMP-003', date: '2026-12-20', heures_total: 1 }],
    }),
  });
  assert.equal(modifyOtherReport.status, 403);

  // Cannot modify existing siteVisits row belonging to another employee
  const modifyOtherVisit = await fetch(`${baseUrl}/api/erp/sync`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mgrToken}` },
    body: JSON.stringify({
      siteVisits: [{ id: seededVisit.data.id, employee_id: 'EMP-001', client_id: 'CLI-001', date: '2026-12-20', motif: 'Hijack' }],
    }),
  });
  assert.equal(modifyOtherVisit.status, 403);

  // Can create and update own dailyReports and siteVisits rows
  const ownReport = await fetch(`${baseUrl}/api/erp/sync`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mgrToken}` },
    body: JSON.stringify({
      dailyReports: [{ id: 'REP-MGR-OWN', employee_id: 'EMP-003', date: '2026-12-20', heures_total: 8 }],
      siteVisits: [{ id: 'VIS-MGR-OWN', employee_id: 'EMP-003', client_id: 'CLI-001', date: '2026-12-20', motif: 'Own' }],
    }),
  });
  assert.equal(ownReport.status, 200);
});

test('PUT /api/erp/sync returns 403 for non-admin updates to counters', async () => {
  const commLogin = await (
    await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'comm.sec@devnapp.ma', password: 'CommSec!2026' }),
    })
  ).json();

  const res = await fetch(`${baseUrl}/api/erp/sync`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${commLogin.token}` },
    body: JSON.stringify({ counters: { invoice: 999 } }),
  });
  assert.equal(res.status, 403);
});

test('PUT /api/erp/sync is atomic across multiple keys when a later key is forbidden', async () => {
  const res = await fetch(`${baseUrl}/api/erp/sync`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${empToken}` },
    body: JSON.stringify({
      dailyReports: [{ id: 'REP-ATOMIC-1', employee_id: 'EMP-002', date: '2026-12-20', heures_total: 4 }],
      clients: [],
    }),
  });
  assert.equal(res.status, 403);

  const allReports = await (
    await fetch(`${baseUrl}/api/daily-reports`, {
      headers: { Authorization: `Bearer ${superAdminToken}` },
    })
  ).json();
  assert.equal(
    allReports.data.some((r: { id: string }) => r.id === 'REP-ATOMIC-1'),
    false,
    'REP-ATOMIC-1 must not be persisted when a later sync key is forbidden'
  );
});

test('Unauthenticated GET /api/settings/public returns 401', async () => {
  const res = await fetch(`${baseUrl}/api/settings/public`);
  assert.equal(res.status, 401);
});

test('Unlinked employee cannot POST/PUT unlinked or foreign dailyReports or siteVisits', async () => {
  const unlinkedPass = 'Unlinked!2026';
  const createRes = await fetch(`${baseUrl}/api/users`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superAdminToken}` },
    body: JSON.stringify({
      name: 'Employe Sans ID',
      email: 'unlinked.sec@devnapp.ma',
      role: 'employe',
      employee_id: '',
      password: unlinkedPass,
    }),
  });
  assert.equal(createRes.status, 201);

  const loginRes = await (
    await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'unlinked.sec@devnapp.ma', password: unlinkedPass }),
    })
  ).json();
  const unlinkedToken = loginRes.token;

  // Seed an unlinked report and visit via super_admin bulk sync (POST rightly requires non-empty employee_id)
  const seedBlank = await fetch(`${baseUrl}/api/erp/sync`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superAdminToken}` },
    body: JSON.stringify({
      dailyReports: [{ id: 'REP-BLANK-OWNER', employee_id: '', date: '2026-12-20', heures_total: 4 }],
      siteVisits: [{ id: 'VIS-BLANK-OWNER', employee_id: '', client_id: 'CLI-001', date: '2026-12-20', motif: 'Blank owner' }],
    }),
  });
  assert.equal(seedBlank.status, 200);

  // Dedicated REST routes reject unlinked employee on blank, whitespace, or foreign owner
  const postRepEmpty = await fetch(`${baseUrl}/api/daily-reports`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${unlinkedToken}` },
    body: JSON.stringify({ employee_id: '', date: '2026-12-20', heures_total: 8 }),
  });
  assert.equal(postRepEmpty.status, 400);

  const postRepWhitespace = await fetch(`${baseUrl}/api/daily-reports`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${unlinkedToken}` },
    body: JSON.stringify({ employee_id: '   ', date: '2026-12-20', heures_total: 8 }),
  });
  assert.equal(postRepWhitespace.status, 403);

  const postRepForeign = await fetch(`${baseUrl}/api/daily-reports`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${unlinkedToken}` },
    body: JSON.stringify({ employee_id: 'EMP-001', date: '2026-12-20', heures_total: 8 }),
  });
  assert.equal(postRepForeign.status, 403);

  const putRep = await fetch(`${baseUrl}/api/daily-reports/REP-BLANK-OWNER`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${unlinkedToken}` },
    body: JSON.stringify({ heures_total: 9 }),
  });
  assert.equal(putRep.status, 403);

  const postVisWhitespace = await fetch(`${baseUrl}/api/site-visits`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${unlinkedToken}` },
    body: JSON.stringify({ employee_id: '   ', client_id: 'CLI-001', date: '2026-12-20', motif: 'Bypass' }),
  });
  assert.equal(postVisWhitespace.status, 403);

  const postVisForeign = await fetch(`${baseUrl}/api/site-visits`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${unlinkedToken}` },
    body: JSON.stringify({ employee_id: 'EMP-001', client_id: 'CLI-001', date: '2026-12-20', motif: 'Bypass' }),
  });
  assert.equal(postVisForeign.status, 403);

  const putVis = await fetch(`${baseUrl}/api/site-visits/VIS-BLANK-OWNER`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${unlinkedToken}` },
    body: JSON.stringify({ motif: 'Bypassed' }),
  });
  assert.equal(putVis.status, 403);

  // Bulk sync also rejects unlinked employee rows
  const syncRep = await fetch(`${baseUrl}/api/erp/sync`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${unlinkedToken}` },
    body: JSON.stringify({
      dailyReports: [{ id: 'REP-BLANK-OWNER', employee_id: '', date: '2026-12-20', heures_total: 1 }],
    }),
  });
  assert.equal(syncRep.status, 403);

  const syncVis = await fetch(`${baseUrl}/api/erp/sync`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${unlinkedToken}` },
    body: JSON.stringify({
      siteVisits: [{ id: 'VIS-BLANK-OWNER', employee_id: '', client_id: 'CLI-001', date: '2026-12-20' }],
    }),
  });
  assert.equal(syncVis.status, 403);
});

test('Employees cannot self-approve daily reports while managers can validate them', async () => {
  // POST self-approval rejected
  for (const payload of [
    { employee_id: 'EMP-002', date: '2026-12-21', heures_total: 8, statut: 'validé' },
    { employee_id: 'EMP-002', date: '2026-12-21', heures_total: 8, valide_par: 'EMP-002' },
    { employee_id: 'EMP-002', date: '2026-12-21', heures_total: 8, commentaire_manager: 'OK' },
  ]) {
    const res = await fetch(`${baseUrl}/api/daily-reports`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${empToken}` },
      body: JSON.stringify(payload),
    });
    assert.equal(res.status, 403, `POST /api/daily-reports must reject ${JSON.stringify(payload)}`);
  }

  // Legitimate draft creation works
  const created = await fetch(`${baseUrl}/api/daily-reports`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${empToken}` },
    body: JSON.stringify({ employee_id: 'EMP-002', date: '2026-12-21', heures_total: 8, statut: 'soumis' }),
  });
  assert.equal(created.status, 201);
  const reportId = (await created.json()).data.id;

  // PUT self-approval rejected
  for (const patch of [
    { statut: 'validé' },
    { valide_par: 'EMP-002' },
    { commentaire_manager: 'Self approved' },
  ]) {
    const res = await fetch(`${baseUrl}/api/daily-reports/${reportId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${empToken}` },
      body: JSON.stringify(patch),
    });
    assert.equal(res.status, 403, `PUT /api/daily-reports/:id must reject ${JSON.stringify(patch)}`);
  }

  // PUT /api/erp/sync self-approval rejected
  for (const patch of [
    { statut: 'validé' },
    { valide_par: 'EMP-002' },
    { commentaire_manager: 'Self approved via sync' },
  ]) {
    const res = await fetch(`${baseUrl}/api/erp/sync`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${empToken}` },
      body: JSON.stringify({
        dailyReports: [{ id: reportId, employee_id: 'EMP-002', date: '2026-12-21', heures_total: 8, ...patch }],
      }),
    });
    assert.equal(res.status, 403, `PUT /api/erp/sync must reject ${JSON.stringify(patch)}`);
  }

  // Manager (chef_equipe) can still validate employee report via dedicated route
  const mgrLogin = await (
    await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'chef.sec@devnapp.ma', password: 'MgrSec!2026' }),
    })
  ).json();
  const validateRes = await fetch(`${baseUrl}/api/daily-reports/${reportId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mgrLogin.token}` },
    body: JSON.stringify({ statut: 'validé', commentaire_manager: 'Validé par chef' }),
  });
  assert.equal(validateRes.status, 200);
  const validated = await validateRes.json();
  assert.equal(validated.data.statut, 'validé');
  assert.equal(validated.data.commentaire_manager, 'Validé par chef');
});

test('POST endpoints reject duplicate client-supplied IDs with 409 Conflict', async () => {
  const clientRes = await fetch(`${baseUrl}/api/clients`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superAdminToken}` },
    body: JSON.stringify({ id: 'CLI-DUP-1', raison_sociale: 'Original Client SARL' }),
  });
  assert.equal(clientRes.status, 201);

  const dupClient = await fetch(`${baseUrl}/api/clients`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superAdminToken}` },
    body: JSON.stringify({ id: 'CLI-DUP-1', raison_sociale: 'Overwritten Client SARL' }),
  });
  assert.equal(dupClient.status, 409);

  const clientsAfter = await (
    await fetch(`${baseUrl}/api/clients`, { headers: { Authorization: `Bearer ${superAdminToken}` } })
  ).json();
  const origClient = clientsAfter.data.find((c: { id: string }) => c.id === 'CLI-DUP-1');
  assert.equal(origClient.raison_sociale, 'Original Client SARL');

  const repRes = await fetch(`${baseUrl}/api/daily-reports`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superAdminToken}` },
    body: JSON.stringify({ id: 'REP-DUP-1', employee_id: 'EMP-001', date: '2026-12-22', heures_total: 8 }),
  });
  assert.equal(repRes.status, 201);

  const dupRep = await fetch(`${baseUrl}/api/daily-reports`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superAdminToken}` },
    body: JSON.stringify({ id: 'REP-DUP-1', employee_id: 'EMP-002', date: '2026-12-22', heures_total: 1 }),
  });
  assert.equal(dupRep.status, 409);

  const visRes = await fetch(`${baseUrl}/api/site-visits`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superAdminToken}` },
    body: JSON.stringify({ id: 'VIS-DUP-1', employee_id: 'EMP-001', client_id: 'CLI-001', date: '2026-12-22', motif: 'Original' }),
  });
  assert.equal(visRes.status, 201);

  const dupVis = await fetch(`${baseUrl}/api/site-visits`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superAdminToken}` },
    body: JSON.stringify({ id: 'VIS-DUP-1', employee_id: 'EMP-002', client_id: 'CLI-001', date: '2026-12-22', motif: 'Squat' }),
  });
  assert.equal(dupVis.status, 409);
});

test('Self password change via PUT /api/users/:id does not clear failed_attempts', async () => {
  const initialPass = 'LockTest!2026';
  const nextPass = 'LockTest!2027';
  const createRes = await (
    await fetch(`${baseUrl}/api/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superAdminToken}` },
      body: JSON.stringify({
        name: 'Lock Check User',
        email: 'lockcheck.sec@devnapp.ma',
        role: 'admin',
        password: initialPass,
      }),
    })
  ).json();
  const lockUserId = createRes.data.id;

  const loginRes = await (
    await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'lockcheck.sec@devnapp.ma', password: initialPass }),
    })
  ).json();
  const lockUserToken = loginRes.token;

  // Super admin sets failed_attempts = 2 on the user
  const setAttempts = await fetch(`${baseUrl}/api/users/${lockUserId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superAdminToken}` },
    body: JSON.stringify({ failed_attempts: 2 }),
  });
  assert.equal(setAttempts.status, 200);

  // User updates their own password
  const selfPass = await fetch(`${baseUrl}/api/users/${lockUserId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${lockUserToken}` },
    body: JSON.stringify({ password: nextPass }),
  });
  assert.equal(selfPass.status, 200);

  const afterUsers = await (
    await fetch(`${baseUrl}/api/users`, { headers: { Authorization: `Bearer ${superAdminToken}` } })
  ).json();
  const updatedUser = afterUsers.data.find((u: { id: string; failed_attempts?: number }) => u.id === lockUserId);
  assert.equal(updatedUser.failed_attempts, 2, 'Self password change must not reset failed_attempts');
});

test('Sessions persist across server reload from disk and are revoked on logout', async () => {
  // Verify token works before reload
  const beforeMe = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(beforeMe.status, 200);

  // Simulate server restart by reloading state from disk
  reloadServerStateFromDisk(tempStorePath);

  const afterMe = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(afterMe.status, 200, 'Session token must survive server reload');

  // Logout revokes the persisted session across reloads too
  const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(logoutRes.status, 200);

  reloadServerStateFromDisk(tempStorePath);
  const afterLogout = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(afterLogout.status, 401, 'Logged-out session must remain revoked after reload');
});
