/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { AppSettings } from '../types';
import { Language } from '../i18n/translations';
import {
  FinancialReportData,
  MonthlyPayrollReportData,
  PayrollStatementRow,
  computePayslipLines,
  formatPdfAmount,
} from './reportData';

// DEVNAPP palette aligned with the app's logo-based visual system
const COLORS = {
  navy: [11, 23, 51] as [number, number, number],       // #0B1733
  sky: [2, 132, 199] as [number, number, number],       // #0284C7
  slateText: [84, 106, 142] as [number, number, number], // #546A8E
  ink: [13, 27, 56] as [number, number, number],        // #0D1B38
  surface: [241, 245, 251] as [number, number, number], // #F1F5FB
  tint: [227, 236, 247] as [number, number, number],    // #E3ECF7
  border: [207, 221, 237] as [number, number, number],  // #CFDDED
  emerald: [14, 98, 69] as [number, number, number],    // #0E6245
  emeraldBg: [236, 253, 245] as [number, number, number],
  rose: [190, 18, 60] as [number, number, number],
  roseBg: [255, 241, 242] as [number, number, number],
  white: [255, 255, 255] as [number, number, number],
};

type PdfLang = 'en' | 'fr';

interface PdfDictionary {
  periodLabel: string;
  generatedOn: string;
  pageLabel: string;
  ofLabel: string;
  totalLabel: string;
  noRecords: string;
  // Financial
  finTitle: string;
  finSubtitle: string;
  kpiInvoicedTTC: string;
  kpiCollected: string;
  kpiExpensesTTC: string;
  kpiNetCashflow: string;
  kpiMonthDue: string;
  kpiGlobalDue: string;
  kpiPendingPayments: string;
  kpiMargin: string;
  sectionInvoices: string;
  sectionPayments: string;
  sectionExpenses: string;
  colNumber: string;
  colType: string;
  colClient: string;
  colDate: string;
  colStatus: string;
  colHT: string;
  colTVA: string;
  colTTC: string;
  colPaid: string;
  colDue: string;
  colRef: string;
  colInvoice: string;
  colMethod: string;
  colAmount: string;
  colLabel: string;
  colCategory: string;
  colSupplier: string;
  colSource: string;
  finDisclaimer: string;
  // Payroll
  payTitle: string;
  paySubtitle: string;
  kpiStaffCount: string;
  kpiTotalGross: string;
  kpiTotalDeductions: string;
  kpiTotalNet: string;
  kpiBreakdownCNSS: string;
  kpiBreakdownAMO: string;
  kpiBreakdownIR: string;
  kpiStatuses: string;
  sectionPayrollSummary: string;
  sectionPayslips: string;
  colMatricule: string;
  colEmployee: string;
  colRoleDept: string;
  colBaseSalary: string;
  colAllowances: string;
  colGross: string;
  colCNSS: string;
  colAMO: string;
  colIR: string;
  colOther: string;
  colNetPay: string;
  slipTitle: string;
  slipEmployee: string;
  slipMatricule: string;
  slipCIN: string;
  slipCNSS: string;
  slipPosition: string;
  slipDepartment: string;
  slipContract: string;
  slipPaymentMode: string;
  slipPaymentDate: string;
  slipStatus: string;
  colDesignation: string;
  colBase: string;
  colRate: string;
  colEarnings: string;
  colDeductions: string;
  slipNetPayable: string;
  slipSignatureEmployer: string;
  slipSignatureEmployee: string;
  lineBaseSalary: string;
  linePrimes: string;
  lineOvertime: string;
  lineTravel: string;
  lineCNSS: string;
  lineAMO: string;
  lineIR: string;
  lineAdvances: string;
  lineOtherDeductions: string;
  scaleLabel: string;
  statusPaid: string;
  statusValidated: string;
  statusDraft: string;
  payEmptyNote: string;
}

const PDF_DICT: Record<PdfLang, PdfDictionary> = {
  en: {
    periodLabel: 'Period',
    generatedOn: 'Generated on',
    pageLabel: 'Page',
    ofLabel: 'of',
    totalLabel: 'TOTAL',
    noRecords: 'No records found for this period.',
    finTitle: 'FINANCIAL REPORT',
    finSubtitle: 'Monthly statement of billing, collections, expenses and cashflow',
    kpiInvoicedTTC: 'Invoiced (TTC)',
    kpiCollected: 'Collected Payments',
    kpiExpensesTTC: 'Expenses (TTC)',
    kpiNetCashflow: 'Net Cashflow',
    kpiMonthDue: 'Period Receivables',
    kpiGlobalDue: 'Total Portfolio Due',
    kpiPendingPayments: 'Pending Payments',
    kpiMargin: 'Cash Margin',
    sectionInvoices: '1. Invoices & Credit Notes',
    sectionPayments: '2. Payments Recorded',
    sectionExpenses: '3. Operating Expenses & Payroll Charges',
    colNumber: 'Number',
    colType: 'Type',
    colClient: 'Client',
    colDate: 'Date',
    colStatus: 'Status',
    colHT: 'Excl. Tax',
    colTVA: 'VAT',
    colTTC: 'Incl. Tax',
    colPaid: 'Paid',
    colDue: 'Due',
    colRef: 'Reference',
    colInvoice: 'Invoice',
    colMethod: 'Method',
    colAmount: 'Amount',
    colLabel: 'Description',
    colCategory: 'Category',
    colSupplier: 'Supplier',
    colSource: 'Source',
    finDisclaimer: 'Confidential internal financial summary — generated automatically from ERP records.',
    payTitle: 'MONTHLY PAYROLL STATEMENT',
    paySubtitle: 'Consolidated register and individual pay slips (CNSS / AMO / IR)',
    kpiStaffCount: 'Employees',
    kpiTotalGross: 'Total Gross Salary',
    kpiTotalDeductions: 'Total Deductions',
    kpiTotalNet: 'Total Net Payable',
    kpiBreakdownCNSS: 'CNSS Employee',
    kpiBreakdownAMO: 'AMO',
    kpiBreakdownIR: 'Income Tax (IR)',
    kpiStatuses: 'Statuses',
    sectionPayrollSummary: 'Consolidated Payroll Register',
    sectionPayslips: 'Individual Pay Slips',
    colMatricule: 'ID',
    colEmployee: 'Employee',
    colRoleDept: 'Position / Dept',
    colBaseSalary: 'Base',
    colAllowances: 'Bonuses/Allow.',
    colGross: 'Gross',
    colCNSS: 'CNSS',
    colAMO: 'AMO',
    colIR: 'IR',
    colOther: 'Adv./Other',
    colNetPay: 'Net Pay',
    slipTitle: 'PAY SLIP',
    slipEmployee: 'Employee',
    slipMatricule: 'Employee ID',
    slipCIN: 'CIN',
    slipCNSS: 'CNSS No.',
    slipPosition: 'Position',
    slipDepartment: 'Department',
    slipContract: 'Contract',
    slipPaymentMode: 'Payment Method',
    slipPaymentDate: 'Payment Date',
    slipStatus: 'Status',
    colDesignation: 'Designation',
    colBase: 'Base',
    colRate: 'Rate',
    colEarnings: 'Earnings',
    colDeductions: 'Deductions',
    slipNetPayable: 'NET AMOUNT PAYABLE',
    slipSignatureEmployer: 'Employer Stamp & Signature',
    slipSignatureEmployee: 'Employee Signature',
    lineBaseSalary: 'Base Salary',
    linePrimes: 'Bonuses / Primes',
    lineOvertime: 'Overtime Hours',
    lineTravel: 'Travel Allowances',
    lineCNSS: 'CNSS (Employee Share)',
    lineAMO: 'AMO (Mandatory Health)',
    lineIR: 'Income Tax (IR)',
    lineAdvances: 'Salary Advances',
    lineOtherDeductions: 'Other Deductions',
    scaleLabel: 'Scale',
    statusPaid: 'Paid',
    statusValidated: 'Validated',
    statusDraft: 'Draft',
    payEmptyNote: 'No payroll statements have been generated for this month yet.',
  },
  fr: {
    periodLabel: 'Période',
    generatedOn: 'Généré le',
    pageLabel: 'Page',
    ofLabel: '/',
    totalLabel: 'TOTAL',
    noRecords: 'Aucun enregistrement pour cette période.',
    finTitle: 'RAPPORT FINANCIER',
    finSubtitle: 'Synthèse mensuelle de la facturation, encaissements, charges et trésorerie',
    kpiInvoicedTTC: 'Facturé (TTC)',
    kpiCollected: 'Encaissements',
    kpiExpensesTTC: 'Charges (TTC)',
    kpiNetCashflow: 'Trésorerie Nette',
    kpiMonthDue: 'Reste dû (période)',
    kpiGlobalDue: 'Créances globales',
    kpiPendingPayments: 'Paiements en attente',
    kpiMargin: 'Marge trésorerie',
    sectionInvoices: '1. Factures & Avoirs',
    sectionPayments: '2. Règlements Enregistrés',
    sectionExpenses: '3. Charges d’Exploitation & Masse Salariale',
    colNumber: 'Numéro',
    colType: 'Type',
    colClient: 'Client',
    colDate: 'Date',
    colStatus: 'Statut',
    colHT: 'HT',
    colTVA: 'TVA',
    colTTC: 'TTC',
    colPaid: 'Payé',
    colDue: 'Reste dû',
    colRef: 'Référence',
    colInvoice: 'Facture',
    colMethod: 'Mode',
    colAmount: 'Montant',
    colLabel: 'Libellé',
    colCategory: 'Catégorie',
    colSupplier: 'Fournisseur',
    colSource: 'Source',
    finDisclaimer: 'Synthèse financière interne confidentielle — générée automatiquement depuis l’ERP.',
    payTitle: 'ÉTAT DE PAIE MENSUEL',
    paySubtitle: 'Livre de paie consolidé et bulletins individuels (CNSS / AMO / IR)',
    kpiStaffCount: 'Effectif',
    kpiTotalGross: 'Masse Brute',
    kpiTotalDeductions: 'Total Retenues',
    kpiTotalNet: 'Total Net à Payer',
    kpiBreakdownCNSS: 'CNSS Salarié',
    kpiBreakdownAMO: 'AMO',
    kpiBreakdownIR: 'Impôt (IR)',
    kpiStatuses: 'Statuts',
    sectionPayrollSummary: 'Livre de Paie Consolidé',
    sectionPayslips: 'Bulletins de Paie Individuels',
    colMatricule: 'Matricule',
    colEmployee: 'Employé',
    colRoleDept: 'Poste / Dépt.',
    colBaseSalary: 'Base',
    colAllowances: 'Primes/Ind.',
    colGross: 'Brut',
    colCNSS: 'CNSS',
    colAMO: 'AMO',
    colIR: 'IR',
    colOther: 'Av./Ret.',
    colNetPay: 'Net à Payer',
    slipTitle: 'BULLETIN DE PAIE',
    slipEmployee: 'Employé',
    slipMatricule: 'Matricule',
    slipCIN: 'CIN',
    slipCNSS: 'N° CNSS',
    slipPosition: 'Poste',
    slipDepartment: 'Département',
    slipContract: 'Contrat',
    slipPaymentMode: 'Mode de paiement',
    slipPaymentDate: 'Date paiement',
    slipStatus: 'Statut',
    colDesignation: 'Désignation',
    colBase: 'Base',
    colRate: 'Taux',
    colEarnings: 'Gains',
    colDeductions: 'Retenues',
    slipNetPayable: 'NET À PAYER',
    slipSignatureEmployer: 'Cachet & Signature Employeur',
    slipSignatureEmployee: 'Signature Salarié',
    lineBaseSalary: 'Salaire de base',
    linePrimes: 'Primes & Gratifications',
    lineOvertime: 'Heures supplémentaires',
    lineTravel: 'Indemnités de déplacement',
    lineCNSS: 'CNSS (Part salariale)',
    lineAMO: 'AMO (Assurance maladie)',
    lineIR: 'Impôt sur le revenu (IR)',
    lineAdvances: 'Avances sur salaire',
    lineOtherDeductions: 'Autres retenues',
    scaleLabel: 'Barème',
    statusPaid: 'Payée',
    statusValidated: 'Validée',
    statusDraft: 'Brouillon',
    payEmptyNote: 'Aucun bulletin de paie n’a encore été généré pour ce mois.',
  },
};

/**
 * jsPDF built-in fonts only cover Latin characters cleanly.
 * When UI is in Arabic, fall back to French (standard Moroccan business document language)
 * so downloaded PDFs remain crisp and never display garbled glyphs.
 */
function resolvePdfLanguage(language: Language): PdfLang {
  return language === 'en' ? 'en' : 'fr';
}

function getDict(language: Language): PdfDictionary {
  return PDF_DICT[resolvePdfLanguage(language)];
}

/**
 * Attempt to load the company logo as a data URL for embedding in the PDF header.
 * Gracefully resolves to null if unavailable or blocked.
 */
async function loadLogoDataUrl(url?: string): Promise<string | null> {
  if (!url || typeof window === 'undefined' || typeof Image === 'undefined') {
    return null;
  }

  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';

    const timeout = window.setTimeout(() => resolve(null), 1500);

    img.onload = () => {
      window.clearTimeout(timeout);
      try {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth || 120;
        canvas.height = img.naturalHeight || 120;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0);
        resolve(canvas.toDataURL('image/jpeg', 0.9));
      } catch {
        resolve(null);
      }
    };

    img.onerror = () => {
      window.clearTimeout(timeout);
      resolve(null);
    };

    img.src = url;
  });
}

function getLastAutoTableY(doc: jsPDF, fallbackY: number): number {
  const anyDoc = doc as unknown as { lastAutoTable?: { finalY?: number } };
  return typeof anyDoc.lastAutoTable?.finalY === 'number'
    ? anyDoc.lastAutoTable.finalY
    : fallbackY;
}

function formatGeneratedTimestamp(lang: PdfLang): string {
  const now = new Date();
  return now.toLocaleString(lang === 'fr' ? 'fr-FR' : 'en-GB', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function drawDocumentHeader(params: {
  doc: jsPDF;
  settings: AppSettings;
  logoDataUrl: string | null;
  title: string;
  subtitle: string;
  period: string;
  dict: PdfDictionary;
  pdfLang: PdfLang;
}): number {
  const { doc, settings, logoDataUrl, title, subtitle, period, dict, pdfLang } = params;
  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 14;

  // Top navy accent band
  doc.setFillColor(...COLORS.navy);
  doc.rect(0, 0, pageWidth, 28, 'F');
  doc.setFillColor(...COLORS.sky);
  doc.rect(0, 28, pageWidth, 1.5, 'F');

  let textStartX = margin;
  if (logoDataUrl) {
    try {
      doc.setFillColor(...COLORS.white);
      doc.roundedRect(margin, 5, 18, 18, 2.5, 2.5, 'F');
      doc.addImage(logoDataUrl, 'JPEG', margin + 1, 6, 16, 16);
      textStartX = margin + 22;
    } catch {
      textStartX = margin;
    }
  }

  // Company Identity
  doc.setTextColor(...COLORS.white);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.text(settings.company_name || 'DEVNAPP SARL', textStartX, 11.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(210, 224, 242);
  const legalLine = `ICE: ${settings.ice}  |  IF: ${settings.if_number}  |  RC: ${settings.rc}  |  Patente: ${settings.patente}`;
  doc.text(legalLine, textStartX, 17);
  const contactLine = `${settings.adresse}, ${settings.ville}  |  ${settings.telephone}  |  ${settings.email}`;
  doc.text(contactLine, textStartX, 21.5);

  // Document Title on right
  doc.setTextColor(...COLORS.white);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text(title, pageWidth - margin, 11.5, { align: 'right' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(125, 211, 252);
  doc.text(`${dict.periodLabel}: ${period}`, pageWidth - margin, 17, { align: 'right' });

  doc.setTextColor(210, 224, 242);
  doc.setFontSize(7);
  doc.text(`${dict.generatedOn}: ${formatGeneratedTimestamp(pdfLang)}`, pageWidth - margin, 21.5, {
    align: 'right',
  });

  // Subtitle strip
  doc.setFillColor(...COLORS.surface);
  doc.rect(0, 29.5, pageWidth, 8, 'F');
  doc.setTextColor(...COLORS.slateText);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.text(subtitle, margin, 34.8);

  return 43;
}

function drawFooters(doc: jsPDF, settings: AppSettings, dict: PdfDictionary, extraNote?: string) {
  const totalPages = doc.getNumberOfPages();
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 14;

  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setDrawColor(...COLORS.border);
    doc.setLineWidth(0.3);
    doc.line(margin, pageHeight - 12, pageWidth - margin, pageHeight - 12);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(...COLORS.slateText);

    const footerLeft = extraNote
      ? extraNote
      : `${settings.company_name} — ICE ${settings.ice} — RIB ${settings.rib}`;
    doc.text(footerLeft, margin, pageHeight - 7.5);

    doc.text(
      `${dict.pageLabel} ${i} ${dict.ofLabel} ${totalPages}`,
      pageWidth - margin,
      pageHeight - 7.5,
      { align: 'right' }
    );
  }
}

function drawKpiRow(params: {
  doc: jsPDF;
  startY: number;
  items: Array<{
    label: string;
    value: string;
    sublabel?: string;
    accent?: 'navy' | 'sky' | 'emerald' | 'rose';
  }>;
}): number {
  const { doc, startY, items } = params;
  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 14;
  const gap = 3.5;
  const cardWidth = (pageWidth - margin * 2 - gap * (items.length - 1)) / items.length;
  const cardHeight = 19;

  items.forEach((item, idx) => {
    const x = margin + idx * (cardWidth + gap);
    const bgColor =
      item.accent === 'emerald'
        ? COLORS.emeraldBg
        : item.accent === 'rose'
          ? COLORS.roseBg
          : COLORS.surface;
    const valColor =
      item.accent === 'emerald'
        ? COLORS.emerald
        : item.accent === 'rose'
          ? COLORS.rose
          : item.accent === 'sky'
            ? COLORS.sky
            : COLORS.ink;

    doc.setFillColor(...bgColor);
    doc.setDrawColor(...COLORS.border);
    doc.setLineWidth(0.25);
    doc.roundedRect(x, startY, cardWidth, cardHeight, 2, 2, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.5);
    doc.setTextColor(...COLORS.slateText);
    doc.text(item.label.toUpperCase(), x + 3, startY + 5.2);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.8);
    doc.setTextColor(...valColor);
    doc.text(item.value, x + 3, startY + 11.8);

    if (item.sublabel) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.5);
      doc.setTextColor(...COLORS.slateText);
      doc.text(item.sublabel, x + 3, startY + 16.3);
    }
  });

  return startY + cardHeight + 6;
}

function drawSectionHeading(doc: jsPDF, title: string, y: number): number {
  const pageHeight = doc.internal.pageSize.getHeight();
  let currentY = y;
  if (currentY > pageHeight - 36) {
    doc.addPage();
    currentY = 18;
  }
  const margin = 14;
  doc.setFillColor(...COLORS.tint);
  doc.roundedRect(margin, currentY, doc.internal.pageSize.getWidth() - margin * 2, 7.5, 1.5, 1.5, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(...COLORS.navy);
  doc.text(title, margin + 3, currentY + 5.1);
  return currentY + 10;
}

function formatLineLabel(code: string, dict: PdfDictionary): string {
  switch (code) {
    case 'base_salary':
      return dict.lineBaseSalary;
    case 'primes':
      return dict.linePrimes;
    case 'overtime':
      return dict.lineOvertime;
    case 'travel_allowances':
      return dict.lineTravel;
    case 'cnss':
      return dict.lineCNSS;
    case 'amo':
      return dict.lineAMO;
    case 'ir':
      return dict.lineIR;
    case 'advances':
      return dict.lineAdvances;
    case 'other_deductions':
      return dict.lineOtherDeductions;
    default:
      return code;
  }
}

/**
 * Generate & immediately download a comprehensive Monthly Financial Report PDF.
 */
export async function exportFinancialReportPDF(params: {
  data: FinancialReportData;
  settings: AppSettings;
  language: Language;
}): Promise<string> {
  const { data, settings, language } = params;
  const pdfLang = resolvePdfLanguage(language);
  const dict = getDict(language);

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const logoDataUrl = await loadLogoDataUrl(settings.logo_url);

  let y = drawDocumentHeader({
    doc,
    settings,
    logoDataUrl,
    title: dict.finTitle,
    subtitle: dict.finSubtitle,
    period: data.month,
    dict,
    pdfLang,
  });

  // KPI Strip
  y = drawKpiRow({
    doc,
    startY: y,
    items: [
      {
        label: dict.kpiInvoicedTTC,
        value: formatPdfAmount(data.invoicedTTC),
        sublabel: `${dict.colHT}: ${formatPdfAmount(data.invoicedHT)}`,
        accent: 'navy',
      },
      {
        label: dict.kpiCollected,
        value: formatPdfAmount(data.collectedPayments),
        sublabel: `${dict.kpiPendingPayments}: ${formatPdfAmount(data.pendingPayments)}`,
        accent: 'emerald',
      },
      {
        label: dict.kpiExpensesTTC,
        value: formatPdfAmount(data.expensesTTC),
        sublabel: `${dict.colTVA}: ${formatPdfAmount(data.expensesTVA)}`,
        accent: 'rose',
      },
      {
        label: dict.kpiNetCashflow,
        value: formatPdfAmount(data.netCashflow),
        sublabel: `${dict.kpiMargin}: ${data.netMarginPercent.toFixed(1)}%`,
        accent: data.netCashflow >= 0 ? 'sky' : 'rose',
      },
    ],
  });

  // Receivables strip
  doc.setFillColor(...COLORS.surface);
  doc.setDrawColor(...COLORS.border);
  doc.roundedRect(14, y - 2, doc.internal.pageSize.getWidth() - 28, 9, 1.5, 1.5, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(...COLORS.ink);
  doc.text(`${dict.kpiMonthDue}: ${formatPdfAmount(data.monthOutstandingReceivables)}`, 18, y + 3.8);
  doc.text(
    `${dict.kpiGlobalDue}: ${formatPdfAmount(data.globalOutstandingReceivables)}`,
    doc.internal.pageSize.getWidth() - 18,
    y + 3.8,
    { align: 'right' }
  );
  y += 12;

  // Section 1: Invoices
  y = drawSectionHeading(doc, dict.sectionInvoices, y);
  if (data.invoices.length === 0) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8);
    doc.setTextColor(...COLORS.slateText);
    doc.text(dict.noRecords, 17, y + 2);
    y += 9;
  } else {
    autoTable(doc, {
      startY: y,
      margin: { left: 14, right: 14 },
      head: [[
        dict.colNumber,
        dict.colType,
        dict.colClient,
        dict.colDate,
        dict.colStatus,
        dict.colHT,
        dict.colTTC,
        dict.colDue,
      ]],
      body: data.invoices.map((inv) => [
        inv.numero,
        inv.type,
        inv.clientName,
        inv.dateEmission,
        inv.statut,
        formatPdfAmount(inv.totalHT),
        formatPdfAmount(inv.totalTTC),
        formatPdfAmount(inv.resteAPayer),
      ]),
      foot: [[
        dict.totalLabel,
        '',
        `${data.invoices.length}`,
        '',
        '',
        formatPdfAmount(data.invoicedHT),
        formatPdfAmount(data.invoicedTTC),
        formatPdfAmount(data.monthOutstandingReceivables),
      ]],
      theme: 'striped',
      headStyles: { fillColor: COLORS.navy, textColor: COLORS.white, fontSize: 7, fontStyle: 'bold' },
      bodyStyles: { fontSize: 6.8, textColor: COLORS.ink },
      footStyles: { fillColor: COLORS.tint, textColor: COLORS.navy, fontSize: 7, fontStyle: 'bold' },
      alternateRowStyles: { fillColor: COLORS.surface },
      columnStyles: {
        5: { halign: 'right' },
        6: { halign: 'right' },
        7: { halign: 'right' },
      },
    });
    y = getLastAutoTableY(doc, y + 18) + 8;
  }

  // Section 2: Payments
  y = drawSectionHeading(doc, dict.sectionPayments, y);
  if (data.payments.length === 0) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8);
    doc.setTextColor(...COLORS.slateText);
    doc.text(dict.noRecords, 17, y + 2);
    y += 9;
  } else {
    autoTable(doc, {
      startY: y,
      margin: { left: 14, right: 14 },
      head: [[
        dict.colDate,
        dict.colRef,
        dict.colInvoice,
        dict.colClient,
        dict.colMethod,
        dict.colStatus,
        dict.colAmount,
      ]],
      body: data.payments.map((pay) => [
        pay.date,
        pay.reference,
        pay.invoiceNumero,
        pay.clientName,
        pay.mode,
        pay.statut,
        formatPdfAmount(pay.montant),
      ]),
      foot: [[
        dict.totalLabel,
        '',
        `${data.payments.length}`,
        '',
        '',
        '',
        formatPdfAmount(data.collectedPayments),
      ]],
      theme: 'striped',
      headStyles: { fillColor: COLORS.emerald, textColor: COLORS.white, fontSize: 7, fontStyle: 'bold' },
      bodyStyles: { fontSize: 6.8, textColor: COLORS.ink },
      footStyles: { fillColor: COLORS.emeraldBg, textColor: COLORS.emerald, fontSize: 7, fontStyle: 'bold' },
      alternateRowStyles: { fillColor: COLORS.surface },
      columnStyles: {
        6: { halign: 'right' },
      },
    });
    y = getLastAutoTableY(doc, y + 18) + 8;
  }

  // Section 3: Expenses
  y = drawSectionHeading(doc, dict.sectionExpenses, y);
  if (data.expenses.length === 0) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8);
    doc.setTextColor(...COLORS.slateText);
    doc.text(dict.noRecords, 17, y + 2);
  } else {
    autoTable(doc, {
      startY: y,
      margin: { left: 14, right: 14 },
      head: [[
        dict.colDate,
        dict.colLabel,
        dict.colCategory,
        dict.colSupplier,
        dict.colSource,
        dict.colStatus,
        dict.colHT,
        dict.colTTC,
      ]],
      body: data.expenses.map((exp) => [
        exp.date,
        exp.libelle,
        exp.categoryName,
        exp.fournisseur,
        exp.source,
        exp.statut,
        formatPdfAmount(exp.montantHT),
        formatPdfAmount(exp.montantTTC),
      ]),
      foot: [[
        dict.totalLabel,
        `${data.expenses.length}`,
        '',
        '',
        '',
        '',
        formatPdfAmount(data.expensesHT),
        formatPdfAmount(data.expensesTTC),
      ]],
      theme: 'striped',
      headStyles: { fillColor: COLORS.sky, textColor: COLORS.white, fontSize: 7, fontStyle: 'bold' },
      bodyStyles: { fontSize: 6.8, textColor: COLORS.ink },
      footStyles: { fillColor: COLORS.tint, textColor: COLORS.navy, fontSize: 7, fontStyle: 'bold' },
      alternateRowStyles: { fillColor: COLORS.surface },
      columnStyles: {
        6: { halign: 'right' },
        7: { halign: 'right' },
      },
    });
  }

  drawFooters(doc, settings, dict, dict.finDisclaimer);

  const fileName = `rapport_financier_${data.month}.pdf`;
  doc.save(fileName);
  return fileName;
}

function renderSinglePayslipBody(params: {
  doc: jsPDF;
  row: PayrollStatementRow;
  settings: AppSettings;
  startY: number;
  dict: PdfDictionary;
}) {
  const { doc, row, settings, startY, dict } = params;
  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 14;
  const { payroll, employee } = row;

  // Employee Identity Card
  doc.setFillColor(...COLORS.surface);
  doc.setDrawColor(...COLORS.border);
  doc.setLineWidth(0.25);
  doc.roundedRect(margin, startY, pageWidth - margin * 2, 26, 2, 2, 'FD');

  const colLeftX = margin + 4;
  const colRightX = pageWidth / 2 + 4;

  const infoPair = (x: number, y: number, label: string, value: string) => {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(...COLORS.slateText);
    doc.text(`${label}:`, x, y);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(...COLORS.ink);
    doc.text(value, x + 28, y);
  };

  infoPair(colLeftX, startY + 6.5, dict.slipEmployee, row.fullName);
  infoPair(colLeftX, startY + 12, dict.slipMatricule, row.matricule);
  infoPair(colLeftX, startY + 17.5, dict.slipCIN, row.cin);
  infoPair(colLeftX, startY + 23, dict.slipCNSS, row.numeroCNSS);

  infoPair(colRightX, startY + 6.5, dict.slipPosition, row.poste);
  infoPair(colRightX, startY + 12, dict.slipDepartment, row.departement);
  infoPair(colRightX, startY + 17.5, dict.slipContract, employee?.type_contrat || '-');
  infoPair(
    colRightX,
    startY + 23,
    dict.slipPaymentMode,
    payroll.date_paiement ? `${row.modePaiement} (${payroll.date_paiement})` : row.modePaiement
  );

  // Breakdown lines
  const lines = computePayslipLines(payroll, settings);
  const totalEarnings = lines.reduce((sum, l) => sum + l.earning, 0);
  const totalDeductions = lines.reduce((sum, l) => sum + l.deduction, 0);

  autoTable(doc, {
    startY: startY + 32,
    margin: { left: margin, right: margin },
    head: [[
      dict.colDesignation,
      dict.colBase,
      dict.colRate,
      dict.colEarnings,
      dict.colDeductions,
    ]],
    body: lines.map((line) => [
      formatLineLabel(line.code, dict),
      line.base !== null ? formatPdfAmount(line.base) : '-',
      line.rateLabel === 'Barème' ? dict.scaleLabel : line.rateLabel,
      line.earning > 0 ? formatPdfAmount(line.earning) : '-',
      line.deduction > 0 ? formatPdfAmount(line.deduction) : '-',
    ]),
    foot: [[
      dict.totalLabel,
      '',
      '',
      formatPdfAmount(totalEarnings),
      formatPdfAmount(totalDeductions),
    ]],
    theme: 'striped',
    headStyles: { fillColor: COLORS.navy, textColor: COLORS.white, fontSize: 8, fontStyle: 'bold' },
    bodyStyles: { fontSize: 8, textColor: COLORS.ink, cellPadding: 3 },
    footStyles: { fillColor: COLORS.tint, textColor: COLORS.navy, fontSize: 8, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: COLORS.surface },
    columnStyles: {
      1: { halign: 'right' },
      2: { halign: 'center' },
      3: { halign: 'right' },
      4: { halign: 'right' },
    },
  });

  let y = getLastAutoTableY(doc, startY + 95) + 8;

  // Net Payable Banner
  doc.setFillColor(...COLORS.emeraldBg);
  doc.setDrawColor(...COLORS.emerald);
  doc.setLineWidth(0.4);
  doc.roundedRect(margin, y, pageWidth - margin * 2, 16, 2, 2, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(...COLORS.ink);
  doc.text(dict.slipNetPayable, margin + 6, y + 10);

  doc.setFontSize(14);
  doc.setTextColor(...COLORS.emerald);
  doc.text(formatPdfAmount(payroll.net_a_payer), pageWidth - margin - 6, y + 10.5, {
    align: 'right',
  });

  // Status badge text
  const statusText =
    payroll.statut === 'payée'
      ? dict.statusPaid
      : payroll.statut === 'validée'
        ? dict.statusValidated
        : dict.statusDraft;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(...COLORS.slateText);
  doc.text(`${dict.slipStatus}: ${statusText}`, margin + 6, y + 23);

  // Signatures area
  const sigY = y + 36;
  const boxWidth = (pageWidth - margin * 2 - 12) / 2;
  doc.setDrawColor(...COLORS.border);
  doc.setLineWidth(0.25);
  doc.roundedRect(margin, sigY, boxWidth, 26, 2, 2, 'S');
  doc.roundedRect(margin + boxWidth + 12, sigY, boxWidth, 26, 2, 2, 'S');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(...COLORS.slateText);
  doc.text(dict.slipSignatureEmployer, margin + 4, sigY + 6);
  doc.text(dict.slipSignatureEmployee, margin + boxWidth + 16, sigY + 6);
}

/**
 * Generate & immediately download a consolidated Monthly Payroll Statement PDF
 * (landscape summary register + individual employee pay slips on subsequent pages).
 */
export async function exportMonthlyPayrollPDF(params: {
  data: MonthlyPayrollReportData;
  settings: AppSettings;
  language: Language;
}): Promise<string> {
  const { data, settings, language } = params;
  const pdfLang = resolvePdfLanguage(language);
  const dict = getDict(language);

  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const logoDataUrl = await loadLogoDataUrl(settings.logo_url);

  let y = drawDocumentHeader({
    doc,
    settings,
    logoDataUrl,
    title: dict.payTitle,
    subtitle: dict.paySubtitle,
    period: data.month,
    dict,
    pdfLang,
  });

  // KPI Row
  y = drawKpiRow({
    doc,
    startY: y,
    items: [
      {
        label: dict.kpiStaffCount,
        value: String(data.headcount),
        sublabel: `${dict.statusPaid}: ${data.paidCount} | ${dict.statusValidated}: ${data.validatedCount}`,
        accent: 'navy',
      },
      {
        label: dict.kpiTotalGross,
        value: formatPdfAmount(data.totalGross),
        sublabel: `${dict.colAllowances}: ${formatPdfAmount(
          data.totalPrimes + data.totalOvertime + data.totalTravelAllowances
        )}`,
        accent: 'sky',
      },
      {
        label: dict.kpiTotalDeductions,
        value: formatPdfAmount(data.totalDeductions),
        sublabel: `CNSS ${formatPdfAmount(data.totalCNSS)} | IR ${formatPdfAmount(data.totalIR)}`,
        accent: 'rose',
      },
      {
        label: dict.kpiTotalNet,
        value: formatPdfAmount(data.totalNet),
        sublabel: `AMO: ${formatPdfAmount(data.totalAMO)}`,
        accent: 'emerald',
      },
    ],
  });

  y = drawSectionHeading(doc, dict.sectionPayrollSummary, y);

  if (data.rows.length === 0) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(9);
    doc.setTextColor(...COLORS.slateText);
    doc.text(dict.payEmptyNote, 17, y + 4);
  } else {
    autoTable(doc, {
      startY: y,
      margin: { left: 14, right: 14 },
      head: [[
        dict.colMatricule,
        dict.colEmployee,
        dict.colRoleDept,
        dict.colBaseSalary,
        dict.colAllowances,
        dict.colGross,
        dict.colCNSS,
        dict.colAMO,
        dict.colIR,
        dict.colOther,
        dict.colNetPay,
        dict.colStatus,
      ]],
      body: data.rows.map((r) => [
        r.matricule,
        r.fullName,
        `${r.poste}\n${r.departement}`,
        formatPdfAmount(r.baseSalary),
        formatPdfAmount(r.allowancesAndBonuses),
        formatPdfAmount(r.payroll.salaire_brut),
        formatPdfAmount(r.payroll.cnss_salarie),
        formatPdfAmount(r.payroll.amo),
        formatPdfAmount(r.payroll.ir),
        formatPdfAmount((r.payroll.avances || 0) + (r.payroll.autres_retenues || 0)),
        formatPdfAmount(r.payroll.net_a_payer),
        r.payroll.statut === 'payée'
          ? dict.statusPaid
          : r.payroll.statut === 'validée'
            ? dict.statusValidated
            : dict.statusDraft,
      ]),
      foot: [[
        dict.totalLabel,
        `${data.headcount}`,
        '',
        formatPdfAmount(data.totalBaseSalary),
        formatPdfAmount(data.totalPrimes + data.totalOvertime + data.totalTravelAllowances),
        formatPdfAmount(data.totalGross),
        formatPdfAmount(data.totalCNSS),
        formatPdfAmount(data.totalAMO),
        formatPdfAmount(data.totalIR),
        formatPdfAmount(data.totalAdvances + data.totalOtherDeductions),
        formatPdfAmount(data.totalNet),
        '',
      ]],
      theme: 'striped',
      headStyles: { fillColor: COLORS.navy, textColor: COLORS.white, fontSize: 6.8, fontStyle: 'bold' },
      bodyStyles: { fontSize: 6.7, textColor: COLORS.ink, valign: 'middle' },
      footStyles: { fillColor: COLORS.emeraldBg, textColor: COLORS.navy, fontSize: 6.9, fontStyle: 'bold' },
      alternateRowStyles: { fillColor: COLORS.surface },
      columnStyles: {
        3: { halign: 'right' },
        4: { halign: 'right' },
        5: { halign: 'right' },
        6: { halign: 'right' },
        7: { halign: 'right' },
        8: { halign: 'right' },
        9: { halign: 'right' },
        10: { halign: 'right', fontStyle: 'bold', textColor: COLORS.emerald },
        11: { halign: 'center' },
      },
    });

    // Individual pay slips (one crisp portrait page per employee)
    for (const row of data.rows) {
      doc.addPage('a4', 'portrait');
      const slipY = drawDocumentHeader({
        doc,
        settings,
        logoDataUrl,
        title: dict.slipTitle,
        subtitle: `${row.fullName} — ${row.matricule}`,
        period: data.month,
        dict,
        pdfLang,
      });
      renderSinglePayslipBody({
        doc,
        row,
        settings,
        startY: slipY,
        dict,
      });
    }
  }

  drawFooters(doc, settings, dict);

  const fileName = `etats_paie_${data.month}.pdf`;
  doc.save(fileName);
  return fileName;
}

/**
 * Generate & immediately download a single employee's Pay Slip PDF.
 */
export async function exportEmployeePayslipPDF(params: {
  row: PayrollStatementRow;
  settings: AppSettings;
  language: Language;
}): Promise<string> {
  const { row, settings, language } = params;
  const pdfLang = resolvePdfLanguage(language);
  const dict = getDict(language);

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const logoDataUrl = await loadLogoDataUrl(settings.logo_url);

  const y = drawDocumentHeader({
    doc,
    settings,
    logoDataUrl,
    title: dict.slipTitle,
    subtitle: `${row.fullName} — ${row.matricule}`,
    period: row.payroll.mois,
    dict,
    pdfLang,
  });

  renderSinglePayslipBody({
    doc,
    row,
    settings,
    startY: y,
    dict,
  });

  drawFooters(doc, settings, dict);

  const safeMatricule = row.matricule.replace(/[^a-zA-Z0-9_-]/g, '_');
  const fileName = `bulletin_paie_${safeMatricule}_${row.payroll.mois}.pdf`;
  doc.save(fileName);
  return fileName;
}
