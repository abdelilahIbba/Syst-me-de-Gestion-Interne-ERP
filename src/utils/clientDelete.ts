/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type {
  Contract,
  DailyReport,
  Invoice,
  Payment,
  Project,
  Quote,
  SiteVisit,
} from '../types/index.ts';

/**
 * Checks whether a client can be safely deleted without orphaning linked commercial or operational records.
 */
export function canDeleteClientSafely(
  clientId: string,
  projects: Project[],
  contracts: Contract[],
  invoices: Invoice[],
  extras?: {
    quotes?: Quote[];
    payments?: Payment[];
    siteVisits?: SiteVisit[];
  }
): {
  allowed: boolean;
  counts: {
    projects: number;
    contracts: number;
    invoices: number;
    quotes: number;
    payments: number;
    siteVisits: number;
  };
} {
  const projectCount = projects.filter((p) => p.client_id === clientId).length;
  const contractCount = contracts.filter((c) => c.client_id === clientId).length;
  const invoiceCount = invoices.filter((i) => i.client_id === clientId).length;
  const quoteCount = (extras?.quotes || []).filter((q) => q.client_id === clientId).length;
  const paymentCount = (extras?.payments || []).filter((p) => p.client_id === clientId).length;
  const siteVisitCount = (extras?.siteVisits || []).filter((v) => v.client_id === clientId).length;

  return {
    allowed:
      projectCount === 0 &&
      contractCount === 0 &&
      invoiceCount === 0 &&
      quoteCount === 0 &&
      paymentCount === 0 &&
      siteVisitCount === 0,
    counts: {
      projects: projectCount,
      contracts: contractCount,
      invoices: invoiceCount,
      quotes: quoteCount,
      payments: paymentCount,
      siteVisits: siteVisitCount,
    },
  };
}

/**
 * Checks whether a project can be safely deleted without orphaning linked contracts, billing, visits, or report tasks.
 */
export function canDeleteProjectSafely(
  projectId: string,
  contracts: Contract[],
  invoices: Invoice[],
  quotes: Quote[] = [],
  siteVisits: SiteVisit[] = [],
  dailyReports: DailyReport[] = []
): {
  allowed: boolean;
  counts: {
    contracts: number;
    invoices: number;
    quotes: number;
    siteVisits: number;
    reportTasks: number;
  };
} {
  const contractCount = contracts.filter((c) => c.project_id === projectId).length;
  const invoiceCount = invoices.filter((i) => i.project_id === projectId).length;
  const quoteCount = quotes.filter((q) => q.project_id === projectId).length;
  const siteVisitCount = siteVisits.filter((v) => v.project_id === projectId).length;
  const reportTaskCount = dailyReports.reduce(
    (sum, r) => sum + (r.tasks || []).filter((t) => t.project_id === projectId).length,
    0
  );

  return {
    allowed:
      contractCount === 0 &&
      invoiceCount === 0 &&
      quoteCount === 0 &&
      siteVisitCount === 0 &&
      reportTaskCount === 0,
    counts: {
      contracts: contractCount,
      invoices: invoiceCount,
      quotes: quoteCount,
      siteVisits: siteVisitCount,
      reportTasks: reportTaskCount,
    },
  };
}

/**
 * Checks whether a maintenance contract can be safely deleted without orphaning linked invoices or site visits.
 */
export function canDeleteContractSafely(
  contractId: string,
  invoices: Invoice[],
  siteVisits: SiteVisit[] = []
): {
  allowed: boolean;
  counts: {
    invoices: number;
    siteVisits: number;
  };
} {
  const invoiceCount = invoices.filter((i) => i.contract_id === contractId).length;
  const siteVisitCount = siteVisits.filter((v) => v.contract_id === contractId).length;

  return {
    allowed: invoiceCount === 0 && siteVisitCount === 0,
    counts: {
      invoices: invoiceCount,
      siteVisits: siteVisitCount,
    },
  };
}
