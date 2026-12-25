/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useState } from 'react';
import { useApp } from '../context/AppContext';
import { useI18n } from '../context/I18nContext';
import { Payroll, PayrollStatus } from '../types';
import { calculateMoroccanPayroll, formatDH, round2 } from '../utils/calculations';
import {
  computePayslipLines,
  getAvailableReportMonths,
} from '../utils/reportData';
import { exportEmployeePayslipPDF } from '../utils/pdfExport';
import { toSafeImageSrc } from '../utils/safeUrl';
import {
  Calendar,
  Printer,
  Sparkles,
  Lock,
  ShieldAlert,
  SlidersHorizontal,
  Download,
  CheckCircle2,
  AlertCircle,
  Loader2,
} from 'lucide-react';

type BannerFeedback = {
  type: 'success' | 'error';
  message: string;
} | null;

export const PayrollView: React.FC = () => {
  const {
    currentUser,
    payrolls,
    employees,
    invoices,
    payments,
    expenses,
    dailyReports,
    settings,
    payrollTotals,
    queryList,
    generateMonthlyPayroll,
    updatePayroll,
    validatePayroll,
    markPayrollPaid,
    hasUserPermission,
    roles,
  } = useApp();
  const { t, tRole, tMonth, language } = useI18n();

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
  const [activePayrollModal, setActivePayrollModal] = useState<Payroll | null>(null);
  const [editingPayroll, setEditingPayroll] = useState<Payroll | null>(null);
  const [editForm, setEditForm] = useState({
    primes: '0',
    heures_sup: '0',
    indemnites_deplacement: '0',
    avances: '0',
    autres_retenues: '0',
  });
  const [feedback, setFeedback] = useState<BannerFeedback>(null);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [serverTotals, setServerTotals] = useState<{
    count: number;
    salaire_brut: number;
    cnss_salarie: number;
    amo: number;
    ir: number;
    net_a_payer: number;
  } | null>(null);
  const [serverMonthPayrolls, setServerMonthPayrolls] = useState<Payroll[] | null>(null);

  const canManagePayroll = hasUserPermission('manage_payroll');

  const refreshSelectedMonth = async (monthStr: string) => {
    const res = await queryList<Payroll>('/api/payrolls', { mois: monthStr });
    if (res.ok) {
      setServerMonthPayrolls(res.data);
      if (res.totals) {
        setServerTotals(res.totals);
      }
    } else if (res.error) {
      setFeedback({ type: 'error', message: res.error });
    }
  };

  useEffect(() => {
    if (!canManagePayroll) return;
    let cancelled = false;
    void (async () => {
      const res = await queryList<Payroll>('/api/payrolls', { mois: selectedMonth });
      if (cancelled) return;
      if (res.ok) {
        setServerMonthPayrolls(res.data);
        setServerTotals(res.totals || null);
      } else if (res.error) {
        setFeedback({ type: 'error', message: res.error });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedMonth, canManagePayroll, payrolls.length]);

  const role = currentUser.role;
  const activeRoleObj = roles.find((r) => r.key === role);
  const localizedRoleName = tRole(role, activeRoleObj?.name || role);

  const showFeedback = (next: BannerFeedback) => {
    setFeedback(next);
    if (next) {
      window.setTimeout(() => {
        setFeedback((cur) => (cur?.message === next.message ? null : cur));
      }, 5000);
    }
  };

  // Dynamic RBAC access check
  if (!hasUserPermission('manage_payroll')) {
    return (
      <div className="p-12 text-center ios-card">
        <ShieldAlert className="w-12 h-12 text-[#9F1239] mx-auto mb-3" />
        <h3 className="text-base font-bold text-[#0D1B38] tracking-tight">{t('access.restrictedPayrollTitle')}</h3>
        <p className="text-xs text-[#546A8E] mt-1 max-w-sm mx-auto">
          {t('access.restrictedPayrollDesc', { role: localizedRoleName })}
        </p>
      </div>
    );
  }

  const isComptable = role === 'comptable'; // Comptable sees totals only, not individual wages (Section 2)

  const formatMonthLabel = (monthStr: string) => {
    const [year, monthCode] = monthStr.split('-');
    if (!year || !monthCode) return monthStr;
    return `${tMonth(monthCode)} ${year}`;
  };

  const monthPayrolls = serverMonthPayrolls ?? payrolls.filter((p) => p.mois === selectedMonth);
  const activeTotals = isComptable ? (serverTotals || payrollTotals) : null;

  const totalBrut = activeTotals
    ? activeTotals.salaire_brut
    : monthPayrolls.reduce((sum, p) => sum + p.salaire_brut, 0);
  const totalCnss = activeTotals
    ? activeTotals.cnss_salarie
    : monthPayrolls.reduce((sum, p) => sum + p.cnss_salarie, 0);
  const totalAmo = activeTotals
    ? activeTotals.amo
    : monthPayrolls.reduce((sum, p) => sum + p.amo, 0);
  const totalIr = activeTotals
    ? activeTotals.ir
    : monthPayrolls.reduce((sum, p) => sum + p.ir, 0);
  const totalNet = activeTotals
    ? activeTotals.net_a_payer
    : monthPayrolls.reduce((sum, p) => sum + p.net_a_payer, 0);

  const allValidated = monthPayrolls.length > 0 && monthPayrolls.every((p) => p.statut !== 'brouillon');

  const cnssRateDisplay = settings.cnss_rate_employee ?? 4.48;
  const amoRateDisplay = settings.amo_rate_employee ?? 2.26;
  const cnssCeilingDisplay = (settings.cnss_ceiling ?? 6000).toLocaleString('fr-FR');

  const translatePayrollStatus = (status: PayrollStatus) => {
    if (status === 'payée') return t('payroll.status.payée');
    if (status === 'validée') return t('payroll.status.validée');
    return t('payroll.status.brouillon');
  };

  const translatePayslipLineCode = (code: string) => {
    switch (code) {
      case 'base_salary':
        return t('payroll.line.baseSalary');
      case 'primes':
        return t('payroll.line.primes');
      case 'overtime':
        return t('payroll.line.overtime');
      case 'travel_allowances':
        return t('payroll.line.travel');
      case 'cnss':
        return t('payroll.line.cnss', { ceiling: cnssCeilingDisplay });
      case 'amo':
        return t('payroll.line.amo');
      case 'ir':
        return t('payroll.line.ir');
      case 'advances':
        return t('payroll.line.advances');
      case 'other_deductions':
        return t('payroll.line.otherDeductions');
      default:
        return code;
    }
  };

  const handleGenerate = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      const summary = await generateMonthlyPayroll(selectedMonth);
      if (!summary.success) {
        showFeedback({ type: 'error', message: summary.error || 'Échec de génération de la paie.' });
        return;
      }
      await refreshSelectedMonth(selectedMonth);
      showFeedback({
        type: 'success',
        message: t('payroll.generateSummary', {
          month: selectedMonth,
          created: summary.created,
          updated: summary.updated,
          preserved: summary.preserved,
        }),
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleValidateOne = async (payrollId: string) => {
    if (submitting) return;
    setSubmitting(true);
    try {
      const res = await validatePayroll(payrollId);
      if (!res.success) {
        showFeedback({ type: 'error', message: res.error || 'Échec de validation du bulletin.' });
        return;
      }
      await refreshSelectedMonth(selectedMonth);
    } finally {
      setSubmitting(false);
    }
  };

  const handleMarkPaidOne = async (payrollId: string) => {
    if (submitting) return;
    setSubmitting(true);
    try {
      const res = await markPayrollPaid(payrollId);
      if (!res.success) {
        showFeedback({ type: 'error', message: res.error || 'Échec du marquage en payé.' });
        return;
      }
      await refreshSelectedMonth(selectedMonth);
    } finally {
      setSubmitting(false);
    }
  };

  const handleValidateAll = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      const drafts = monthPayrolls.filter((p) => p.statut === 'brouillon');
      for (const p of drafts) {
        const res = await validatePayroll(p.id);
        if (!res.success) {
          showFeedback({ type: 'error', message: res.error || 'Échec de validation du bulletin.' });
          await refreshSelectedMonth(selectedMonth);
          return;
        }
      }
      await refreshSelectedMonth(selectedMonth);
    } finally {
      setSubmitting(false);
    }
  };

  const openVariablesEditor = (payroll: Payroll) => {
    if (payroll.statut !== 'brouillon') {
      showFeedback({ type: 'error', message: t('payroll.editLockedError') });
      return;
    }
    setEditingPayroll(payroll);
    setEditForm({
      primes: String(payroll.primes || 0),
      heures_sup: String(payroll.heures_sup || 0),
      indemnites_deplacement: String(payroll.indemnites_deplacement || 0),
      avances: String(payroll.avances || 0),
      autres_retenues: String(payroll.autres_retenues || 0),
    });
  };

  const parseAmount = (val: string) => {
    const num = Number(val);
    return Number.isFinite(num) && num > 0 ? round2(num) : 0;
  };

  const editingEmployee = editingPayroll
    ? employees.find((e) => e.id === editingPayroll.employee_id)
    : undefined;

  const editingBaseSalary = editingPayroll
    ? editingEmployee?.salaire_brut_base !== undefined
      ? Math.max(0, editingEmployee.salaire_brut_base)
      : Math.max(
          0,
          round2(
            editingPayroll.salaire_brut -
              (editingPayroll.primes || 0) -
              (editingPayroll.heures_sup || 0) -
              (editingPayroll.indemnites_deplacement || 0)
          )
        )
    : 0;

  const livePreview = editingPayroll
    ? calculateMoroccanPayroll({
        baseSalary: editingBaseSalary,
        primes: parseAmount(editForm.primes),
        heuresSup: parseAmount(editForm.heures_sup),
        indemnitesDeplacement: parseAmount(editForm.indemnites_deplacement),
        avances: parseAmount(editForm.avances),
        autresRetenues: parseAmount(editForm.autres_retenues),
        settings,
      })
    : null;

  const previewDeductionsTotal = livePreview
    ? round2(
        livePreview.cnssSalarie +
          livePreview.amo +
          livePreview.ir +
          livePreview.avances +
          livePreview.autresRetenues
      )
    : 0;

  const previewOverDeducted = livePreview ? previewDeductionsTotal > livePreview.salaireBrut : false;

  const handleSaveVariables = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPayroll || submitting) return;

    setSubmitting(true);
    try {
      const result = await updatePayroll(editingPayroll.id, {
        primes: parseAmount(editForm.primes),
        heures_sup: parseAmount(editForm.heures_sup),
        indemnites_deplacement: parseAmount(editForm.indemnites_deplacement),
        avances: parseAmount(editForm.avances),
        autres_retenues: parseAmount(editForm.autres_retenues),
      });

      if (!result.success || !result.payroll) {
        showFeedback({ type: 'error', message: result.error || t('payroll.editLockedError') });
        return;
      }

      await refreshSelectedMonth(selectedMonth);

      const empName = editingEmployee
        ? `${editingEmployee.prenom} ${editingEmployee.nom}`
        : editingPayroll.employee_id;

      showFeedback({
        type: 'success',
        message: t('payroll.saveSuccess', {
          name: empName,
          net: formatDH(result.payroll.net_a_payer),
        }),
      });
      setEditingPayroll(null);
    } finally {
      setSubmitting(false);
    }
  };

  const handleDownloadSlipPDF = async (payroll: Payroll) => {
    setDownloadingPdf(true);
    try {
      const emp = employees.find((e) => e.id === payroll.employee_id);
      const primes = round2(payroll.primes || 0);
      const heuresSup = round2(payroll.heures_sup || 0);
      const indemnites = round2(payroll.indemnites_deplacement || 0);
      const baseSalary = round2(Math.max(0, payroll.salaire_brut - primes - heuresSup - indemnites));
      const totalDeductions = round2(
        payroll.cnss_salarie +
          payroll.amo +
          payroll.ir +
          (payroll.avances || 0) +
          (payroll.autres_retenues || 0)
      );

      await exportEmployeePayslipPDF({
        row: {
          payroll,
          employee: emp,
          matricule: emp?.matricule || payroll.employee_id,
          fullName: emp ? `${emp.prenom} ${emp.nom}` : payroll.employee_id,
          poste: emp?.poste || '-',
          departement: emp?.departement || '-',
          cin: emp?.cin || '-',
          numeroCNSS: emp?.numero_cnss || '-',
          modePaiement: emp?.mode_paiement || '-',
          baseSalary,
          allowancesAndBonuses: round2(primes + heuresSup + indemnites),
          totalDeductions,
        },
        settings,
        language,
      });
    } finally {
      setDownloadingPdf(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl sm:text-[22px] font-bold text-[#0D1B38] tracking-[-0.02em]">{t('payroll.title')}</h2>
          <div className="text-xs text-[#546A8E] mt-0.5">
            {t('payroll.subtitleDynamic', {
              ceiling: cnssCeilingDisplay,
              cnss: cnssRateDisplay,
              amo: amoRateDisplay,
            })}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          {/* Month selector */}
          <div className="flex items-center gap-1.5 ios-input px-3 py-1.5 min-h-[38px] shadow-2xs">
            <Calendar className="w-3.5 h-3.5 text-[#0284C7]" />
            <select
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
              className="text-xs font-semibold text-[#0D1B38] bg-transparent focus:outline-hidden"
            >
              {availableMonths.map((m) => (
                <option key={m} value={m}>
                  {formatMonthLabel(m)}
                </option>
              ))}
            </select>
          </div>

          {/* 1-Click Generation Button (RH-4) */}
          {!isComptable && (
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleGenerate()}
              className="flex items-center gap-1.5 px-4 py-2 min-h-[38px] text-xs ios-btn-primary whitespace-nowrap shrink-0 disabled:opacity-60"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>{t('payroll.generateBtn', { month: selectedMonth })}</span>
            </button>
          )}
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
          <span>{feedback.message}</span>
        </div>
      )}

      {/* Summary KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5 sm:gap-3">
        <div className="ios-card p-3.5 sm:p-4">
          <div className="text-[11px] text-[#546A8E] font-medium">{t('payroll.kpi.gross')}</div>
          <div className="text-base sm:text-lg font-bold font-mono text-[#0D1B38] mt-1">{formatDH(totalBrut)}</div>
        </div>

        <div className="ios-card p-3.5 sm:p-4">
          <div className="text-[11px] text-[#546A8E] font-medium">
            {t('payroll.kpi.cnssDynamic', { rate: cnssRateDisplay })}
          </div>
          <div className="text-base sm:text-lg font-bold font-mono text-[#273B63] mt-1">{formatDH(totalCnss)}</div>
        </div>

        <div className="ios-card p-3.5 sm:p-4">
          <div className="text-[11px] text-[#546A8E] font-medium">
            {t('payroll.kpi.amoDynamic', { rate: amoRateDisplay })}
          </div>
          <div className="text-base sm:text-lg font-bold font-mono text-[#273B63] mt-1">{formatDH(totalAmo)}</div>
        </div>

        <div className="ios-card p-3.5 sm:p-4">
          <div className="text-[11px] text-[#546A8E] font-medium">{t('payroll.kpi.ir')}</div>
          <div className="text-base sm:text-lg font-bold font-mono text-[#273B63] mt-1">{formatDH(totalIr)}</div>
        </div>

        <div className="col-span-2 sm:col-span-1 p-3.5 sm:p-4 rounded-[22px] border border-[#A7DFC3] bg-[#DCF4E8]/85 shadow-[inset_0_1px_0_rgba(240,253,246,0.85),0_6px_18px_-8px_rgba(14,98,69,0.12)]">
          <div className="text-[11px] text-[#0E6245] font-medium">{t('payroll.kpi.net')}</div>
          <div className="text-base sm:text-lg font-bold font-mono text-[#0E6245] mt-1">{formatDH(totalNet)}</div>
        </div>
      </div>

      {/* Workflow Action Bar (RH-6 & R6) */}
      {!isComptable && monthPayrolls.length > 0 && !allValidated && (
        <div className="p-3.5 bg-[#DFF0FC]/90 backdrop-blur-xl border border-[#A5D3F3] rounded-[20px] flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-[inset_0_1px_0_rgba(240,249,255,0.85)]">
          <div className="text-xs text-[#0C4A6E] font-medium">
            {t('payroll.workflowBanner')}
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={() => void handleValidateAll()}
            className="px-4 py-2 sm:py-1.5 min-h-[36px] text-xs ios-btn-primary shrink-0 whitespace-nowrap w-full sm:w-auto text-center disabled:opacity-60"
          >
            {t('payroll.validateAll')}
          </button>
        </div>
      )}

      {/* Table of Payrolls */}
      <div className="ios-card overflow-hidden">
        {isComptable ? (
          /* Comptable restriction: Total only, not individual wages (Section 2) */
          <div className="p-6 text-center space-y-2">
            <Lock className="w-8 h-8 text-[#627799] mx-auto" />
            <div className="text-sm font-bold text-[#0D1B38]">{t('payroll.comptableHiddenTitle')}</div>
            <div className="text-xs text-[#546A8E] max-w-md mx-auto">
              {t('payroll.comptableHiddenDesc', { total: formatDH(totalNet) })}
            </div>
          </div>
        ) : (
          <>
            {/* Mobile Card List (< md) */}
            <div className="md:hidden divide-y divide-[#DCE6F3]">
              {monthPayrolls.map((payroll) => {
                const emp = employees.find((e) => e.id === payroll.employee_id);
                const allowancesTotal = round2(
                  (payroll.primes || 0) +
                    (payroll.heures_sup || 0) +
                    (payroll.indemnites_deplacement || 0)
                );
                const extraDeductions = round2(
                  (payroll.avances || 0) + (payroll.autres_retenues || 0)
                );
                return (
                  <div key={payroll.id} className="p-4 space-y-3 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-bold text-[#0D1B38] truncate">
                          {emp ? `${emp.prenom} ${emp.nom}` : payroll.employee_id}
                        </div>
                        <div className="text-[11px] text-[#627799] font-mono truncate">
                          {emp?.matricule} · {emp?.poste}
                        </div>
                      </div>
                      <span
                        className={`text-[11px] font-semibold shrink-0 ${
                          payroll.statut === 'payée'
                            ? 'text-emerald-700'
                            : payroll.statut === 'validée'
                            ? 'text-[#0284C7]'
                            : 'text-amber-700'
                        }`}
                      >
                        {translatePayrollStatus(payroll.statut)}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-2 bg-[#E6EEF8] border border-[#CFDDED] p-2.5 rounded-xl text-[11px]">
                      <div>
                        <span className="text-[#546A8E] block">{t('payroll.col.gross')}</span>
                        <span className="font-mono font-semibold text-[#0D1B38]">{formatDH(payroll.salaire_brut)}</span>
                      </div>
                      <div className="text-end">
                        <span className="text-[#546A8E] block">{t('payroll.col.net')}</span>
                        <span className="font-mono font-bold text-emerald-700">{formatDH(payroll.net_a_payer)}</span>
                      </div>
                      <div>
                        <span className="text-[#546A8E] block">{t('payroll.col.allowances')}</span>
                        <span className="font-mono text-[#273B63]">{formatDH(allowancesTotal)}</span>
                      </div>
                      <div className="text-end">
                        <span className="text-[#546A8E] block">CNSS / AMO / IR</span>
                        <span className="font-mono text-[#273B63]">
                          {formatDH(payroll.cnss_salarie + payroll.amo + payroll.ir)}
                        </span>
                      </div>
                      {extraDeductions > 0 && (
                        <div className="col-span-2 text-rose-700 font-mono text-[10px]">
                          {t('payroll.deductionsSub', { amount: formatDH(extraDeductions) })}
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-end gap-1.5">
                      {payroll.statut === 'brouillon' && (
                        <>
                          <button
                            type="button"
                            onClick={() => openVariablesEditor(payroll)}
                            className="flex items-center gap-1 px-3 py-1.5 text-[11px] ios-btn-secondary rounded-[10px] whitespace-nowrap"
                          >
                            <SlidersHorizontal className="w-3 h-3 text-[#0284C7]" />
                            <span>{t('payroll.editBtn')}</span>
                          </button>
                          <button
                            type="button"
                            disabled={submitting}
                            onClick={() => void handleValidateOne(payroll.id)}
                            className="px-3 py-1.5 text-[11px] ios-btn-tinted rounded-[10px] whitespace-nowrap disabled:opacity-60"
                          >
                            {t('payroll.validateSlip')}
                          </button>
                        </>
                      )}
                      {payroll.statut === 'validée' && (
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() => void handleMarkPaidOne(payroll.id)}
                          className="px-3 py-1.5 text-[11px] font-semibold text-[#0E6245] bg-[#DCF4E8] hover:bg-[#CDEEDB] border border-[#A7DFC3] rounded-[10px] active:scale-[0.96] transition-all whitespace-nowrap disabled:opacity-60"
                        >
                          {t('payroll.markPaid')}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setActivePayrollModal(payroll)}
                        className="px-3 py-1.5 text-[11px] ios-btn-secondary rounded-[10px] whitespace-nowrap"
                      >
                        {t('payroll.pdfBtn')}
                      </button>
                    </div>
                  </div>
                );
              })}
              {monthPayrolls.length === 0 && (
                <div className="py-10 text-center text-[#627799] text-xs">
                  {t('payroll.noSlips', { month: selectedMonth })}
                </div>
              )}
            </div>

            {/* Desktop Table (>= md) */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-start text-xs min-w-[980px]">
                <thead className="bg-[#E6EEF8] text-[#475E82] font-semibold border-b border-[#D1DFEE]">
                  <tr>
                    <th className="py-3 px-4 text-start">{t('payroll.col.employee')}</th>
                    <th className="py-3 px-3 text-end">{t('payroll.col.gross')}</th>
                    <th className="py-3 px-3 text-end">{t('payroll.col.allowances')}</th>
                    <th className="py-3 px-3 text-end">
                      {t('payroll.col.cnssDynamic', { rate: cnssRateDisplay })}
                    </th>
                    <th className="py-3 px-3 text-end">
                      {t('payroll.col.amoDynamic', { rate: amoRateDisplay })}
                    </th>
                    <th className="py-3 px-3 text-end">IR</th>
                    <th className="py-3 px-3 text-end font-bold text-[#0D1B38]">{t('payroll.col.net')}</th>
                    <th className="py-3 px-3 text-center">{t('common.status')}</th>
                    <th className="py-3 px-4 text-end">{t('common.actions')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#DCE6F3]">
                  {monthPayrolls.map((payroll) => {
                    const emp = employees.find((e) => e.id === payroll.employee_id);
                    const allowancesTotal = round2(
                      (payroll.primes || 0) +
                        (payroll.heures_sup || 0) +
                        (payroll.indemnites_deplacement || 0)
                    );
                    const extraDeductions = round2(
                      (payroll.avances || 0) + (payroll.autres_retenues || 0)
                    );

                    return (
                      <tr key={payroll.id} className="hover:bg-[#E7EFFA] transition-colors">
                        <td className="py-3 px-4">
                          <div className="font-semibold text-[#0D1B38]">
                            {emp ? `${emp.prenom} ${emp.nom}` : payroll.employee_id}
                          </div>
                          <div className="text-[11px] text-[#627799] font-mono">
                            {emp?.matricule} · {emp?.poste}
                          </div>
                        </td>

                        <td className="py-3 px-3 text-end font-mono font-medium text-[#1C2E4F] whitespace-nowrap">
                          {formatDH(payroll.salaire_brut)}
                        </td>

                        <td className="py-3 px-3 text-end font-mono text-[#475E82] whitespace-nowrap">
                          <div>{formatDH(allowancesTotal)}</div>
                          {extraDeductions > 0 && (
                            <div className="text-[10px] text-rose-700">
                              {t('payroll.deductionsSub', { amount: formatDH(extraDeductions) })}
                            </div>
                          )}
                        </td>

                        <td className="py-3 px-3 text-end font-mono text-[#475E82] whitespace-nowrap">
                          {formatDH(payroll.cnss_salarie)}
                        </td>

                        <td className="py-3 px-3 text-end font-mono text-[#475E82] whitespace-nowrap">
                          {formatDH(payroll.amo)}
                        </td>

                        <td className="py-3 px-3 text-end font-mono text-[#475E82] whitespace-nowrap">
                          {formatDH(payroll.ir)}
                        </td>

                        <td className="py-3 px-3 text-end font-mono font-bold text-emerald-700 whitespace-nowrap">
                          {formatDH(payroll.net_a_payer)}
                        </td>

                        <td className="py-3 px-3 text-center">
                          <span
                            className={`text-[11px] font-semibold ${
                              payroll.statut === 'payée'
                                ? 'text-emerald-700'
                                : payroll.statut === 'validée'
                                ? 'text-[#0284C7]'
                                : 'text-amber-700'
                            }`}
                          >
                            {translatePayrollStatus(payroll.statut)}
                          </span>
                        </td>

                        <td className="py-3 px-4 text-end whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            {payroll.statut === 'brouillon' && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => openVariablesEditor(payroll)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] ios-btn-secondary rounded-[10px] whitespace-nowrap"
                                >
                                  <SlidersHorizontal className="w-3 h-3 text-[#0284C7]" />
                                  <span>{t('payroll.editBtn')}</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={submitting}
                                  onClick={() => void handleValidateOne(payroll.id)}
                                  className="px-2.5 py-1 text-[11px] ios-btn-tinted rounded-[10px] whitespace-nowrap disabled:opacity-60"
                                >
                                  {t('payroll.validateSlip')}
                                </button>
                              </>
                            )}

                            {payroll.statut === 'validée' && (
                              <button
                                type="button"
                                disabled={submitting}
                                onClick={() => void handleMarkPaidOne(payroll.id)}
                                className="px-2.5 py-1 text-[11px] font-semibold text-[#0E6245] bg-[#DCF4E8] hover:bg-[#CDEEDB] border border-[#A7DFC3] rounded-[10px] active:scale-[0.96] transition-all whitespace-nowrap disabled:opacity-60"
                              >
                                {t('payroll.markPaid')}
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() => setActivePayrollModal(payroll)}
                              className="px-2.5 py-1 text-[11px] ios-btn-secondary rounded-[10px] whitespace-nowrap"
                            >
                              {t('payroll.pdfBtn')}
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}

                  {monthPayrolls.length === 0 && (
                    <tr>
                      <td colSpan={9} className="py-10 text-center text-[#627799] text-xs">
                        {t('payroll.noSlips', { month: selectedMonth })}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {/* Variables Editor Modal (Primes, Overtime, Travel, Advances, Other Deductions) */}
      {editingPayroll && livePreview && (
        <div className="fixed inset-0 ios-sheet-backdrop flex items-end sm:items-center justify-center p-0 sm:p-4 z-50">
          <form
            onSubmit={handleSaveVariables}
            className="ios-sheet rounded-t-[28px] sm:rounded-[26px] max-w-lg w-full p-4 sm:p-6 space-y-4 max-h-[92vh] overflow-y-auto"
          >
            <div className="sm:hidden w-10 h-1 rounded-full bg-[#B8CAE2] mx-auto -mt-1" />
            <div className="flex items-start justify-between gap-2 border-b border-[#DAE5F2] pb-3">
              <div>
                <h3 className="text-sm font-bold text-[#0D1B38] tracking-tight">
                  {t('payroll.editModalTitle', {
                    name: editingEmployee
                      ? `${editingEmployee.prenom} ${editingEmployee.nom}`
                      : editingPayroll.employee_id,
                  })}
                </h3>
                <p className="text-[11px] text-[#546A8E] mt-0.5 font-mono">
                  {editingPayroll.mois} ·{' '}
                  {t('payroll.editBaseInfo', { amount: formatDH(editingBaseSalary) })}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingPayroll(null)}
                className="px-3 py-1.5 min-h-[32px] ios-btn-secondary text-xs shrink-0"
              >
                {t('common.close')}
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <label className="space-y-1">
                <span className="font-semibold text-[#273B63] block">{t('payroll.field.primes')}</span>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={editForm.primes}
                  onChange={(e) => setEditForm((f) => ({ ...f, primes: e.target.value }))}
                  className="w-full ios-input px-3 py-2 font-mono text-xs text-[#0D1B38]"
                />
              </label>

              <label className="space-y-1">
                <span className="font-semibold text-[#273B63] block">{t('payroll.field.overtime')}</span>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={editForm.heures_sup}
                  onChange={(e) => setEditForm((f) => ({ ...f, heures_sup: e.target.value }))}
                  className="w-full ios-input px-3 py-2 font-mono text-xs text-[#0D1B38]"
                />
              </label>

              <label className="space-y-1 sm:col-span-2">
                <span className="font-semibold text-[#273B63] block">{t('payroll.field.travel')}</span>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={editForm.indemnites_deplacement}
                  onChange={(e) =>
                    setEditForm((f) => ({ ...f, indemnites_deplacement: e.target.value }))
                  }
                  className="w-full ios-input px-3 py-2 font-mono text-xs text-[#0D1B38]"
                />
              </label>

              <label className="space-y-1">
                <span className="font-semibold text-[#273B63] block">{t('payroll.field.advances')}</span>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={editForm.avances}
                  onChange={(e) => setEditForm((f) => ({ ...f, avances: e.target.value }))}
                  className="w-full ios-input px-3 py-2 font-mono text-xs text-[#0D1B38]"
                />
              </label>

              <label className="space-y-1">
                <span className="font-semibold text-[#273B63] block">
                  {t('payroll.field.otherDeductions')}
                </span>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={editForm.autres_retenues}
                  onChange={(e) => setEditForm((f) => ({ ...f, autres_retenues: e.target.value }))}
                  className="w-full ios-input px-3 py-2 font-mono text-xs text-[#0D1B38]"
                />
              </label>
            </div>

            {/* Live Calculation Preview */}
            <div className="ios-well rounded-[16px] p-3.5 space-y-2.5">
              <div className="text-[11px] font-bold text-[#273B63] uppercase tracking-wider">
                {t('payroll.previewTitle')}
              </div>
              <div className="grid grid-cols-3 gap-2 text-xs">
                <div>
                  <div className="text-[10px] text-[#546A8E]">{t('payroll.previewGross')}</div>
                  <div className="font-mono font-bold text-[#0D1B38]">
                    {formatDH(livePreview.salaireBrut)}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-[#546A8E]">{t('payroll.previewDeductions')}</div>
                  <div className="font-mono font-bold text-rose-700">
                    {formatDH(previewDeductionsTotal)}
                  </div>
                </div>
                <div className="text-end">
                  <div className="text-[10px] text-[#0E6245]">{t('payroll.previewNet')}</div>
                  <div className="font-mono font-bold text-[#0E6245]">
                    {formatDH(livePreview.netAPayer)}
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap gap-x-3 gap-y-1 text-[10px] font-mono text-[#546A8E] pt-1.5 border-t border-[#D1DFEE]">
                <span>CNSS ({cnssRateDisplay}%): {formatDH(livePreview.cnssSalarie)}</span>
                <span>AMO ({amoRateDisplay}%): {formatDH(livePreview.amo)}</span>
                <span>IR: {formatDH(livePreview.ir)}</span>
              </div>
              {previewOverDeducted && (
                <div className="text-[11px] text-rose-700 font-medium pt-1">
                  {t('payroll.previewOverDeducted')}
                </div>
              )}
            </div>

            <div className="flex flex-col-reverse sm:flex-row justify-end gap-2 pt-2 border-t border-[#DAE5F2]">
              <button
                type="button"
                onClick={() => setEditingPayroll(null)}
                className="px-4 py-2 min-h-[38px] ios-btn-secondary text-xs"
              >
                {t('common.close')}
              </button>
              <button
                type="submit"
                className="px-4 py-2 min-h-[38px] ios-btn-primary text-xs"
              >
                {t('payroll.saveVariablesBtn')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Printable & Exportable Bulletin de Paie Modal (RH-7) */}
      {activePayrollModal && (() => {
        const slipLines = computePayslipLines(activePayrollModal, settings);
        const totalEarnings = round2(slipLines.reduce((sum, l) => sum + l.earning, 0));
        const totalDeductions = round2(slipLines.reduce((sum, l) => sum + l.deduction, 0));
        const emp = employees.find((e) => e.id === activePayrollModal.employee_id);

        return (
          <div className="fixed inset-0 ios-sheet-backdrop flex items-end sm:items-center justify-center p-0 sm:p-4 z-50">
            <div className="ios-sheet rounded-t-[28px] sm:rounded-[26px] max-w-2xl w-full p-4 sm:p-6 space-y-4 max-h-[92vh] overflow-y-auto print-page">
              <div className="sm:hidden w-10 h-1 rounded-full bg-[#B8CAE2] mx-auto -mt-1 no-print" />
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#DAE5F2] pb-3 no-print">
                <h3 className="text-sm font-bold text-[#0D1B38] tracking-tight">{t('payroll.modalTitle')}</h3>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleDownloadSlipPDF(activePayrollModal)}
                    disabled={downloadingPdf}
                    className="flex items-center gap-1.5 px-3.5 py-1.5 min-h-[34px] ios-btn-primary text-xs disabled:opacity-60"
                  >
                    {downloadingPdf ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Download className="w-3.5 h-3.5" />
                    )}
                    <span>{t('payroll.downloadPdfBtn')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="flex items-center gap-1.5 px-3.5 py-1.5 min-h-[34px] ios-btn-secondary text-xs"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    <span>{t('payroll.printPdf')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActivePayrollModal(null)}
                    className="px-3.5 py-1.5 min-h-[34px] ios-btn-secondary text-xs"
                  >
                    {t('common.close')}
                  </button>
                </div>
              </div>

              {/* Document Body */}
              <div className="p-3 sm:p-4 border border-[#CFDDED] bg-[#F5F8FD] rounded-xl text-xs space-y-4">
                {/* Header */}
                <div className="flex flex-col sm:flex-row justify-between items-start gap-3 border-b border-[#CFDDED] pb-3">
                  <div className="flex items-start gap-3">
                    <img
                      src={toSafeImageSrc(settings.logo_url) || '/assets/aistudio/devnappLogo_10b7b539.jpg'}
                      alt={settings.company_name}
                      className="w-12 h-12 rounded-xl object-contain bg-[#0B1733] p-1 border border-[#1E3669] shadow-xs shrink-0"
                    />
                    <div>
                      <div className="font-bold text-base text-[#0D1B38]">{settings.company_name}</div>
                      <div className="text-[#0284C7] font-semibold text-[10px] uppercase">{t('app.tagline')}</div>
                      <div className="text-[11px] text-[#546A8E]">{settings.adresse}, {settings.ville}</div>
                      <div className="text-[11px] text-[#546A8E] font-mono">
                        ICE: {settings.ice} · IF: {settings.if_number} · RC: {settings.rc}
                      </div>
                    </div>
                  </div>
                  <div className="text-start sm:text-end">
                    <div className="font-bold text-sm text-[#0D1B38]">{t('payroll.docTitle')}</div>
                    <div className="text-[#475E82] font-mono">{t('payroll.period')} {activePayrollModal.mois}</div>
                  </div>
                </div>

                {/* Employee & Contract Info */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4 bg-[#E6EEF8] border border-[#CFDDED] p-3 rounded-xl text-[11px]">
                  <div>
                    <div><span className="text-[#546A8E]">{t('payroll.empLabel')}</span> <strong className="text-[#0D1B38]">{emp?.prenom} {emp?.nom}</strong></div>
                    <div><span className="text-[#546A8E]">{t('payroll.matriculeLabel')}</span> <span className="font-mono">{emp?.matricule}</span></div>
                    <div><span className="text-[#546A8E]">{t('payroll.cinLabel')}</span> <span className="font-mono">{emp?.cin}</span></div>
                    <div><span className="text-[#546A8E]">{t('payroll.cnssLabel')}</span> <span className="font-mono">{emp?.numero_cnss}</span></div>
                  </div>
                  <div>
                    <div><span className="text-[#546A8E]">{t('payroll.roleLabel')}</span> {emp?.poste}</div>
                    <div><span className="text-[#546A8E]">{t('payroll.deptLabel')}</span> {emp?.departement}</div>
                    <div><span className="text-[#546A8E]">{t('payroll.contractLabel')}</span> {emp?.type_contrat}</div>
                    <div><span className="text-[#546A8E]">{t('payroll.modeLabel')}</span> {emp?.mode_paiement}</div>
                  </div>
                </div>

                {/* Breakdown lines (no double-counting, dynamic CNSS/AMO ceiling & rates, all variable items shown) */}
                <div className="overflow-x-auto">
                  <table className="w-full text-start text-xs border border-[#CFDDED] min-w-[460px]">
                    <thead className="bg-[#E4ECF7] font-semibold text-[#273B63]">
                      <tr>
                        <th className="p-2 text-start">{t('payroll.col.designation')}</th>
                        <th className="p-2 text-end">{t('payroll.col.base')}</th>
                        <th className="p-2 text-end">{t('payroll.col.rate')}</th>
                        <th className="p-2 text-end">{t('payroll.col.earnings')}</th>
                        <th className="p-2 text-end">{t('payroll.col.deductions')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#DCE6F3] font-mono text-[11px]">
                      {slipLines.map((line) => (
                        <tr key={line.code}>
                          <td className="p-2 font-sans">{translatePayslipLineCode(line.code)}</td>
                          <td className="p-2 text-end">
                            {line.base !== null ? formatDH(line.base) : '-'}
                          </td>
                          <td className="p-2 text-end">
                            {line.rateLabel === 'Barème' ? t('payroll.scale') : line.rateLabel}
                          </td>
                          <td className="p-2 text-end">
                            {line.earning > 0 ? formatDH(line.earning) : '-'}
                          </td>
                          <td className="p-2 text-end">
                            {line.deduction > 0 ? formatDH(line.deduction) : '-'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot className="bg-[#E4ECF7] font-mono font-bold text-[#0D1B38] text-[11px]">
                      <tr>
                        <td className="p-2 font-sans" colSpan={3}>{t('payroll.totalsRow')}</td>
                        <td className="p-2 text-end">{formatDH(totalEarnings)}</td>
                        <td className="p-2 text-end">{formatDH(totalDeductions)}</td>
                      </tr>
                    </tfoot>
                  </table>
                </div>

                {/* Total Net Box */}
                <div className="flex justify-between items-center bg-emerald-50/90 p-3 rounded-xl border border-emerald-200">
                  <span className="font-bold text-[#0D1B38]">{t('payroll.netPayableFooter')}</span>
                  <span className="font-mono text-base font-bold text-emerald-800">
                    {formatDH(activePayrollModal.net_a_payer)}
                  </span>
                </div>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};
