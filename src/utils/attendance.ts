/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { AttendanceRecord, AttendanceStatus, Employee } from '../types';
import { sanitizeForSheet } from './calculations';

export const ATTENDANCE_STATUSES: AttendanceStatus[] = [
  'present',
  'remote',
  'late',
  'absent',
  'excused',
];

export interface AttendanceSummary {
  total: number;
  marked: number;
  unmarked: number;
  present: number;
  remote: number;
  late: number;
  absent: number;
  excused: number;
  attendanceRate: number; // % of active employees marked present, remote, or late
}

export interface GroupAttendanceEntry {
  employee_id: string;
  date: string;
  status: AttendanceStatus;
  check_in?: string;
  note?: string;
}

export interface AttendanceFilter {
  date?: string;
  employeeId?: string;
  status?: AttendanceStatus | 'all';
  department?: string;
}

/**
 * Computes daily attendance KPIs across active employees.
 */
export function getAttendanceSummary(
  records: AttendanceRecord[],
  activeEmployeeIds: string[],
  date: string
): AttendanceSummary {
  const activeSet = new Set(activeEmployeeIds);
  const byEmployee = new Map<string, AttendanceRecord>();

  for (const rec of records) {
    if (rec.date === date && activeSet.has(rec.employee_id)) {
      byEmployee.set(rec.employee_id, rec);
    }
  }

  let present = 0;
  let remote = 0;
  let late = 0;
  let absent = 0;
  let excused = 0;

  for (const rec of byEmployee.values()) {
    switch (rec.status) {
      case 'present':
        present++;
        break;
      case 'remote':
        remote++;
        break;
      case 'late':
        late++;
        break;
      case 'absent':
        absent++;
        break;
      case 'excused':
        excused++;
        break;
    }
  }

  const total = activeEmployeeIds.length;
  const marked = byEmployee.size;
  const unmarked = Math.max(0, total - marked);
  const attending = present + remote + late;
  const attendanceRate = total > 0 ? Math.round((attending / total) * 100) : 0;

  return {
    total,
    marked,
    unmarked,
    present,
    remote,
    late,
    absent,
    excused,
    attendanceRate,
  };
}

/**
 * Inserts new attendance records or updates existing ones for the same (employee_id, date) pair.
 */
export function upsertGroupAttendanceBatch(
  existing: AttendanceRecord[],
  entries: GroupAttendanceEntry[],
  markedBy: string,
  nowIso: string = new Date().toISOString().replace('T', ' ').slice(0, 16)
): { records: AttendanceRecord[]; created: number; updated: number } {
  const nextRecords = existing.map((r) => ({ ...r }));
  const indexMap = new Map<string, number>();

  nextRecords.forEach((rec, idx) => {
    indexMap.set(`${rec.employee_id}::${rec.date}`, idx);
  });

  let created = 0;
  let updated = 0;

  entries.forEach((entry, seq) => {
    const key = `${entry.employee_id}::${entry.date}`;
    const existingIdx = indexMap.get(key);
    const cleanedNote = entry.note !== undefined ? sanitizeForSheet(entry.note.trim()) : undefined;
    const cleanedCheckIn = entry.check_in ? entry.check_in.trim() : undefined;

    if (existingIdx !== undefined) {
      const prev = nextRecords[existingIdx];
      nextRecords[existingIdx] = {
        ...prev,
        status: entry.status,
        check_in: cleanedCheckIn !== undefined ? cleanedCheckIn : prev.check_in,
        note: cleanedNote !== undefined ? cleanedNote : prev.note,
        marked_by: markedBy,
        marked_at: nowIso,
      };
      updated++;
    } else {
      const newRecord: AttendanceRecord = {
        id: `ATT-${entry.date.replace(/-/g, '')}-${entry.employee_id}-${seq}`,
        employee_id: entry.employee_id,
        date: entry.date,
        status: entry.status,
        ...(cleanedCheckIn ? { check_in: cleanedCheckIn } : {}),
        ...(cleanedNote ? { note: cleanedNote } : {}),
        marked_by: markedBy,
        marked_at: nowIso,
      };
      nextRecords.unshift(newRecord);
      // Shift stored indices because we unshifted to front
      for (const [k, i] of indexMap.entries()) {
        indexMap.set(k, i + 1);
      }
      indexMap.set(key, 0);
      created++;
    }
  });

  return { records: nextRecords, created, updated };
}

/**
 * Filters attendance records by date, employee, status, and employee department.
 */
export function filterAttendanceRecords(
  records: AttendanceRecord[],
  filter: AttendanceFilter,
  employees: Employee[]
): AttendanceRecord[] {
  const empMap = new Map(employees.map((e) => [e.id, e]));

  return records
    .filter((rec) => {
      if (filter.date && rec.date !== filter.date) return false;
      if (filter.employeeId && filter.employeeId !== 'all' && rec.employee_id !== filter.employeeId) return false;
      if (filter.status && filter.status !== 'all' && rec.status !== filter.status) return false;
      if (filter.department && filter.department !== 'all') {
        const emp = empMap.get(rec.employee_id);
        if (!emp || emp.departement !== filter.department) return false;
      }
      return true;
    })
    .sort((a, b) => (a.date === b.date ? a.employee_id.localeCompare(b.employee_id) : b.date.localeCompare(a.date)));
}

function escapeCsvCell(value: string): string {
  const safe = sanitizeForSheet(value);
  if (/[",;\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

/**
 * Builds a UTF-8 CSV export string with spreadsheet formula injection protection.
 */
export function buildAttendanceCsv(
  records: AttendanceRecord[],
  employees: Employee[],
  statusLabels?: Partial<Record<AttendanceStatus, string>>
): string {
  const empMap = new Map(employees.map((e) => [e.id, e]));
  const header = ['Date', 'Matricule', 'Employé', 'Département', 'Statut', 'Heure arrivée', 'Note', 'Pointé par', 'Horodatage'];

  const rows = records.map((rec) => {
    const emp = empMap.get(rec.employee_id);
    const empName = emp ? `${emp.prenom} ${emp.nom}` : rec.employee_id;
    const statusText = statusLabels?.[rec.status] || rec.status;
    return [
      rec.date,
      emp?.matricule || '',
      empName,
      emp?.departement || '',
      statusText,
      rec.check_in || '',
      rec.note || '',
      rec.marked_by || '',
      rec.marked_at || '',
    ].map((cell) => escapeCsvCell(String(cell))).join(';');
  });

  return '\uFEFF' + [header.join(';'), ...rows].join('\r\n');
}
