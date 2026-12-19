/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import { useApp } from '../context/AppContext';
import { useI18n } from '../context/I18nContext';
import { formatDH, round2 } from '../utils/calculations';
import {
  buildFinancialReportData,
  buildMonthlyPayrollReportData,
  getAvailableReportMonths,
} from '../utils/reportData';
import {
  exportEmployeePayslipPDF,
  exportFinancialReportPDF,
  exportMonthlyPayrollPDF,
} from '../utils/pdfExport';
import {
  Download,
  Calendar,
  Building2,
  Users,
  FolderGit2,
  FileText,
  FileSpreadsheet,
  Wallet,
  CheckCircle2,
  AlertCircle,
  Loader2,
  ReceiptText,
} from 'lucide-react';

type ExportFeedback = {
  type: 'success' | 'error';
  message: string;
} | null;

export const ReportsExportsView: React.FC = () => {
  const {
    dailyReports,
    employees,
    clients,
    projects,
    invoices,
    payments,
    expenses,
    expenseCategories,
    payrolls,
    settings,
  } = useApp();
  const { t, language, tMonth } = useI18n();

  const availableMonths = useMemo(
    () =>
      getAvailableReportMonths({
        payrolls,
        invoices,
        payments,
        expenses,
        dailyReports,
      }),
    [payrolls, invoices, payments, expenses, dailyReports]
  );

  const [selectedMonth, setSelectedMonth] = useState('2026-10');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<ExportFeedback>(null);

  const showFeedback = (next: ExportFeedback) => {
    setFeedback(next);
    if (next) {
      window.setTimeout(() => {
        setFeedback((cur) => (cur?.message === next.message ? null : cur));
      }, 5000);
    }
  };

  const formatMonthLabel = (monthStr: string) => {
    const [year, monthCode] = monthStr.split('-');
    if (!year || !monthCode) return monthStr;
    return `${tMonth(monthCode)} ${year}`;
  };

  // Financial & payroll datasets for the selected month
  const financialData = useMemo(
    () =>
      buildFinancialReportData({
        month: selectedMonth,
        invoices,
        payments,
        expenses,
        expenseCategories,
        clients,
      }),
    [selectedMonth, invoices, payments, expenses, expenseCategories, clients]
  );

  const payrollData = useMemo(
    () =>
      buildMonthlyPayrollReportData({
        month: selectedMonth,
        payrolls,
        employees,
      }),
    [selectedMonth, payrolls, employees]
  );

  // Filter tasks in this month
  const monthReports = dailyReports.filter((r) => r.date.startsWith(selectedMonth));

  // 1. By Employee
  const employeeHoursMap = new Map<string, { totalHours: number; countReports: number }>();
  monthReports.forEach((rep) => {
    const cur = employeeHoursMap.get(rep.employee_id) || { totalHours: 0, countReports: 0 };
    employeeHoursMap.set(rep.employee_id, {
      totalHours: round2(cur.totalHours + rep.heures_total),
      countReports: cur.countReports + 1,
    });
  });

  // 2. By Client
  const clientHoursMap = new Map<string, number>();
  monthReports.forEach((rep) => {
    (rep.tasks || []).forEach((taskItem) => {
      if (taskItem.client_id) {
        const cur = clientHoursMap.get(taskItem.client_id) || 0;
        clientHoursMap.set(taskItem.client_id, round2(cur + taskItem.heures));
      }
    });
  });

  // 3. By Project
  const projectHoursMap = new Map<string, number>();
  monthReports.forEach((rep) => {
    (rep.tasks || []).forEach((taskItem) => {
      if (taskItem.project_id) {
        const cur = projectHoursMap.get(taskItem.project_id) || 0;
        projectHoursMap.set(taskItem.project_id, round2(cur + taskItem.heures));
      }
    });
  });

  const handleExportFinancialPDF = async () => {
    setBusyKey('financial');
    try {
      const fileName = await exportFinancialReportPDF({
        data: financialData,
        settings,
        language,
      });
      showFeedback({
        type: 'success',
        message: t('exports.pdfFinancialSuccess', { file: fileName }),
      });
    } catch {
      showFeedback({ type: 'error', message: t('exports.pdfError') });
    } finally {
      setBusyKey(null);
    }
  };

  const handleExportPayrollPDF = async () => {
    setBusyKey('payroll');
    try {
      const fileName = await exportMonthlyPayrollPDF({
        data: payrollData,
        settings,
        language,
      });
      showFeedback({
        type: 'success',
        message: t('exports.pdfPayrollSuccess', { file: fileName }),
      });
    } catch {
      showFeedback({ type: 'error', message: t('exports.pdfError') });
    } finally {
      setBusyKey(null);
    }
  };

  const handleExportSingleSlipPDF = async (rowIndex: number) => {
    const row = payrollData.rows[rowIndex];
    if (!row) return;
    setBusyKey(`slip-${row.payroll.id}`);
    try {
      const fileName = await exportEmployeePayslipPDF({
        row,
        settings,
        language,
      });
      showFeedback({
        type: 'success',
        message: t('exports.pdfPayslipSuccess', { file: fileName }),
      });
    } catch {
      showFeedback({ type: 'error', message: t('exports.pdfError') });
    } finally {
      setBusyKey(null);
    }
  };

  const exportMonthCSV = () => {
    const headers = ['Date', 'Employé', 'Lieu', 'Client', 'Projet', 'Description', 'Heures', 'Statut Tâche'];
    const rows: string[][] = [];

    monthReports.forEach((rep) => {
      const emp = employees.find((e) => e.id === rep.employee_id);
      (rep.tasks || []).forEach((taskItem) => {
        const cl = clients.find((c) => c.id === taskItem.client_id);
        const pr = projects.find((p) => p.id === taskItem.project_id);
        rows.push([
          rep.date,
          emp ? `${emp.prenom} ${emp.nom}` : rep.employee_id,
          rep.lieu,
          cl ? cl.raison_sociale : 'Interne',
          pr ? pr.nom_systeme : 'Divers',
          `"${taskItem.description.replace(/"/g, '""')}"`,
          String(taskItem.heures),
          taskItem.statut_tache,
        ]);
      });
    });

    const csvContent = 'data:text/csv;charset=utf-8,' + [headers.join(';'), ...rows.map((r) => r.join(';'))].join('\n');
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `recapitulatif_activite_${selectedMonth}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div className="space-y-6">
      {/* Top Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl sm:text-[22px] font-bold text-[#0D1B38] tracking-[-0.02em]">{t('exports.title')}</h2>
          <div className="text-xs text-[#546A8E] mt-0.5">
            {t('exports.subtitle')}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 sm:gap-3 w-full sm:w-auto">
          <div className="ios-card !rounded-[14px] flex items-center gap-1.5 px-3 py-2 flex-1 sm:flex-none min-w-[160px]">
            <Calendar className="w-3.5 h-3.5 text-[#0284C7] shrink-0" />
            <select
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
              aria-label={t('exports.pdfSectionSubtitle', { month: selectedMonth })}
              className="w-full text-xs font-semibold text-[#0D1B38] bg-transparent focus:outline-hidden"
            >
              {availableMonths.map((m) => (
                <option key={m} value={m}>
                  {formatMonthLabel(m)}
                </option>
              ))}
            </select>
          </div>

          <button
            type="button"
            onClick={exportMonthCSV}
            className="ios-btn-secondary w-full sm:w-auto flex items-center justify-center gap-1.5 px-4 py-2 min-h-[38px] text-xs whitespace-nowrap shrink-0"
          >
            <FileSpreadsheet className="w-4 h-4 text-[#0284C7]" />
            <span>{t('exports.exportMonthBtn', { month: selectedMonth })}</span>
          </button>
        </div>
      </div>

      {/* Inline Feedback Banner */}
      {feedback && (
        <div
          role="status"
          className={`flex items-center gap-2.5 rounded-[16px] px-4 py-3 text-xs font-semibold border transition-all ${
            feedback.type === 'success'
              ? 'bg-emerald-50/90 border-emerald-200 text-emerald-900'
              : 'bg-rose-50/90 border-rose-200 text-rose-900'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 text-rose-700 shrink-0" />
          )}
          <span className="truncate">{feedback.message}</span>
        </div>
      )}

      {/* One-Click PDF Export Hub */}
      <section className="space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-1">
          <div>
            <h3 className="text-sm font-bold text-[#0D1B38] flex items-center gap-2">
              <FileText className="w-4 h-4 text-[#0284C7]" />
              <span>{t('exports.pdfSectionTitle')}</span>
            </h3>
            <p className="text-[11px] text-[#546A8E] mt-0.5">
              {t('exports.pdfSectionSubtitle', { month: formatMonthLabel(selectedMonth) })}
            </p>
          </div>
          {language === 'ar' && (
            <p className="text-[11px] text-[#546A8E]">{t('exports.pdfArabicNotice')}</p>
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-5">
          {/* Card 1: Financial Report PDF */}
          <div className="ios-card p-4 sm:p-5 flex flex-col justify-between gap-4">
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-[13px] bg-[#0B1733] text-[#7DD3FC] flex items-center justify-center shrink-0">
                    <ReceiptText className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <h4 className="text-sm font-bold text-[#0D1B38]">{t('exports.pdfFinancialTitle')}</h4>
                    <p className="text-xs text-[#546A8E] mt-0.5 leading-relaxed">
                      {t('exports.pdfFinancialDesc')}
                    </p>
                    <p className="text-[11px] text-[#35527A] font-medium mt-1.5">
                      {t('exports.pdfRecordsSummary', {
                        inv: financialData.invoices.length,
                        pay: financialData.payments.length,
                        exp: financialData.expenses.length,
                      })}
                    </p>
                  </div>
                </div>
              </div>

              {/* Financial KPI Preview Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="ios-well p-2.5 rounded-[12px]">
                  <div className="text-[10px] font-semibold text-[#546A8E] uppercase tracking-wider truncate">
                    {t('exports.pdfMetricInvoiced')}
                  </div>
                  <div className="text-xs font-bold font-mono tabular-nums text-[#0D1B38] mt-1">
                    {formatDH(financialData.invoicedTTC)}
                  </div>
                </div>
                <div className="ios-well p-2.5 rounded-[12px]">
                  <div className="text-[10px] font-semibold text-[#546A8E] uppercase tracking-wider truncate">
                    {t('exports.pdfMetricCollected')}
                  </div>
                  <div className="text-xs font-bold font-mono tabular-nums text-[#0E6245] mt-1">
                    {formatDH(financialData.collectedPayments)}
                  </div>
                </div>
                <div className="ios-well p-2.5 rounded-[12px]">
                  <div className="text-[10px] font-semibold text-[#546A8E] uppercase tracking-wider truncate">
                    {t('exports.pdfMetricExpenses')}
                  </div>
                  <div className="text-xs font-bold font-mono tabular-nums text-rose-700 mt-1">
                    {formatDH(financialData.expensesTTC)}
                  </div>
                </div>
                <div className="ios-well p-2.5 rounded-[12px]">
                  <div className="text-[10px] font-semibold text-[#546A8E] uppercase tracking-wider truncate">
                    {t('exports.pdfMetricCashflow')}
                  </div>
                  <div
                    className={`text-xs font-bold font-mono tabular-nums mt-1 ${
                      financialData.netCashflow >= 0 ? 'text-[#0284C7]' : 'text-rose-700'
                    }`}
                  >
                    {formatDH(financialData.netCashflow)}
                  </div>
                </div>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pt-3 border-t border-[#DCE6F3]">
              <div className="text-[11px] text-[#546A8E]">
                {t('exports.pdfMetricDue')}:{' '}
                <span className="font-mono font-semibold text-[#0D1B38]">
                  {formatDH(financialData.globalOutstandingReceivables)}
                </span>
              </div>
              <button
                type="button"
                onClick={handleExportFinancialPDF}
                disabled={busyKey !== null}
                data-testid="export-financial-pdf-btn"
                className="ios-btn-primary w-full sm:w-auto flex items-center justify-center gap-2 px-4 py-2.5 min-h-[40px] text-xs whitespace-nowrap disabled:opacity-60"
              >
                {busyKey === 'financial' ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Download className="w-4 h-4" />
                )}
                <span>
                  {busyKey === 'financial' ? t('exports.pdfGenerating') : t('exports.pdfFinancialBtn')}
                </span>
              </button>
            </div>
          </div>

          {/* Card 2: Monthly Payroll Statements PDF */}
          <div className="ios-card p-4 sm:p-5 flex flex-col justify-between gap-4">
            <div className="space-y-4">
              <div className="flex items-start gap-3 min-w-0">
                <div className="w-10 h-10 rounded-[13px] bg-[#0284C7] text-[#F1F5FB] flex items-center justify-center shrink-0">
                  <Wallet className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <h4 className="text-sm font-bold text-[#0D1B38]">{t('exports.pdfPayrollTitle')}</h4>
                  <p className="text-xs text-[#546A8E] mt-0.5 leading-relaxed">
                    {t('exports.pdfPayrollDesc')}
                  </p>
                </div>
              </div>

              {/* Payroll KPI Preview Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="ios-well p-2.5 rounded-[12px]">
                  <div className="text-[10px] font-semibold text-[#546A8E] uppercase tracking-wider truncate">
                    {t('exports.pdfMetricEmployees')}
                  </div>
                  <div className="text-xs font-bold font-mono tabular-nums text-[#0D1B38] mt-1">
                    {payrollData.headcount}
                  </div>
                </div>
                <div className="ios-well p-2.5 rounded-[12px]">
                  <div className="text-[10px] font-semibold text-[#546A8E] uppercase tracking-wider truncate">
                    {t('exports.pdfMetricGross')}
                  </div>
                  <div className="text-xs font-bold font-mono tabular-nums text-[#0D1B38] mt-1">
                    {formatDH(payrollData.totalGross)}
                  </div>
                </div>
                <div className="ios-well p-2.5 rounded-[12px]">
                  <div className="text-[10px] font-semibold text-[#546A8E] uppercase tracking-wider truncate">
                    {t('exports.pdfMetricDeductions')}
                  </div>
                  <div className="text-xs font-bold font-mono tabular-nums text-rose-700 mt-1">
                    {formatDH(payrollData.totalDeductions)}
                  </div>
                </div>
                <div className="ios-well p-2.5 rounded-[12px]">
                  <div className="text-[10px] font-semibold text-[#546A8E] uppercase tracking-wider truncate">
                    {t('exports.pdfMetricNet')}
                  </div>
                  <div className="text-xs font-bold font-mono tabular-nums text-[#0E6245] mt-1">
                    {formatDH(payrollData.totalNet)}
                  </div>
                </div>
              </div>

              {/* Individual Pay Slips Quick One-Click List */}
              {payrollData.rows.length > 0 ? (
                <div className="ios-well rounded-[12px] p-2.5 space-y-1.5">
                  <div className="text-[11px] font-semibold text-[#35527A] px-1">
                    {t('exports.pdfPayslipsListTitle', { count: payrollData.rows.length })}
                  </div>
                  <div className="divide-y divide-[#DCE6F3] max-h-36 overflow-y-auto">
                    {payrollData.rows.map((row, idx) => {
                      const slipBusy = busyKey === `slip-${row.payroll.id}`;
                      return (
                        <div
                          key={row.payroll.id}
                          className="py-1.5 px-1 flex items-center justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="font-semibold text-[#0D1B38] truncate">{row.fullName}</div>
                            <div className="text-[10px] text-[#546A8E] font-mono">
                              {row.matricule} · {formatDH(row.payroll.net_a_payer)}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleExportSingleSlipPDF(idx)}
                            disabled={busyKey !== null}
                            className="ios-btn-tinted flex items-center gap-1 px-2.5 py-1.5 text-[11px] shrink-0 disabled:opacity-60"
                          >
                            {slipBusy ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <FileText className="w-3 h-3" />
                            )}
                            <span>{t('exports.pdfDownloadSlip')}</span>
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div className="ios-well rounded-[12px] px-3 py-2.5 text-[11px] text-[#546A8E]">
                  {t('exports.pdfNoPayroll')}
                </div>
              )}
            </div>

            <div className="flex justify-end pt-3 border-t border-[#DCE6F3]">
              <button
                type="button"
                onClick={handleExportPayrollPDF}
                disabled={busyKey !== null}
                data-testid="export-payroll-pdf-btn"
                className="ios-btn-navy w-full sm:w-auto flex items-center justify-center gap-2 px-4 py-2.5 min-h-[40px] text-xs whitespace-nowrap disabled:opacity-60"
              >
                {busyKey === 'payroll' ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Download className="w-4 h-4" />
                )}
                <span>
                  {busyKey === 'payroll' ? t('exports.pdfGenerating') : t('exports.pdfPayrollBtn')}
                </span>
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* 3 Analytics Tables */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 sm:gap-6">
        {/* Table 1: By Employee */}
        <div className="ios-card p-4 sm:p-5 space-y-3">
          <div className="flex items-center gap-2 pb-2.5 border-b border-[#DCE6F3] font-bold text-[#0D1B38] text-xs">
            <Users className="w-4 h-4 text-[#0284C7] shrink-0" />
            <span>{t('exports.byEmployee')}</span>
          </div>

          <div className="divide-y divide-[#DCE6F3] max-h-80 overflow-y-auto">
            {employees.map((emp) => {
              const data = employeeHoursMap.get(emp.id) || { totalHours: 0, countReports: 0 };
              return (
                <div key={emp.id} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold text-[#0D1B38] truncate">{emp.prenom} {emp.nom}</div>
                    <div className="text-[11px] text-[#546A8E]">{t('exports.reportsCount', { count: data.countReports })}</div>
                  </div>
                  <span className="font-mono tabular-nums font-bold text-[#0284C7] shrink-0">{data.totalHours} {t('common.hours')}</span>
                </div>
              );
            })}
          </div>
        </div>

        {/* Table 2: By Client */}
        <div className="ios-card p-4 sm:p-5 space-y-3">
          <div className="flex items-center gap-2 pb-2.5 border-b border-[#DCE6F3] font-bold text-[#0D1B38] text-xs">
            <Building2 className="w-4 h-4 text-[#0E6245] shrink-0" />
            <span>{t('exports.byClient')}</span>
          </div>

          <div className="divide-y divide-[#DCE6F3] max-h-80 overflow-y-auto">
            {clients.map((cli) => {
              const hours = clientHoursMap.get(cli.id) || 0;
              return (
                <div key={cli.id} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold text-[#0D1B38] truncate">{cli.raison_sociale}</div>
                    <div className="text-[11px] text-[#546A8E] truncate">{cli.ville}</div>
                  </div>
                  <span className="font-mono tabular-nums font-bold text-[#0E6245] shrink-0">{hours} {t('common.hours')}</span>
                </div>
              );
            })}
          </div>
        </div>

        {/* Table 3: By Project */}
        <div className="ios-card p-4 sm:p-5 space-y-3">
          <div className="flex items-center gap-2 pb-2.5 border-b border-[#DCE6F3] font-bold text-[#0D1B38] text-xs">
            <FolderGit2 className="w-4 h-4 text-[#5B35B5] shrink-0" />
            <span>{t('exports.byProject')}</span>
          </div>

          <div className="divide-y divide-[#DCE6F3] max-h-80 overflow-y-auto">
            {projects.map((proj) => {
              const hours = projectHoursMap.get(proj.id) || 0;
              return (
                <div key={proj.id} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold text-[#0D1B38] truncate">{proj.nom_systeme}</div>
                    <div className="text-[11px] text-[#546A8E] capitalize truncate">{proj.type}</div>
                  </div>
                  <span className="font-mono tabular-nums font-bold text-[#5B35B5] shrink-0">{hours} {t('common.hours')}</span>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
