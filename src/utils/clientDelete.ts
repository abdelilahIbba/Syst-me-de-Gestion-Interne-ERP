/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Contract, Invoice, Project } from '../types/index.ts';

/**
 * Checks whether a client can be safely deleted without orphaning linked commercial records.
 */
export function canDeleteClientSafely(
  clientId: string,
  projects: Project[],
  contracts: Contract[],
  invoices: Invoice[]
): {
  allowed: boolean;
  counts: { projects: number; contracts: number; invoices: number };
} {
  const projectCount = projects.filter((p) => p.client_id === clientId).length;
  const contractCount = contracts.filter((c) => c.client_id === clientId).length;
  const invoiceCount = invoices.filter((i) => i.client_id === clientId).length;

  return {
    allowed: projectCount === 0 && contractCount === 0 && invoiceCount === 0,
    counts: {
      projects: projectCount,
      contracts: contractCount,
      invoices: invoiceCount,
    },
  };
}
