/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import { useApp } from '../context/AppContext';
import { useI18n } from '../context/I18nContext';
import { DailyReport, TaskStatus, WorkLocation } from '../types';
import { GroupAttendancePanel } from './GroupAttendancePanel';
import {
  CheckCircle2,
  Clock,
  AlertTriangle,
  MessageSquare,
  Calendar,
  FileText,
  Users,
} from 'lucide-react';

export const TeamReportsView: React.FC = () => {
  const { dailyReports, employees, clients, projects, validateDailyReport, queryList } = useApp();
  const { t } = useI18n();

  const [selectedDate, setSelectedDate] = useState('2026-10-31');
  const [viewMode, setViewMode] = useState<'reports' | 'attendance'>('attendance');
  const [managerComments, setManagerComments] = useState<Record<string, string>>({});
  const [serverDayReports, setServerDayReports] = useState<DailyReport[] | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [validatingId, setValidatingId] = useState<string | null>(null);

  useEffect(() => {
    if (viewMode !== 'reports') return;
    let cancelled = false;
    void (async () => {
      const res = await queryList<DailyReport>('/api/daily-reports', { date: selectedDate });
      if (cancelled) return;
      if (res.ok) {
        setServerDayReports(res.data);
        setErrorMsg(null);
      } else if (res.error) {
        setErrorMsg(res.error);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedDate, viewMode, dailyReports.length]);

  const activeEmployees = employees.filter((e) => e.statut === 'actif');

  const dayReports = serverDayReports ?? dailyReports.filter((r) => r.date === selectedDate);
  const submittedEmpIds = new Set(dayReports.map((r) => r.employee_id));

  const submittedReports = dayReports;
  const missingEmployees = activeEmployees.filter((e) => !submittedEmpIds.has(e.id));

  const translateWorkLocation = (loc: WorkLocation) => {
    if (loc === 'télétravail') return t('daily.loc.remote');
    if (loc === 'chez client') return t('daily.loc.client');
    return t('daily.loc.office');
  };

  const translateReportStatus = (st: DailyReport['statut']) => {
    if (st === 'validé') return t('team.status.validé');
    if (st === 'soumis') return t('team.status.soumis');
    return t('team.status.brouillon');
  };

  const translateTaskStatus = (st: TaskStatus) => {
    if (st === 'terminée') return t('daily.taskStatus.terminée');
    if (st === 'en cours') return t('daily.taskStatus.en cours');
    return t('daily.taskStatus.bloquée');
  };

  const handleValidate = async (repId: string) => {
    if (validatingId) return;
    setValidatingId(repId);
    setErrorMsg(null);
    try {
      const res = await validateDailyReport(repId, managerComments[repId]);
      if (!res.success) {
        setErrorMsg(res.error || 'Échec de validation du rapport journalier.');
        return;
      }
      const refreshed = await queryList<DailyReport>('/api/daily-reports', { date: selectedDate });
      if (refreshed.ok) {
        setServerDayReports(refreshed.data);
      }
    } finally {
      setValidatingId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl sm:text-[22px] font-bold text-[#0D1B38] tracking-[-0.02em]">{t('team.title')}</h2>
          <div className="text-xs text-[#546A8E] mt-0.5">
            {t('team.subtitle')}
          </div>
        </div>

        <div className="flex items-center gap-2 ios-card !rounded-[14px] px-3 py-1.5 self-start sm:self-auto">
          <Calendar className="w-3.5 h-3.5 text-[#0284C7]" />
          <input
            type="date"
            value={selectedDate}
            onChange={(e) => setSelectedDate(e.target.value)}
            className="bg-transparent text-xs font-mono font-semibold text-[#0D1B38] focus:outline-hidden"
          />
        </div>
      </div>

      {/* Main Segmented Switcher: Group Attendance vs Daily Reports */}
      <div className="ios-segmented inline-flex items-center gap-1 text-xs font-semibold w-full sm:w-auto">
        <button
          type="button"
          onClick={() => setViewMode('attendance')}
          className={`flex-1 sm:flex-none px-4 py-2 rounded-[10px] flex items-center justify-center gap-1.5 transition-all active:scale-[0.97] whitespace-nowrap ${
            viewMode === 'attendance' ? 'ios-segmented-active' : 'text-[#4B6187] hover:text-[#0D1B38]'
          }`}
        >
          <Users className="w-3.5 h-3.5" />
          <span>{t('attendance.tabTitle')}</span>
        </button>
        <button
          type="button"
          onClick={() => setViewMode('reports')}
          className={`flex-1 sm:flex-none px-4 py-2 rounded-[10px] flex items-center justify-center gap-1.5 transition-all active:scale-[0.97] whitespace-nowrap ${
            viewMode === 'reports' ? 'ios-segmented-active' : 'text-[#4B6187] hover:text-[#0D1B38]'
          }`}
        >
          <FileText className="w-3.5 h-3.5" />
          <span>{t('team.title')}</span>
        </button>
      </div>

      {viewMode === 'attendance' ? (
        <GroupAttendancePanel selectedDate={selectedDate} />
      ) : (
        <div className="space-y-6">
          {errorMsg && (
            <div role="alert" className="p-3.5 bg-[#FCE8EC] border border-[#F3BCC8] rounded-[16px] text-xs text-[#9F1239] font-medium flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}
      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="ios-card p-4 sm:p-5 flex items-center justify-between">
          <div>
            <div className="text-xs text-[#546A8E] font-medium">{t('team.kpi.submitted')}</div>
            <div className="text-2xl font-bold font-mono tabular-nums text-[#0E6245] mt-1">{submittedReports.length}</div>
          </div>
          <div className="w-10 h-10 rounded-2xl bg-[#DCF4E8] text-[#0E6245] flex items-center justify-center">
            <CheckCircle2 className="w-5 h-5" />
          </div>
        </div>

        <div className="ios-card p-4 sm:p-5 flex items-center justify-between">
          <div>
            <div className="text-xs text-[#546A8E] font-medium">{t('team.kpi.missing')}</div>
            <div className="text-2xl font-bold font-mono tabular-nums text-[#9F1239] mt-1">{missingEmployees.length}</div>
          </div>
          <div className="w-10 h-10 rounded-2xl bg-[#FCE8EC] text-[#9F1239] flex items-center justify-center">
            <AlertTriangle className="w-5 h-5" />
          </div>
        </div>

        <div className="ios-card p-4 sm:p-5 flex items-center justify-between">
          <div>
            <div className="text-xs text-[#546A8E] font-medium">{t('team.kpi.completion')}</div>
            <div className="text-2xl font-bold font-mono tabular-nums text-[#0284C7] mt-1">
              {activeEmployees.length > 0
                ? Math.round((submittedReports.length / activeEmployees.length) * 100)
                : 0}
              %
            </div>
          </div>
          <div className="w-10 h-10 rounded-2xl bg-[#DFF0FC] text-[#0284C7] flex items-center justify-center">
            <Clock className="w-5 h-5" />
          </div>
        </div>
      </div>

      {/* Missing employees alert banner (RJ-6) */}
      {missingEmployees.length > 0 && (
        <div className="p-4 bg-[#FCE8EC] border border-[#F3BCC8] rounded-[18px] text-xs space-y-1 shadow-xs">
          <div className="font-semibold text-[#9F1239] flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4 text-[#9F1239] shrink-0" />
            <span>{t('team.missingAlert', { date: selectedDate })}</span>
          </div>
          <div className="text-[#9F1239]/90 ps-5">
            {missingEmployees.map((e) => `${e.prenom} ${e.nom} (${e.poste})`).join(' · ')}
          </div>
        </div>
      )}

      {/* Submitted Reports List */}
      <div className="space-y-4">
        <h3 className="text-sm font-bold text-[#0D1B38]">{t('team.submittedHeading', { count: submittedReports.length })}</h3>

        {submittedReports.map((rep) => {
          const emp = employees.find((e) => e.id === rep.employee_id);

          return (
            <div key={rep.id} className="ios-card p-4 sm:p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-[#DCE6F3]">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-[13px] bg-[#0B1733] text-[#7DD3FC] flex items-center justify-center font-bold text-xs shrink-0 shadow-xs">
                    {emp?.prenom.charAt(0)}
                    {emp?.nom.charAt(0)}
                  </div>
                  <div className="min-w-0">
                    <h4 className="font-bold text-[#0D1B38] text-sm truncate">
                      {emp?.prenom} {emp?.nom}
                    </h4>
                    <div className="text-xs text-[#546A8E]">
                      {emp?.poste} · {t('team.locationLabel')} <span className="font-medium text-[#1C2E4F]">{translateWorkLocation(rep.lieu)}</span>
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 sm:gap-3 text-xs">
                  <div className="font-mono tabular-nums bg-[#E6EEF8] px-2.5 py-1 rounded-lg border border-[#C9D9EC] text-[#0D1B38] font-semibold">
                    {t('team.totalHoursBadge', { hours: rep.heures_total })}
                  </div>
                  <span
                    className={`font-semibold px-2.5 py-1 rounded-lg border ${
                      rep.statut === 'validé' ? 'bg-[#DCF4E8] text-[#0E6245] border-[#A7DFC3]' : 'bg-[#FEF3D6] text-[#8F5600] border-[#F2D388]'
                    }`}
                  >
                    {translateReportStatus(rep.statut)}
                  </span>
                </div>
              </div>

              {/* Tasks details */}
              <div className="space-y-2">
                <span className="text-[11px] font-semibold text-[#546A8E] uppercase tracking-wider">
                  {t('team.activities')}
                </span>
                <div className="ios-well divide-y divide-[#D3E0F1] p-3.5">
                  {(rep.tasks || []).map((taskItem, idx) => {
                    const client = clients.find((c) => c.id === taskItem.client_id);
                    const project = projects.find((p) => p.id === taskItem.project_id);

                    return (
                      <div key={idx} className="py-2 first:pt-0 last:pb-0 flex flex-col sm:flex-row sm:items-start justify-between gap-1.5 sm:gap-3 text-xs">
                        <div className="min-w-0">
                          <div className="font-medium text-[#0D1B38]">{taskItem.description}</div>
                          <div className="text-[11px] text-[#546A8E] mt-0.5">
                            {t('common.client')}: <strong className="text-[#1C2E4F]">{client?.raison_sociale || t('team.internal')}</strong>
                            {project && ` · ${t('common.project')}: ${project.nom_systeme}`}
                          </div>
                        </div>
                        <div className="flex items-center gap-2 sm:block text-start sm:text-end shrink-0">
                          <span className="font-mono font-bold text-[#0D1B38]">{taskItem.heures}{t('common.hours')}</span>
                          <span className="sm:block text-[10px] text-[#546A8E]">{translateTaskStatus(taskItem.statut_tache)}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Blocages & Tomorrow */}
              {(rep.blocages || rep.plan_demain) && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  {rep.blocages && (
                    <div className="p-3.5 bg-[#FEF3D6]/85 rounded-[16px] border border-[#F2D388]">
                      <span className="font-semibold text-[#8F5600] block mb-0.5">{t('team.blockers')}</span>
                      <p className="text-[#784700] text-[11px]">{rep.blocages}</p>
                    </div>
                  )}
                  {rep.plan_demain && (
                    <div className="ios-well p-3.5">
                      <span className="font-semibold text-[#0D1B38] block mb-0.5">{t('team.planTomorrow')}</span>
                      <p className="text-[#3C5073] text-[11px]">{rep.plan_demain}</p>
                    </div>
                  )}
                </div>
              )}

              {/* Manager validation & comment strip (RJ-5) */}
              <div className="pt-3 border-t border-[#DCE6F3] flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                <div className="flex-1 flex items-center gap-2">
                  <MessageSquare className="w-3.5 h-3.5 text-[#647BA0] shrink-0" />
                  <input
                    type="text"
                    placeholder={t('team.commentPlaceholder')}
                    defaultValue={rep.commentaire_manager || ''}
                    onChange={(e) => setManagerComments({ ...managerComments, [rep.id]: e.target.value })}
                    className="ios-input w-full p-2.5 text-xs placeholder:text-[#647BA0]"
                  />
                </div>

                {rep.statut !== 'validé' ? (
                  <button
                    disabled={validatingId === rep.id}
                    onClick={() => void handleValidate(rep.id)}
                    className="ios-btn-primary w-full sm:w-auto px-4 py-2 sm:py-1.5 min-h-[34px] text-xs shrink-0 whitespace-nowrap disabled:opacity-60"
                  >
                    {t('team.validateBtn')}
                  </button>
                ) : (
                  <span className="text-[#0E6245] font-semibold flex items-center gap-1 shrink-0">
                    <CheckCircle2 className="w-4 h-4" />
                    <span>{t('team.validatedBy', { name: rep.valide_par || 'Admin' })}</span>
                  </span>
                )}
              </div>
            </div>
          );
        })}

        {submittedReports.length === 0 && (
          <div className="ios-card p-12 text-center text-[#546A8E] text-xs">
            {t('team.noReports', { date: selectedDate })}
          </div>
        )}
      </div>
        </div>
      )}
    </div>
  );
};
