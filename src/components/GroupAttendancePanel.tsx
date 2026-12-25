/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useState } from 'react';
import { useApp } from '../context/AppContext';
import { useI18n } from '../context/I18nContext';
import { AttendanceRecord, AttendanceStatus } from '../types';
import {
  ATTENDANCE_STATUSES,
  buildAttendanceCsv,
  getAttendanceSummary,
} from '../utils/attendance';
import {
  CheckCircle2,
  Clock,
  XCircle,
  FileCheck2,
  Laptop,
  Search,
  Save,
  Download,
  History,
  Users,
  CheckSquare,
  Square,
  RotateCcw,
  AlertCircle,
} from 'lucide-react';

interface GroupAttendancePanelProps {
  selectedDate: string;
}

interface DraftRow {
  status: AttendanceStatus | '';
  check_in: string;
  note: string;
  dirty: boolean;
}

const STATUS_META: Record<
  AttendanceStatus,
  {
    activeClass: string;
    badgeClass: string;
    icon: React.ComponentType<{ className?: string }>;
  }
> = {
  present: {
    activeClass: 'bg-[#0E6245] text-[#F4F8FD] border-[#0E6245] shadow-xs',
    badgeClass: 'bg-[#DCF4E8] text-[#0E6245] border-[#A7DFC3]',
    icon: CheckCircle2,
  },
  remote: {
    activeClass: 'bg-[#0284C7] text-[#F4F8FD] border-[#0284C7] shadow-xs',
    badgeClass: 'bg-[#DFF0FC] text-[#035388] border-[#A5D3F3]',
    icon: Laptop,
  },
  late: {
    activeClass: 'bg-[#B45309] text-[#F4F8FD] border-[#B45309] shadow-xs',
    badgeClass: 'bg-[#FEF3D6] text-[#8F5600] border-[#F2D388]',
    icon: Clock,
  },
  absent: {
    activeClass: 'bg-[#BE123C] text-[#F4F8FD] border-[#BE123C] shadow-xs',
    badgeClass: 'bg-[#FCE8EC] text-[#9F1239] border-[#F3BCC8]',
    icon: XCircle,
  },
  excused: {
    activeClass: 'bg-[#4338CA] text-[#F4F8FD] border-[#4338CA] shadow-xs',
    badgeClass: 'bg-[#E5E7FC] text-[#3730A3] border-[#C3C9F7]',
    icon: FileCheck2,
  },
};

export const GroupAttendancePanel: React.FC<GroupAttendancePanelProps> = ({ selectedDate }) => {
  const { employees, attendanceRecords, markGroupAttendance, queryList } = useApp();
  const { t } = useI18n();

  const [subTab, setSubTab] = useState<'marking' | 'history'>('marking');
  const [searchTerm, setSearchTerm] = useState('');
  const [departmentFilter, setDepartmentFilter] = useState('all');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [drafts, setDrafts] = useState<Record<string, DraftRow>>({});
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [savingBatch, setSavingBatch] = useState(false);

  // History filters (served from GET /api/attendance)
  const [historyStatus, setHistoryStatus] = useState<AttendanceStatus | 'all'>('all');
  const [historyDept, setHistoryDept] = useState('all');
  const [historyEmployee, setHistoryEmployee] = useState('all');
  const [historyRecords, setHistoryRecords] = useState<AttendanceRecord[]>([]);

  const activeEmployees = useMemo(
    () => employees.filter((e) => e.statut === 'actif'),
    [employees]
  );

  const departments = useMemo(() => {
    const unique = Array.from(new Set(activeEmployees.map((e) => e.departement).filter(Boolean)));
    return unique.sort();
  }, [activeEmployees]);

  const statusLabel = (st: AttendanceStatus): string => {
    switch (st) {
      case 'present':
        return t('attendance.status.present');
      case 'remote':
        return t('attendance.status.remote');
      case 'late':
        return t('attendance.status.late');
      case 'absent':
        return t('attendance.status.absent');
      case 'excused':
        return t('attendance.status.excused');
    }
  };

  // Sync draft rows when date or saved records change
  useEffect(() => {
    const nextDrafts: Record<string, DraftRow> = {};
    for (const emp of activeEmployees) {
      const existing = attendanceRecords.find(
        (rec) => rec.employee_id === emp.id && rec.date === selectedDate
      );
      nextDrafts[emp.id] = {
        status: existing?.status || '',
        check_in: existing?.check_in || '',
        note: existing?.note || '',
        dirty: false,
      };
    }
    setDrafts(nextDrafts);
    setSelectedIds(new Set());
  }, [selectedDate, activeEmployees, attendanceRecords]);

  const filteredEmployees = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return activeEmployees.filter((emp) => {
      const matchesDept = departmentFilter === 'all' || emp.departement === departmentFilter;
      const matchesSearch =
        !q ||
        `${emp.prenom} ${emp.nom}`.toLowerCase().includes(q) ||
        emp.matricule.toLowerCase().includes(q) ||
        emp.poste.toLowerCase().includes(q) ||
        emp.departement.toLowerCase().includes(q);
      return matchesDept && matchesSearch;
    });
  }, [activeEmployees, searchTerm, departmentFilter]);

  const summary = useMemo(
    () =>
      getAttendanceSummary(
        attendanceRecords,
        activeEmployees.map((e) => e.id),
        selectedDate
      ),
    [attendanceRecords, activeEmployees, selectedDate]
  );

  const dirtyCount = useMemo(
    () => Object.values(drafts).filter((d) => d.dirty && d.status !== '').length,
    [drafts]
  );

  const allFilteredSelected =
    filteredEmployees.length > 0 && filteredEmployees.every((e) => selectedIds.has(e.id));

  const toggleSelectAll = () => {
    if (allFilteredSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredEmployees.map((e) => e.id)));
    }
  };

  const toggleSelectOne = (empId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(empId)) next.delete(empId);
      else next.add(empId);
      return next;
    });
  };

  const updateDraft = (empId: string, patch: Partial<DraftRow>) => {
    setDrafts((prev) => {
      const current = prev[empId] || { status: '', check_in: '', note: '', dirty: false };
      const nextStatus = patch.status !== undefined ? patch.status : current.status;
      let nextCheckIn = patch.check_in !== undefined ? patch.check_in : current.check_in;
      if (
        patch.status &&
        (patch.status === 'present' || patch.status === 'remote' || patch.status === 'late') &&
        !nextCheckIn
      ) {
        nextCheckIn = patch.status === 'late' ? '09:30' : '09:00';
      }
      if (patch.status && (patch.status === 'absent' || patch.status === 'excused')) {
        nextCheckIn = '';
      }
      return {
        ...prev,
        [empId]: {
          ...current,
          ...patch,
          status: nextStatus,
          check_in: nextCheckIn,
          dirty: true,
        },
      };
    });
  };

  const applyBulkStatus = (status: AttendanceStatus) => {
    if (selectedIds.size === 0) return;
    setDrafts((prev) => {
      const next = { ...prev };
      for (const empId of selectedIds) {
        const current = next[empId] || { status: '', check_in: '', note: '', dirty: false };
        const defaultTime =
          status === 'present' || status === 'remote'
            ? current.check_in || '09:00'
            : status === 'late'
            ? current.check_in || '09:30'
            : '';
        next[empId] = {
          ...current,
          status,
          check_in: defaultTime,
          dirty: true,
        };
      }
      return next;
    });
    setFeedback({
      type: 'success',
      message: t('attendance.bulkApplied', {
        count: selectedIds.size,
        status: statusLabel(status),
      }),
    });
    setTimeout(() => setFeedback(null), 3500);
  };

  const handleResetDrafts = () => {
    const resetDrafts: Record<string, DraftRow> = {};
    for (const emp of activeEmployees) {
      const existing = attendanceRecords.find(
        (rec) => rec.employee_id === emp.id && rec.date === selectedDate
      );
      resetDrafts[emp.id] = {
        status: existing?.status || '',
        check_in: existing?.check_in || '',
        note: existing?.note || '',
        dirty: false,
      };
    }
    setDrafts(resetDrafts);
    setSelectedIds(new Set());
  };

  const handleSaveBatch = async () => {
    if (savingBatch) return;
    const entries = Object.entries(drafts)
      .filter(([, row]) => row.dirty && row.status !== '')
      .map(([employee_id, row]) => ({
        employee_id,
        date: selectedDate,
        status: row.status as AttendanceStatus,
        check_in: row.check_in || undefined,
        note: row.note || undefined,
      }));

    if (entries.length === 0) {
      setFeedback({ type: 'error', message: t('attendance.nothingToSave') });
      setTimeout(() => setFeedback(null), 3500);
      return;
    }

    setSavingBatch(true);
    try {
      const res = await markGroupAttendance(entries);
      if (!res.success) {
        setFeedback({ type: 'error', message: res.error || 'Échec de l’enregistrement du pointage.' });
        setTimeout(() => setFeedback(null), 5000);
        return;
      }
      setFeedback({
        type: 'success',
        message: t('attendance.savedSuccess', {
          created: res.created,
          updated: res.updated,
          date: selectedDate,
        }),
      });
      setSelectedIds(new Set());
      setTimeout(() => setFeedback(null), 4500);
    } finally {
      setSavingBatch(false);
    }
  };

  useEffect(() => {
    if (subTab !== 'history') return;
    let cancelled = false;
    void (async () => {
      const res = await queryList<AttendanceRecord>('/api/attendance', {
        status: historyStatus,
        departement: historyDept,
        employee_id: historyEmployee,
      });
      if (cancelled) return;
      if (res.ok) {
        setHistoryRecords(res.data);
      } else if (res.error) {
        setFeedback({ type: 'error', message: res.error });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [subTab, historyStatus, historyDept, historyEmployee, attendanceRecords.length]);

  const handleExportCsv = () => {
    const labels: Partial<Record<AttendanceStatus, string>> = {};
    for (const st of ATTENDANCE_STATUSES) {
      labels[st] = statusLabel(st);
    }
    const csv = buildAttendanceCsv(historyRecords, employees, labels);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `pointage_presence_${selectedDate}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-5">
      {/* KPI Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="ios-card p-4 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[11px] sm:text-xs text-[#546A8E] font-medium truncate">
              {t('attendance.kpi.rate')}
            </div>
            <div className="text-xl sm:text-2xl font-bold font-mono tabular-nums text-[#0284C7] mt-1">
              {summary.attendanceRate}%
            </div>
            <div className="text-[10px] text-[#546A8E] mt-0.5">
              {t('attendance.kpi.markedOf', { marked: summary.marked, total: summary.total })}
            </div>
          </div>
          <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-2xl bg-[#DFF0FC] text-[#0284C7] flex items-center justify-center shrink-0">
            <Users className="w-4 h-4 sm:w-5 sm:h-5" />
          </div>
        </div>

        <div className="ios-card p-4 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[11px] sm:text-xs text-[#546A8E] font-medium truncate">
              {t('attendance.kpi.present')}
            </div>
            <div className="text-xl sm:text-2xl font-bold font-mono tabular-nums text-[#0E6245] mt-1">
              {summary.present + summary.remote}
            </div>
            <div className="text-[10px] text-[#546A8E] mt-0.5">
              {t('attendance.kpi.remoteBreakdown', { remote: summary.remote })}
            </div>
          </div>
          <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-2xl bg-[#DCF4E8] text-[#0E6245] flex items-center justify-center shrink-0">
            <CheckCircle2 className="w-4 h-4 sm:w-5 sm:h-5" />
          </div>
        </div>

        <div className="ios-card p-4 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[11px] sm:text-xs text-[#546A8E] font-medium truncate">
              {t('attendance.kpi.late')}
            </div>
            <div className="text-xl sm:text-2xl font-bold font-mono tabular-nums text-[#8F5600] mt-1">
              {summary.late}
            </div>
            <div className="text-[10px] text-[#546A8E] mt-0.5">
              {t('attendance.kpi.unmarked', { count: summary.unmarked })}
            </div>
          </div>
          <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-2xl bg-[#FEF3D6] text-[#8F5600] flex items-center justify-center shrink-0">
            <Clock className="w-4 h-4 sm:w-5 sm:h-5" />
          </div>
        </div>

        <div className="ios-card p-4 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[11px] sm:text-xs text-[#546A8E] font-medium truncate">
              {t('attendance.kpi.absent')}
            </div>
            <div className="text-xl sm:text-2xl font-bold font-mono tabular-nums text-[#9F1239] mt-1">
              {summary.absent + summary.excused}
            </div>
            <div className="text-[10px] text-[#546A8E] mt-0.5">
              {t('attendance.kpi.excusedBreakdown', { excused: summary.excused })}
            </div>
          </div>
          <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-2xl bg-[#FCE8EC] text-[#9F1239] flex items-center justify-center shrink-0">
            <XCircle className="w-4 h-4 sm:w-5 sm:h-5" />
          </div>
        </div>
      </div>

      {/* Sub-navigation: Marking vs History */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="ios-segmented inline-flex items-center gap-1 text-xs font-semibold w-full sm:w-auto">
          <button
            type="button"
            onClick={() => setSubTab('marking')}
            className={`flex-1 sm:flex-none px-3.5 py-2 rounded-[10px] flex items-center justify-center gap-1.5 transition-all active:scale-[0.97] whitespace-nowrap ${
              subTab === 'marking' ? 'ios-segmented-active' : 'text-[#4B6187] hover:text-[#0D1B38]'
            }`}
          >
            <CheckSquare className="w-3.5 h-3.5" />
            <span>{t('attendance.subtab.marking')}</span>
          </button>
          <button
            type="button"
            onClick={() => setSubTab('history')}
            className={`flex-1 sm:flex-none px-3.5 py-2 rounded-[10px] flex items-center justify-center gap-1.5 transition-all active:scale-[0.97] whitespace-nowrap ${
              subTab === 'history' ? 'ios-segmented-active' : 'text-[#4B6187] hover:text-[#0D1B38]'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            <span>{t('attendance.subtab.history', { count: attendanceRecords.length })}</span>
          </button>
        </div>

        <button
          type="button"
          onClick={handleExportCsv}
          className="ios-btn-secondary px-3.5 py-2 min-h-[38px] text-xs font-semibold flex items-center justify-center gap-1.5 shrink-0"
        >
          <Download className="w-3.5 h-3.5 text-[#0284C7]" />
          <span>{t('attendance.exportCsv')}</span>
        </button>
      </div>

      {feedback && (
        <div
          className={`p-3.5 rounded-[16px] border text-xs flex items-center gap-2 font-medium ${
            feedback.type === 'success'
              ? 'bg-[#DCF4E8] border-[#A7DFC3] text-[#0E6245]'
              : 'bg-[#FCE8EC] border-[#F3BCC8] text-[#9F1239]'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0" />
          )}
          <span>{feedback.message}</span>
        </div>
      )}

      {subTab === 'marking' ? (
        <div className="space-y-4">
          {/* Filters + Group Bulk Action Bar */}
          <div className="ios-card p-3.5 sm:p-4 space-y-3.5">
            <div className="flex flex-col sm:flex-row gap-2.5">
              <div className="relative flex-1 min-w-0">
                <Search className="w-3.5 h-3.5 text-[#546A8E] absolute start-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder={t('attendance.searchPlaceholder')}
                  className="ios-input w-full ps-9 pe-3 py-2 text-xs placeholder:text-[#647BA0]"
                />
              </div>

              <select
                value={departmentFilter}
                onChange={(e) => setDepartmentFilter(e.target.value)}
                className="ios-input w-full sm:w-auto text-xs py-2 px-3 font-medium text-[#1C2E4F]"
              >
                <option value="all">{t('attendance.allDepartments')}</option>
                {departments.map((dept) => (
                  <option key={dept} value={dept}>
                    {dept}
                  </option>
                ))}
              </select>
            </div>

            {/* Bulk Action Strip */}
            <div className="pt-3 border-t border-[#DCE6F3] flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5 text-xs">
                <button
                  type="button"
                  onClick={toggleSelectAll}
                  className="ios-btn-secondary px-3 py-1.5 text-[11px] font-semibold flex items-center gap-1.5"
                >
                  {allFilteredSelected ? (
                    <CheckSquare className="w-3.5 h-3.5 text-[#0284C7]" />
                  ) : (
                    <Square className="w-3.5 h-3.5 text-[#546A8E]" />
                  )}
                  <span>
                    {allFilteredSelected ? t('attendance.deselectAll') : t('attendance.selectAll')}
                  </span>
                </button>
                <span className="text-[11px] font-semibold text-[#035388] bg-[#DFF0FC] border border-[#A5D3F3] px-2.5 py-1 rounded-lg">
                  {t('attendance.selectedCount', { count: selectedIds.size })}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-[#546A8E] font-medium me-1">
                  {t('attendance.markSelectedAs')}
                </span>
                {ATTENDANCE_STATUSES.map((st) => {
                  const meta = STATUS_META[st];
                  const Icon = meta.icon;
                  return (
                    <button
                      key={st}
                      type="button"
                      disabled={selectedIds.size === 0}
                      onClick={() => applyBulkStatus(st)}
                      className={`px-2.5 py-1.5 rounded-[11px] border text-[11px] font-semibold flex items-center gap-1 transition-all active:scale-[0.96] disabled:opacity-45 disabled:cursor-not-allowed ${meta.badgeClass}`}
                    >
                      <Icon className="w-3.5 h-3.5 shrink-0" />
                      <span>{statusLabel(st)}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Employees Attendance List: Mobile Cards + Desktop Table */}
          <div className="ios-card overflow-hidden">
            {/* Mobile Cards */}
            <div className="lg:hidden divide-y divide-[#DCE6F3]">
              {filteredEmployees.map((emp) => {
                const draft = drafts[emp.id] || { status: '', check_in: '', note: '', dirty: false };
                const checked = selectedIds.has(emp.id);

                return (
                  <div
                    key={emp.id}
                    className={`p-3.5 space-y-3 text-xs transition-colors ${
                      checked ? 'bg-[#DFF0FC]/55' : ''
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => toggleSelectOne(emp.id)}
                        className="flex items-center gap-2.5 text-start min-w-0 flex-1"
                      >
                        {checked ? (
                          <CheckSquare className="w-4 h-4 text-[#0284C7] shrink-0" />
                        ) : (
                          <Square className="w-4 h-4 text-[#7D94B8] shrink-0" />
                        )}
                        <div className="w-8 h-8 rounded-[11px] bg-[#0B1733] text-[#7DD3FC] flex items-center justify-center font-bold text-[11px] shrink-0">
                          {emp.prenom.charAt(0)}
                          {emp.nom.charAt(0)}
                        </div>
                        <div className="min-w-0">
                          <div className="font-semibold text-[#0D1B38] truncate">
                            {emp.prenom} {emp.nom}
                          </div>
                          <div className="text-[11px] text-[#546A8E] truncate">
                            {emp.departement} · {emp.matricule}
                          </div>
                        </div>
                      </button>

                      {draft.dirty && (
                        <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-sm bg-[#FEF3D6] text-[#8F5600] border border-[#F2D388] shrink-0">
                          {t('attendance.unsaved')}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {ATTENDANCE_STATUSES.map((st) => {
                        const meta = STATUS_META[st];
                        const isActive = draft.status === st;
                        return (
                          <button
                            key={st}
                            type="button"
                            onClick={() => updateDraft(emp.id, { status: st })}
                            className={`px-2.5 py-1.5 rounded-[10px] border text-[11px] font-semibold transition-all active:scale-[0.95] ${
                              isActive
                                ? meta.activeClass
                                : 'bg-[#EDF3FA] text-[#3C5073] border-[#C9D9EC] hover:border-[#0284C7]'
                            }`}
                          >
                            {statusLabel(st)}
                          </button>
                        );
                      })}
                    </div>

                    <div className="grid grid-cols-3 gap-2">
                      <input
                        type="time"
                        value={draft.check_in}
                        disabled={draft.status === 'absent' || draft.status === 'excused'}
                        onChange={(e) => updateDraft(emp.id, { check_in: e.target.value })}
                        className="ios-input px-2 py-1.5 text-[11px] font-mono disabled:opacity-50"
                        aria-label={t('attendance.col.checkIn')}
                      />
                      <input
                        type="text"
                        value={draft.note}
                        onChange={(e) => updateDraft(emp.id, { note: e.target.value })}
                        placeholder={t('attendance.notePlaceholder')}
                        className="ios-input col-span-2 px-2.5 py-1.5 text-[11px]"
                      />
                    </div>
                  </div>
                );
              })}

              {filteredEmployees.length === 0 && (
                <div className="p-8 text-center text-xs text-[#546A8E]">
                  {t('attendance.noEmployees')}
                </div>
              )}
            </div>

            {/* Desktop Table */}
            <div className="hidden lg:block overflow-x-auto">
              <table className="w-full text-start text-xs">
                <thead className="bg-[#E6EEF8] text-[#3B4F73] font-semibold border-b border-[#CFDDED]">
                  <tr>
                    <th className="py-3 px-3 text-center w-10">
                      <button
                        type="button"
                        onClick={toggleSelectAll}
                        aria-label={t('attendance.selectAll')}
                        className="inline-flex items-center justify-center"
                      >
                        {allFilteredSelected ? (
                          <CheckSquare className="w-4 h-4 text-[#0284C7]" />
                        ) : (
                          <Square className="w-4 h-4 text-[#546A8E]" />
                        )}
                      </button>
                    </th>
                    <th className="py-3 px-3 text-start">{t('attendance.col.employee')}</th>
                    <th className="py-3 px-3 text-start">{t('attendance.col.status')}</th>
                    <th className="py-3 px-3 text-start w-28">{t('attendance.col.checkIn')}</th>
                    <th className="py-3 px-4 text-start">{t('attendance.col.note')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#DCE6F3]">
                  {filteredEmployees.map((emp) => {
                    const draft = drafts[emp.id] || { status: '', check_in: '', note: '', dirty: false };
                    const checked = selectedIds.has(emp.id);

                    return (
                      <tr
                        key={emp.id}
                        className={`transition-colors ${
                          checked ? 'bg-[#DFF0FC]/50' : 'hover:bg-[#E7F0FA]/65'
                        }`}
                      >
                        <td className="py-3 px-3 text-center">
                          <button
                            type="button"
                            onClick={() => toggleSelectOne(emp.id)}
                            aria-label={`${emp.prenom} ${emp.nom}`}
                            className="inline-flex items-center justify-center"
                          >
                            {checked ? (
                              <CheckSquare className="w-4 h-4 text-[#0284C7]" />
                            ) : (
                              <Square className="w-4 h-4 text-[#7D94B8]" />
                            )}
                          </button>
                        </td>

                        <td className="py-3 px-3">
                          <div className="flex items-center gap-2.5">
                            <div className="w-8 h-8 rounded-[11px] bg-[#0B1733] text-[#7DD3FC] flex items-center justify-center font-bold text-[11px] shrink-0">
                              {emp.prenom.charAt(0)}
                              {emp.nom.charAt(0)}
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="font-semibold text-[#0D1B38]">
                                  {emp.prenom} {emp.nom}
                                </span>
                                {draft.dirty && (
                                  <span className="text-[10px] font-bold px-1.5 py-0.2 rounded-sm bg-[#FEF3D6] text-[#8F5600] border border-[#F2D388]">
                                    {t('attendance.unsaved')}
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-[#546A8E]">
                                {emp.departement} · {emp.matricule}
                              </div>
                            </div>
                          </div>
                        </td>

                        <td className="py-3 px-3">
                          <div className="flex flex-wrap gap-1">
                            {ATTENDANCE_STATUSES.map((st) => {
                              const meta = STATUS_META[st];
                              const isActive = draft.status === st;
                              return (
                                <button
                                  key={st}
                                  type="button"
                                  onClick={() => updateDraft(emp.id, { status: st })}
                                  className={`px-2 py-1 rounded-[9px] border text-[11px] font-semibold transition-all active:scale-[0.95] ${
                                    isActive
                                      ? meta.activeClass
                                      : 'bg-[#EDF3FA] text-[#3C5073] border-[#C9D9EC] hover:border-[#0284C7]'
                                  }`}
                                >
                                  {statusLabel(st)}
                                </button>
                              );
                            })}
                          </div>
                        </td>

                        <td className="py-3 px-3">
                          <input
                            type="time"
                            value={draft.check_in}
                            disabled={draft.status === 'absent' || draft.status === 'excused'}
                            onChange={(e) => updateDraft(emp.id, { check_in: e.target.value })}
                            className="ios-input w-full px-2 py-1.5 text-[11px] font-mono disabled:opacity-50"
                          />
                        </td>

                        <td className="py-3 px-4">
                          <input
                            type="text"
                            value={draft.note}
                            onChange={(e) => updateDraft(emp.id, { note: e.target.value })}
                            placeholder={t('attendance.notePlaceholder')}
                            className="ios-input w-full px-2.5 py-1.5 text-[11px]"
                          />
                        </td>
                      </tr>
                    );
                  })}

                  {filteredEmployees.length === 0 && (
                    <tr>
                      <td colSpan={5} className="py-10 text-center text-[#546A8E]">
                        {t('attendance.noEmployees')}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {/* Footer Save Bar */}
            <div className="bg-[#E6EEF8] px-4 py-3 border-t border-[#CFDDED] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
              <span className="text-[#3B4F73] font-medium">
                {dirtyCount > 0
                  ? t('attendance.pendingChanges', { count: dirtyCount })
                  : t('attendance.allSaved', { date: selectedDate })}
              </span>

              <div className="flex items-center gap-2">
                {dirtyCount > 0 && (
                  <button
                    type="button"
                    onClick={handleResetDrafts}
                    className="ios-btn-secondary px-3 py-2 min-h-[38px] text-xs font-semibold flex items-center gap-1.5"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>{t('common.cancel')}</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={dirtyCount === 0 || savingBatch}
                  onClick={() => void handleSaveBatch()}
                  className="ios-btn-primary px-4 py-2 min-h-[38px] text-xs flex items-center justify-center gap-1.5 flex-1 sm:flex-none disabled:opacity-50"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{t('attendance.saveBatchBtn')}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : (
        /* History Tab */
        <div className="space-y-4">
          <div className="ios-card p-3.5 flex flex-col sm:flex-row sm:flex-wrap gap-2.5">
            <select
              value={historyEmployee}
              onChange={(e) => setHistoryEmployee(e.target.value)}
              className="ios-input text-xs py-2 px-3 font-medium text-[#1C2E4F]"
            >
              <option value="all">{t('attendance.allEmployees')}</option>
              {employees.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.prenom} {e.nom}
                </option>
              ))}
            </select>

            <select
              value={historyDept}
              onChange={(e) => setHistoryDept(e.target.value)}
              className="ios-input text-xs py-2 px-3 font-medium text-[#1C2E4F]"
            >
              <option value="all">{t('attendance.allDepartments')}</option>
              {departments.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>

            <select
              value={historyStatus}
              onChange={(e) => setHistoryStatus(e.target.value as AttendanceStatus | 'all')}
              className="ios-input text-xs py-2 px-3 font-medium text-[#1C2E4F]"
            >
              <option value="all">{t('attendance.allStatuses')}</option>
              {ATTENDANCE_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {statusLabel(st)}
                </option>
              ))}
            </select>
          </div>

          <div className="ios-card overflow-hidden">
            {/* Mobile Cards */}
            <div className="lg:hidden divide-y divide-[#DCE6F3]">
              {historyRecords.map((rec) => {
                const emp = employees.find((e) => e.id === rec.employee_id);
                const meta = STATUS_META[rec.status];
                return (
                  <div key={rec.id} className="p-3.5 space-y-1.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[#0D1B38]">
                        {emp ? `${emp.prenom} ${emp.nom}` : rec.employee_id}
                      </span>
                      <span className={`text-[10px] font-bold px-2 py-0.5 rounded-md border ${meta.badgeClass}`}>
                        {statusLabel(rec.status)}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#546A8E] font-mono">
                      <span>{rec.date}</span>
                      <span>{rec.check_in || '--:--'}</span>
                    </div>
                    {rec.note && <div className="text-[11px] text-[#3C5073]">{rec.note}</div>}
                  </div>
                );
              })}
              {historyRecords.length === 0 && (
                <div className="p-8 text-center text-xs text-[#546A8E]">
                  {t('attendance.noHistory')}
                </div>
              )}
            </div>

            {/* Desktop Table */}
            <div className="hidden lg:block overflow-x-auto">
              <table className="w-full text-start text-xs">
                <thead className="bg-[#E6EEF8] text-[#3B4F73] font-semibold border-b border-[#CFDDED]">
                  <tr>
                    <th className="py-3 px-4 text-start">{t('attendance.col.date')}</th>
                    <th className="py-3 px-3 text-start">{t('attendance.col.employee')}</th>
                    <th className="py-3 px-3 text-start">{t('attendance.col.status')}</th>
                    <th className="py-3 px-3 text-start">{t('attendance.col.checkIn')}</th>
                    <th className="py-3 px-3 text-start">{t('attendance.col.note')}</th>
                    <th className="py-3 px-4 text-end">{t('attendance.col.markedBy')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#DCE6F3]">
                  {historyRecords.map((rec) => {
                    const emp = employees.find((e) => e.id === rec.employee_id);
                    const meta = STATUS_META[rec.status];
                    return (
                      <tr key={rec.id} className="hover:bg-[#E7F0FA]/65 transition-colors">
                        <td className="py-2.5 px-4 font-mono text-[#1C2E4F]">{rec.date}</td>
                        <td className="py-2.5 px-3">
                          <div className="font-semibold text-[#0D1B38]">
                            {emp ? `${emp.prenom} ${emp.nom}` : rec.employee_id}
                          </div>
                          <div className="text-[11px] text-[#546A8E]">{emp?.departement}</div>
                        </td>
                        <td className="py-2.5 px-3">
                          <span className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[11px] font-semibold ${meta.badgeClass}`}>
                            {statusLabel(rec.status)}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[#3C5073]">{rec.check_in || '—'}</td>
                        <td className="py-2.5 px-3 text-[#3C5073]">{rec.note || '—'}</td>
                        <td className="py-2.5 px-4 text-end text-[11px] text-[#546A8E]">
                          {rec.marked_by || '—'}
                        </td>
                      </tr>
                    );
                  })}
                  {historyRecords.length === 0 && (
                    <tr>
                      <td colSpan={6} className="py-10 text-center text-[#546A8E]">
                        {t('attendance.noHistory')}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
