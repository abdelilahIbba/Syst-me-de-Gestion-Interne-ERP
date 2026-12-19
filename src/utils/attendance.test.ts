/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAttendanceCsv,
  filterAttendanceRecords,
  getAttendanceSummary,
  upsertGroupAttendanceBatch,
} from './attendance.ts';
import { AttendanceRecord, Employee } from '../types/index.ts';

const sampleEmployees: Employee[] = [
  {
    id: 'EMP-1',
    matricule: 'M01',
    nom: 'Alami',
    prenom: 'Sara',
    cin: 'AB123',
    date_naissance: '1995-01-01',
    telephone: '+212600000001',
    email: 'sara@devnapp.ma',
    adresse: 'Casa',
    poste: 'Dev',
    departement: 'Technique',
    type_contrat: 'CDI',
    date_embauche: '2024-01-01',
    salaire_brut_base: 12000,
    salaire_net_base: 9800,
    numero_cnss: '111',
    mode_paiement: 'virement',
    rib: '000',
    statut: 'actif',
  },
  {
    id: 'EMP-2',
    matricule: 'M02',
    nom: 'Bennani',
    prenom: 'Omar',
    cin: 'CD456',
    date_naissance: '1994-01-01',
    telephone: '+212600000002',
    email: 'omar@devnapp.ma',
    adresse: 'Casa',
    poste: 'RH',
    departement: 'RH',
    type_contrat: 'CDI',
    date_embauche: '2024-01-01',
    salaire_brut_base: 11000,
    salaire_net_base: 9000,
    numero_cnss: '222',
    mode_paiement: 'virement',
    rib: '000',
    statut: 'actif',
  },
];

test('upsertGroupAttendanceBatch creates new records and updates existing ones without duplicating', () => {
  const initial: AttendanceRecord[] = [
    {
      id: 'ATT-1',
      employee_id: 'EMP-1',
      date: '2026-10-31',
      status: 'present',
      check_in: '09:00',
    },
  ];

  const result = upsertGroupAttendanceBatch(
    initial,
    [
      { employee_id: 'EMP-1', date: '2026-10-31', status: 'late', check_in: '09:30', note: '=SUM(A1:A2)' },
      { employee_id: 'EMP-2', date: '2026-10-31', status: 'remote', check_in: '09:00' },
    ],
    'Admin',
    '2026-10-31 10:00'
  );

  assert.equal(result.created, 1);
  assert.equal(result.updated, 1);
  assert.equal(result.records.length, 2);

  const emp1 = result.records.find((r) => r.employee_id === 'EMP-1');
  assert.equal(emp1?.status, 'late');
  assert.equal(emp1?.check_in, '09:30');
  // Neutralizes spreadsheet formula prefix
  assert.ok(emp1?.note?.startsWith("'="));
});

test('getAttendanceSummary computes accurate counts and attendance rate', () => {
  const records: AttendanceRecord[] = [
    { id: '1', employee_id: 'EMP-1', date: '2026-10-31', status: 'present' },
    { id: '2', employee_id: 'EMP-2', date: '2026-10-31', status: 'absent' },
  ];

  const summary = getAttendanceSummary(records, ['EMP-1', 'EMP-2', 'EMP-3'], '2026-10-31');
  assert.equal(summary.total, 3);
  assert.equal(summary.marked, 2);
  assert.equal(summary.unmarked, 1);
  assert.equal(summary.present, 1);
  assert.equal(summary.absent, 1);
  assert.equal(summary.attendanceRate, 33);
});

test('filterAttendanceRecords filters by status and department', () => {
  const records: AttendanceRecord[] = [
    { id: '1', employee_id: 'EMP-1', date: '2026-10-31', status: 'present' },
    { id: '2', employee_id: 'EMP-2', date: '2026-10-31', status: 'remote' },
  ];

  const techOnly = filterAttendanceRecords(records, { department: 'Technique' }, sampleEmployees);
  assert.equal(techOnly.length, 1);
  assert.equal(techOnly[0].employee_id, 'EMP-1');

  const remoteOnly = filterAttendanceRecords(records, { status: 'remote' }, sampleEmployees);
  assert.equal(remoteOnly.length, 1);
  assert.equal(remoteOnly[0].employee_id, 'EMP-2');
});

test('buildAttendanceCsv outputs UTF-8 BOM CSV with formula neutralization', () => {
  const records: AttendanceRecord[] = [
    { id: '1', employee_id: 'EMP-1', date: '2026-10-31', status: 'present', check_in: '09:00', note: '+cmd()' },
  ];
  const csv = buildAttendanceCsv(records, sampleEmployees, { present: 'Présent' });
  assert.ok(csv.startsWith('\uFEFF'));
  assert.ok(csv.includes('Présent'));
  assert.ok(csv.includes("'+cmd()"));
});
