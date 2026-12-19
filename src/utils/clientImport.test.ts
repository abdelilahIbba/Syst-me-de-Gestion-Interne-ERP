/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { parseClientImportRows } from './clientImport.ts';
import { canDeleteClientSafely } from './clientDelete.ts';
import { Client, Contract, Invoice, Project } from '../types/index.ts';

const existingClients: Client[] = [
  {
    id: 'CLI-1',
    code_client: 'CLI-MAROTECH',
    raison_sociale: 'MaroTech Distribution SARL',
    type: 'société',
    ice: '001928374000032',
    if: '111',
    rc: 'Casa 1',
    contact_nom: 'Hassan',
    contact_fonction: 'DG',
    telephone: '+212522000001',
    email: 'h@marotech.ma',
    adresse: 'Casa',
    ville: 'Casablanca',
    statut: 'actif',
    commercial_id: 'EMP-004',
    date_creation: '2026-01-01',
    notes: '',
  },
];

test('parseClientImportRows maps FR/EN/AR headers and separates valid, duplicate, and invalid rows', () => {
  const preview = parseClientImportRows(
    [
      // Valid FR row
      {
        'Raison sociale': 'Atlas Digital SARL',
        ICE: '009998887770001',
        Email: 'contact@atlasdigital.ma',
        Ville: 'Rabat',
        Statut: 'prospect',
        Type: 'société',
        Notes: '=HYPERLINK("bad")',
      },
      // Valid AR row
      {
        'اسم الشركة': 'نور للتقنية',
        'الهاتف': '+212661000099',
        'المدينة': 'طنجة',
      },
      // Duplicate against existing DB by ICE
      {
        Company: 'Another Name',
        ICE: '001928374000032',
      },
      // Duplicate within file by name
      {
        Company: 'atlas digital sarl',
      },
      // Invalid: missing name
      {
        Email: 'noname@example.com',
      },
      // Invalid: bad email
      {
        Company: 'Bad Email Corp',
        Email: 'not-an-email',
      },
    ],
    existingClients,
    { defaultCommercialId: 'EMP-004', today: '2026-10-31' }
  );

  assert.equal(preview.valid.length, 2);
  assert.equal(preview.duplicates.length, 2);
  assert.equal(preview.invalid.length, 2);
  assert.equal(preview.total, 6);

  assert.equal(preview.valid[0].data.statut, 'prospect');
  assert.equal(preview.valid[0].data.ville, 'Rabat');
  assert.ok(preview.valid[0].data.notes.startsWith("'="));

  assert.equal(preview.duplicates[0].reason, 'duplicate_ice_existing');
  assert.equal(preview.duplicates[1].reason, 'duplicate_name_file');
  assert.equal(preview.invalid[0].reason, 'missing_name');
  assert.equal(preview.invalid[1].reason, 'invalid_email');
});

test('canDeleteClientSafely blocks deletion when linked records exist', () => {
  const projects = [{ id: 'P1', client_id: 'CLI-1' }] as Project[];
  const contracts = [{ id: 'C1', client_id: 'CLI-1' }] as Contract[];
  const invoices = [{ id: 'I1', client_id: 'CLI-2' }] as Invoice[];

  const blocked = canDeleteClientSafely('CLI-1', projects, contracts, invoices);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.counts.projects, 1);
  assert.equal(blocked.counts.contracts, 1);
  assert.equal(blocked.counts.invoices, 0);

  const allowed = canDeleteClientSafely('CLI-99', projects, contracts, invoices);
  assert.equal(allowed.allowed, true);
});
