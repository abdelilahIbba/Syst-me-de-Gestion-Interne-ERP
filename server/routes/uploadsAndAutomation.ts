/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import crypto from 'node:crypto';
import type { Express, RequestHandler, Response } from 'express';
import type { AuditLogEntry, Contract, Invoice, PermissionKey } from '../../src/types/index.ts';
import type { PersistedDatabase } from '../store.ts';
import { stripDangerousKeys } from '../validation.ts';
import { runRecurringBillingTransactionInDb } from '../repositories/automationRepo.ts';
import { computeOverdueReminders, planRecurringBillingBatch } from '../services/automationService.ts';
import { resolveSafeUploadFile, resolveUploadsDir, saveUploadedFile } from '../services/uploadService.ts';

export interface RouteContext {
  getDb: () => PersistedDatabase;
  requireAuth: RequestHandler;
  enforcePermission: (...perms: PermissionKey[]) => RequestHandler;
  appendServerAudit: (
    actor: { id: string; name: string },
    action: AuditLogEntry['action'],
    table: string,
    recordId: string,
    oldVal: Record<string, unknown> | null,
    newVal: Record<string, unknown> | null,
    ip: string
  ) => AuditLogEntry;
  runDrizzleMutationOrRespondError: (
    res: Response,
    pgWork: () => Promise<void>,
    rollback?: () => void
  ) => Promise<boolean>;
}

export function registerUploadsAndAutomationRoutes(app: Express, ctx: RouteContext): void {
  app.post('/api/uploads', ctx.requireAuth, (req, res) => {
    const body = stripDangerousKeys(
      (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>
    );
    const mimeType = typeof body.mimeType === 'string' ? body.mimeType : '';
    const dataBase64 = typeof body.dataBase64 === 'string' ? body.dataBase64 : '';
    if (!mimeType || !dataBase64) {
      return res.status(400).json({ success: false, error: 'mimeType et dataBase64 sont obligatoires.' });
    }
    const result = saveUploadedFile({
      uploadsDir: resolveUploadsDir(),
      mimeType,
      dataBase64,
    });
    if (!result.ok) {
      return res.status(result.status).json({ success: false, error: result.error });
    }
    return res.status(201).json({
      success: true,
      url: `/api/uploads/${result.filename}`,
      filename: result.filename,
      mimeType: result.mimeType,
      size: result.size,
    });
  });

  app.get('/api/uploads/:filename', ctx.requireAuth, (req, res) => {
    const resolved = resolveSafeUploadFile(resolveUploadsDir(), req.params.filename);
    if (!resolved.ok) {
      return res.status(resolved.status).json({ success: false, error: resolved.error });
    }
    res.setHeader('Content-Type', resolved.mimeType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', 'inline');
    return res.sendFile(resolved.filePath);
  });

  let automationInFlight = false;
  app.post('/api/automation/run', ctx.enforcePermission('manage_settings'), async (req, res) => {
    const auth = (req as { auth?: { user: { id: string; name: string } } }).auth!;
    if (automationInFlight) {
      return res.status(409).json({ success: false, error: 'Une tâche d’automatisation est déjà en cours.' });
    }
    automationInFlight = true;
    try {
      const db = ctx.getDb();
      const body = stripDangerousKeys(
        (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>
      );
      const today =
        typeof body.today === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.today.trim())
          ? body.today.trim()
          : new Date().toISOString().split('T')[0];

      const usedKeys = new Set<string>(Object.keys(db.idempotencyKeys || {}));
      const plan = planRecurringBillingBatch({
        contracts: db.contracts,
        existingInvoices: db.invoices,
        clients: db.clients,
        settings: db.settings,
        today,
        usedIdempotencyKeys: usedKeys,
        idFactory: (idx) => `INV-AUTO-${today.replace(/-/g, '')}-${crypto.randomBytes(3).toString('hex')}-${idx}`,
      });

      if (plan.newInvoices.length > 0) {
        const prevInvoices = db.invoices;
        const prevContracts = db.contracts;
        const prevAuditLogs = db.auditLogs;
        const prevIdem = db.idempotencyKeys || {};

        db.invoices = [...plan.newInvoices, ...db.invoices];
        const updatedMap = new Map<string, Contract>(plan.updatedContracts.map((c) => [c.id, c]));
        db.contracts = db.contracts.map((c) => updatedMap.get(c.id) || c);
        const nextIdem = { ...prevIdem };
        for (const k of plan.idempotencyKeys) {
          nextIdem[k.key] = { scope: k.scope, response: k.response, createdAt: new Date().toISOString() };
        }
        db.idempotencyKeys = nextIdem;

        const auditEntry = ctx.appendServerAudit(
          { id: auth.user.id, name: auth.user.name },
          'créer',
          'Invoices',
          'AUTOMATION_CRON',
          null,
          { today, invoicesCreated: plan.newInvoices.length },
          req.ip || 'server'
        );

        const saved = await ctx.runDrizzleMutationOrRespondError(
          res,
          () =>
            runRecurringBillingTransactionInDb({
              invoices: plan.newInvoices,
              contracts: plan.updatedContracts,
              auditEntries: [auditEntry],
              idempotencyEntries: plan.idempotencyKeys,
            }),
          () => {
            db.invoices = prevInvoices;
            db.contracts = prevContracts;
            db.auditLogs = prevAuditLogs;
            db.idempotencyKeys = prevIdem;
          }
        );
        if (!saved) return;
      }

      const overdue = computeOverdueReminders({
        invoices: db.invoices,
        clients: db.clients,
        reminders: Array.isArray(db.paymentReminders) ? db.paymentReminders : [],
        settings: db.settings,
        today,
      });

      return res.json({
        success: true,
        today,
        recurringInvoicesCreated: plan.newInvoices.length,
        overdueInvoicesCount: overdue.length,
        eligibleRemindersCount: overdue.filter((r) => r.eligible_for_reminder).length,
      });
    } finally {
      automationInFlight = false;
    }
  });
}
