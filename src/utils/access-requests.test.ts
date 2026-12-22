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
import { isAllowedGoogleDomain, passesOptionalGoogleDomainRestriction } from '../../server/security.ts';
import { adminAuth } from '../lib/firebase-admin.ts';

let server: http.Server;
let baseUrl: string;
let tempStorePath: string;
let superAdminToken: string;
let adminToken: string;
let empToken: string;
let rhToken: string;
let comptableToken: string;

const SUPER_PASS = 'SuperWait!2026';
const ADMIN_PASS = 'AdminWait!2026';
const EMP_PASS = 'EmpWait!2026';
const RH_PASS = 'RhWait!2026';
const COMP_PASS = 'CompWait!2026';

async function createAndLogin(email: string, role: string, name: string, password: string): Promise<string> {
  const createRes = await fetch(`${baseUrl}/api/users`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superAdminToken}` },
    body: JSON.stringify({ name, email, role, password }),
  });
  assert.equal(createRes.status, 201);

  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(loginRes.status, 200);
  const body = await loginRes.json();
  return body.token;
}

test.before(async () => {
  delete process.env.ADMIN_PASSWORD;
  delete process.env.ALLOWED_GOOGLE_DOMAIN;
  tempStorePath = path.join(os.tmpdir(), `devnapp-waitlist-test-${process.pid}-${Date.now()}.json`);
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

  adminToken = await createAndLogin('admin.wl@devnapp.ma', 'admin', 'Admin WL', ADMIN_PASS);
  empToken = await createAndLogin('emp.wl@devnapp.ma', 'employe', 'Emp WL', EMP_PASS);
  rhToken = await createAndLogin('rh.wl@devnapp.ma', 'rh', 'RH WL', RH_PASS);
  comptableToken = await createAndLogin('comp.wl@devnapp.ma', 'comptable', 'Comp WL', COMP_PASS);
});

test.after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try {
    if (fs.existsSync(tempStorePath)) fs.unlinkSync(tempStorePath);
  } catch {
    // ignore cleanup error
  }
});

test('Google waitlist enforces pending gate, RBAC, approval, rejection, record-only edit/delete, CSV export, and audit trail', async () => {
  const originalVerify = adminAuth.verifyIdToken.bind(adminAuth);
  let nextPayload: Record<string, unknown> = {};
  (adminAuth as { verifyIdToken: typeof adminAuth.verifyIdToken }).verifyIdToken = (async () =>
    nextPayload as never) as typeof adminAuth.verifyIdToken;

  try {
    // 1) Unknown verified Google user lands on waitlist with 403 waitlist_pending and NO session token
    nextPayload = {
      uid: 'fb-wl-alice',
      email: 'alice.google@gmail.com',
      name: '=SUM(1,1)',
      email_verified: true,
    };
    const r1 = await fetch(`${baseUrl}/api/auth/firebase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken: 'tok-alice-1' }),
    });
    assert.equal(r1.status, 403);
    const b1 = await r1.json();
    assert.equal(b1.status, 'waitlist_pending');
    assert.equal(Boolean(b1.token), false);

    // 2) Repeat attempt increments attempt_count without duplicating record or creating user
    const r2 = await fetch(`${baseUrl}/api/auth/firebase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken: 'tok-alice-2' }),
    });
    assert.equal(r2.status, 403);
    const b2 = await r2.json();
    assert.equal(b2.status, 'waitlist_pending');

    // Also ensure alice is NOT in /api/users
    const usersBefore = await (
      await fetch(`${baseUrl}/api/users`, { headers: { Authorization: `Bearer ${superAdminToken}` } })
    ).json();
    assert.equal(
      usersBefore.data.some((u: { email: string }) => u.email === 'alice.google@gmail.com'),
      false
    );

    // Ensure accessRequests is NOT exposed via /api/erp/bootstrap
    const bootRes = await (
      await fetch(`${baseUrl}/api/erp/bootstrap`, { headers: { Authorization: `Bearer ${adminToken}` } })
    ).json();
    assert.equal('accessRequests' in (bootRes.data || {}), false);

    // 3) Unauthenticated and non-admin roles (employe, rh, comptable) are blocked from ALL waitlist routes
    const listUnauth = await fetch(`${baseUrl}/api/access-requests`);
    assert.equal(listUnauth.status, 401);

    for (const [label, tok] of [
      ['employe', empToken],
      ['rh', rhToken],
      ['comptable', comptableToken],
    ] as const) {
      const g = await fetch(`${baseUrl}/api/access-requests`, { headers: { Authorization: `Bearer ${tok}` } });
      assert.equal(g.status, 403, `${label} must not list waitlist`);
      const ex = await fetch(`${baseUrl}/api/access-requests/export`, { headers: { Authorization: `Bearer ${tok}` } });
      assert.equal(ex.status, 403, `${label} must not export waitlist`);
    }

    // 4) Admin reads waitlist and sees Alice with attempt_count = 2
    const listAdmin = await (
      await fetch(`${baseUrl}/api/access-requests`, { headers: { Authorization: `Bearer ${adminToken}` } })
    ).json();
    assert.equal(listAdmin.success, true);
    const aliceReq = listAdmin.data.find((r: { email: string }) => r.email === 'alice.google@gmail.com');
    assert.ok(aliceReq);
    assert.equal(aliceReq.status, 'pending');
    assert.equal(aliceReq.attempt_count, 2);

    // Non-admin cannot approve/reject/edit/delete even with exact request ID
    for (const [method, suffix, body] of [
      ['POST', `/${aliceReq.id}/approve`, { role: 'employe' }],
      ['POST', `/${aliceReq.id}/reject`, { notes: 'nope' }],
      ['PUT', `/${aliceReq.id}`, { notes: 'hacked' }],
      ['DELETE', `/${aliceReq.id}`, undefined],
    ] as const) {
      const resp = await fetch(`${baseUrl}/api/access-requests${suffix}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${empToken}`,
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      assert.equal(resp.status, 403, `employe must not ${method} ${suffix}`);
    }

    // 5) Regular admin CANNOT approve or edit into super_admin
    const escApprove = await fetch(`${baseUrl}/api/access-requests/${aliceReq.id}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ role: 'super_admin' }),
    });
    assert.equal(escApprove.status, 403);

    const escEdit = await fetch(`${baseUrl}/api/access-requests/${aliceReq.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ assigned_role: 'super_admin' }),
    });
    assert.equal(escEdit.status, 403);

    // 6) Admin approves Alice as employe -> creates active linked user -> Google login now returns 200
    const approveRes = await fetch(`${baseUrl}/api/access-requests/${aliceReq.id}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ role: 'employe', notes: 'Approved by Admin' }),
    });
    assert.equal(approveRes.status, 200);
    const approveBody = await approveRes.json();
    assert.equal(approveBody.data.status, 'approved');
    assert.equal(approveBody.user.role, 'employe');
    assert.equal(approveBody.user.email, 'alice.google@gmail.com');

    const aliceLoginOk = await fetch(`${baseUrl}/api/auth/firebase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken: 'tok-alice-approved' }),
    });
    assert.equal(aliceLoginOk.status, 200);
    const aliceLoginBody = await aliceLoginOk.json();
    assert.ok(aliceLoginBody.token);
    assert.equal(aliceLoginBody.user.email, 'alice.google@gmail.com');

    // 7) PUT edits waitlist RECORD metadata only (never mutates approved user in db.users)
    const editRes = await fetch(`${baseUrl}/api/access-requests/${aliceReq.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ name: 'Alice Edited', notes: 'Updated note only', assigned_role: 'rh' }),
    });
    assert.equal(editRes.status, 200);
    const editBody = await editRes.json();
    assert.equal(editBody.data.name, 'Alice Edited');
    assert.equal(editBody.data.assigned_role, 'rh');

    const usersAfterEdit = await (
      await fetch(`${baseUrl}/api/users`, { headers: { Authorization: `Bearer ${superAdminToken}` } })
    ).json();
    const aliceUser = usersAfterEdit.data.find((u: { email: string }) => u.email === 'alice.google@gmail.com');
    assert.ok(aliceUser);
    assert.equal(aliceUser.role, 'employe', 'PUT on waitlist must never modify db.users');

    // 8) Second unknown user -> rejected -> stays blocked with 403 waitlist_rejected
    nextPayload = {
      uid: 'fb-wl-bob',
      email: 'bob.google@gmail.com',
      name: 'Bob Google',
      email_verified: true,
    };
    const bobWait = await fetch(`${baseUrl}/api/auth/firebase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken: 'tok-bob-1' }),
    });
    assert.equal(bobWait.status, 403);

    const listWithBob = await (
      await fetch(`${baseUrl}/api/access-requests`, { headers: { Authorization: `Bearer ${adminToken}` } })
    ).json();
    const bobReq = listWithBob.data.find((r: { email: string }) => r.email === 'bob.google@gmail.com');
    assert.ok(bobReq);

    const rejectRes = await fetch(`${baseUrl}/api/access-requests/${bobReq.id}/reject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ notes: 'Not authorized' }),
    });
    assert.equal(rejectRes.status, 200);

    const bobRetry = await fetch(`${baseUrl}/api/auth/firebase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken: 'tok-bob-2' }),
    });
    assert.equal(bobRetry.status, 403);
    const bobRetryBody = await bobRetry.json();
    assert.equal(bobRetryBody.status, 'waitlist_rejected');
    assert.equal(Boolean(bobRetryBody.token), false);

    // 9) CSV export neutralizes formulas (=SUM(1,1)) and logs export action
    nextPayload = {
      uid: 'fb-wl-formula',
      email: 'formula@gmail.com',
      name: '=SUM(1,1)',
      email_verified: true,
    };
    await fetch(`${baseUrl}/api/auth/firebase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken: 'tok-formula' }),
    });

    const csvRes = await fetch(`${baseUrl}/api/access-requests/export`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(csvRes.status, 200);
    assert.match(csvRes.headers.get('content-type') || '', /text\/csv/i);
    const csvBytes = new Uint8Array(await csvRes.arrayBuffer());
    assert.equal(csvBytes[0], 0xef, 'CSV should include UTF-8 BOM byte 0');
    assert.equal(csvBytes[1], 0xbb, 'CSV should include UTF-8 BOM byte 1');
    assert.equal(csvBytes[2], 0xbf, 'CSV should include UTF-8 BOM byte 2');
    const csvText = new TextDecoder('utf-8').decode(csvBytes);
    assert.ok(csvText.includes("'=SUM(1,1)"), 'CSV export must neutralize spreadsheet formulas');
    assert.ok(csvText.includes('alice.google@gmail.com'));
    assert.ok(csvText.includes('bob.google@gmail.com'));

    // 10) DELETE removes waitlist RECORD only; Alice's approved account STILL logs in with 200
    const delRes = await fetch(`${baseUrl}/api/access-requests/${aliceReq.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(delRes.status, 200);

    const listAfterDel = await (
      await fetch(`${baseUrl}/api/access-requests`, { headers: { Authorization: `Bearer ${adminToken}` } })
    ).json();
    assert.equal(
      listAfterDel.data.some((r: { id: string }) => r.id === aliceReq.id),
      false
    );

    nextPayload = {
      uid: 'fb-wl-alice',
      email: 'alice.google@gmail.com',
      name: 'Alice',
      email_verified: true,
    };
    const aliceStillWorks = await fetch(`${baseUrl}/api/auth/firebase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken: 'tok-alice-after-del' }),
    });
    assert.equal(aliceStillWorks.status, 200);

    // 11) Verify audit trail recorded AccessRequests actions (create, approve, reject, edit, export, delete)
    const auditBoot = await (
      await fetch(`${baseUrl}/api/erp/bootstrap`, { headers: { Authorization: `Bearer ${superAdminToken}` } })
    ).json();
    const arLogs = (auditBoot.data.auditLogs || []).filter(
      (l: { table: string }) => l.table === 'AccessRequests'
    );
    const actions = new Set(arLogs.map((l: { action: string }) => l.action));
    assert.ok(actions.has('créer'), 'auditLogs should record waitlist create');
    assert.ok(actions.has('valider'), 'auditLogs should record approve/export');
    assert.ok(actions.has('modifier'), 'auditLogs should record edit/reject');
    assert.ok(actions.has('supprimer'), 'auditLogs should record delete');
    assert.ok(
      arLogs.some((l: { enregistrement_id: string }) => l.enregistrement_id === 'EXPORT_CSV'),
      'auditLogs should record CSV export'
    );
  } finally {
    (adminAuth as { verifyIdToken: typeof adminAuth.verifyIdToken }).verifyIdToken = originalVerify;
  }
});

test('Google domain restriction ignores malformed dotless values and supports comma-separated domains', () => {
  // Misconfigured secret like "devnapp" (no TLD) must not lock out all Google accounts
  assert.equal(passesOptionalGoogleDomainRestriction('el.abdelilah@devnapp.com', 'devnapp'), true);
  assert.equal(passesOptionalGoogleDomainRestriction('elibbawiabdelilah@gmail.com', 'devnapp'), true);

  // Valid single domain remains strictly enforced
  assert.equal(passesOptionalGoogleDomainRestriction('staff@devnapp.ma', 'devnapp.ma'), true);
  assert.equal(passesOptionalGoogleDomainRestriction('stranger@gmail.com', 'devnapp.ma'), false);

  // Comma-separated valid domains work for both helpers
  assert.equal(isAllowedGoogleDomain('staff@devnapp.ma', 'devnapp.ma, devnapp.com'), true);
  assert.equal(isAllowedGoogleDomain('owner@devnapp.com', 'devnapp.ma, devnapp.com'), true);
  assert.equal(isAllowedGoogleDomain('stranger@gmail.com', 'devnapp.ma, devnapp.com'), false);
  assert.equal(passesOptionalGoogleDomainRestriction('owner@devnapp.com', 'devnapp.ma, devnapp.com'), true);
  assert.equal(passesOptionalGoogleDomainRestriction('stranger@gmail.com', 'devnapp.ma, devnapp.com'), false);
});
