/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Express, RequestHandler } from 'express';
import type { Contract, Invoice } from '../../src/types/index.ts';
import { calculateInvoiceTotals, round2 } from '../../src/utils/calculations.ts';
import { upsertContractWithAuditInDb, upsertInvoiceWithAuditInDb } from '../repositories/automationRepo.ts';
import type { RouteContext } from './uploadsAndAutomation.ts';

export function registerWorkflowActionRoutes(
  app: Express,
  ctx: RouteContext,
  workflowActionLimiter: RequestHandler
): void {
  app.post('/api/actions/cancel-pack', ctx.enforcePermission('cancel_pack'), workflowActionLimiter, async (req, res) => {
    const auth = (req as { auth?: { user: { id: string; name: string } } }).auth!;
    const { contractId, motif } = req.body || {};
    if (typeof contractId !== 'string' || !contractId.trim() || contractId.trim().length > 80) {
      return res.status(400).json({ success: false, error: 'Identifiant du contrat invalide.' });
    }
    if (motif !== undefined && (typeof motif !== 'string' || motif.length > 500)) {
      return res.status(400).json({ success: false, error: 'Motif invalide (max 500 car.).' });
    }

    const db = ctx.getDb();
    const cleanId = contractId.trim();
    const targetIdx = db.contracts.findIndex((c) => c.id === cleanId || c.numero_contrat === cleanId);
    if (targetIdx === -1) {
      return res.status(404).json({ success: false, error: 'Contrat introuvable.' });
    }

    const cleanMotif =
      typeof motif === 'string' && motif.trim() ? motif.trim() : 'Annulation autorisée par rôle habilité';
    const prev = db.contracts[targetIdx];
    const updatedContract: Contract = { ...prev, statut: 'résilié' };
    const prevAuditLogs = db.auditLogs;
    db.contracts[targetIdx] = updatedContract;

    const auditEntry = ctx.appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'modifier',
      'Contracts',
      prev.id,
      { statut: prev.statut },
      { statut: 'résilié', motif: cleanMotif },
      req.ip || 'server'
    );

    const saved = await ctx.runDrizzleMutationOrRespondError(
      res,
      () => upsertContractWithAuditInDb({ contract: updatedContract, auditEntry }),
      () => {
        db.contracts[targetIdx] = prev;
        db.auditLogs = prevAuditLogs;
      }
    );
    if (!saved) return;

    res.json({
      success: true,
      message: `Contrat de maintenance ${cleanId} annulé/résilié avec succès (Workflow Annuler le pack validé).`,
      motif: cleanMotif,
      contract: updatedContract,
    });
  });

  app.post('/api/actions/cancel-extras', ctx.enforcePermission('cancel_extras'), workflowActionLimiter, async (req, res) => {
    const auth = (req as { auth?: { user: { id: string; name: string } } }).auth!;
    const { invoiceId, extraId, motif } = req.body || {};
    if (typeof invoiceId !== 'string' || !invoiceId.trim() || invoiceId.trim().length > 80) {
      return res.status(400).json({ success: false, error: 'Identifiant de facture invalide.' });
    }
    if (extraId !== undefined && (typeof extraId !== 'string' || extraId.length > 80)) {
      return res.status(400).json({ success: false, error: 'Identifiant d’extra invalide.' });
    }
    if (motif !== undefined && (typeof motif !== 'string' || motif.length > 500)) {
      return res.status(400).json({ success: false, error: 'Motif invalide (max 500 car.).' });
    }

    const db = ctx.getDb();
    const cleanInvId = invoiceId.trim();
    const targetIdx = db.invoices.findIndex((i) => i.id === cleanInvId || i.numero === cleanInvId);
    if (targetIdx === -1) {
      return res.status(404).json({ success: false, error: 'Facture introuvable.' });
    }

    const prev = db.invoices[targetIdx];
    if (prev.statut === 'payée' || prev.statut === 'annulée') {
      return res.status(409).json({
        success: false,
        error: `Impossible d'annuler un extra sur une facture ${prev.statut}.`,
      });
    }

    const items = Array.isArray(prev.items) ? prev.items : [];
    const cleanExtraId = typeof extraId === 'string' ? extraId.trim() : '';
    if (!cleanExtraId || !items.some((item) => item.id === cleanExtraId)) {
      return res.status(404).json({ success: false, error: 'Extra introuvable sur cette facture.' });
    }

    const remainingItems = items.filter((item) => item.id !== cleanExtraId);
    const totals = calculateInvoiceTotals(remainingItems, prev.remise, prev.taux_tva);
    const newReste = round2(Math.max(0, totals.totalTtc - (Number(prev.montant_paye) || 0)));
    const cleanMotif =
      typeof motif === 'string' && motif.trim()
        ? motif.trim()
        : "Suppression d'extra autorisée par caissier ou administrateur";

    const updatedInvoice: Invoice = {
      ...prev,
      items: remainingItems,
      total_ht: totals.totalHt,
      montant_tva: totals.montantTva,
      total_ttc: totals.totalTtc,
      reste_a_payer: newReste,
    };

    const prevAuditLogs = db.auditLogs;
    db.invoices[targetIdx] = updatedInvoice;

    const auditEntry = ctx.appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'modifier',
      'Invoices_Extras',
      prev.id,
      { total_ttc: prev.total_ttc, item_count: items.length },
      {
        extra_id: cleanExtraId,
        total_ttc: totals.totalTtc,
        reste_a_payer: newReste,
        motif: cleanMotif,
      },
      req.ip || 'server'
    );

    const saved = await ctx.runDrizzleMutationOrRespondError(
      res,
      () => upsertInvoiceWithAuditInDb({ invoice: updatedInvoice, auditEntries: [auditEntry] }),
      () => {
        db.invoices[targetIdx] = prev;
        db.auditLogs = prevAuditLogs;
      }
    );
    if (!saved) return;

    res.json({
      success: true,
      message: `Extra ${cleanExtraId} de la facture ${cleanInvId} annulé avec succès (Workflow Extras cancellation validé).`,
      motif: cleanMotif,
      invoice: updatedInvoice,
    });
  });
}
