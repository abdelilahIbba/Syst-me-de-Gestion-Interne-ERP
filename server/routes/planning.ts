/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Express } from 'express';
import type {
  PlanningItem,
  PlanningPriority,
  PlanningStatus,
  PlanningType,
} from '../../src/types/index.ts';
import { sanitizeForSheet } from '../../src/utils/calculations.ts';
import { applyOptionalPagination } from '../security.ts';
import { stripDangerousKeys } from '../validation.ts';
import {
  deletePlanningItemWithAuditInDb,
  listPlanningItemsFromDb,
  upsertPlanningItemWithAuditInDb,
} from '../repositories/automationRepo.ts';
import type { RouteContext } from './uploadsAndAutomation.ts';

const VALID_TYPES = new Set<PlanningType>(['intervention', 'réunion', 'livraison', 'maintenance', 'tâche']);
const VALID_STATUSES = new Set<PlanningStatus>(['planifié', 'en cours', 'terminé', 'annulé']);
const VALID_PRIORITIES = new Set<PlanningPriority>(['basse', 'normale', 'haute', 'urgente']);

export function registerPlanningRoutes(
  app: Express,
  ctx: RouteContext,
  options: {
    isPostgresActive: () => boolean;
    generateNextId: (prefix: string, existingIds: string[]) => string;
  }
): void {
  app.get('/api/planning', ctx.enforcePermission('manage_planning'), async (req, res) => {
    const db = ctx.getDb();
    const date = typeof req.query.date === 'string' ? req.query.date.trim() : '';
    const from = typeof req.query.from === 'string' ? req.query.from.trim() : '';
    const to = typeof req.query.to === 'string' ? req.query.to.trim() : '';
    const employeeId = typeof req.query.employee_id === 'string' ? req.query.employee_id.trim() : '';
    const statut = typeof req.query.statut === 'string' ? req.query.statut.trim() : '';
    const type = typeof req.query.type === 'string' ? req.query.type.trim() : '';
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';

    let sourceRows: PlanningItem[] = Array.isArray(db.planningItems) ? db.planningItems : [];
    if (options.isPostgresActive()) {
      try {
        sourceRows = await listPlanningItemsFromDb({
          employeeId: employeeId || undefined,
          date: date || undefined,
          from: from || undefined,
          to: to || undefined,
          statut: statut || undefined,
        });
        db.planningItems = sourceRows;
      } catch (err) {
        console.error('[DEVNAPP Server] Failed to list planning items:', err instanceof Error ? err.name : 'Error');
        return res.status(500).json({ success: false, error: 'Erreur interne lors du chargement du planning.' });
      }
    }

    const filtered = sourceRows
      .filter((item) => {
        if (employeeId && employeeId !== 'all' && item.employee_id !== employeeId) return false;
        if (date && item.date !== date) return false;
        if (from && item.date < from) return false;
        if (to && item.date > to) return false;
        if (statut && statut !== 'all' && item.statut !== statut) return false;
        if (type && type !== 'all' && item.type !== type) return false;
        if (search) {
          const hay = `${item.titre || ''} ${item.description || ''} ${item.lieu || ''}`.toLowerCase();
          if (!hay.includes(search)) return false;
        }
        return true;
      })
      .sort((a, b) => `${a.date} ${a.heure_debut}`.localeCompare(`${b.date} ${b.heure_debut}`));

    const page = applyOptionalPagination(filtered, req.query as Record<string, unknown>);
    if (!page.valid) return res.status(400).json({ success: false, error: page.error });
    return res.json(
      page.paginated
        ? { success: true, data: page.data, total: page.total, limit: page.limit, offset: page.offset }
        : { success: true, data: page.data }
    );
  });

  app.post('/api/planning', ctx.enforcePermission('manage_planning'), async (req, res) => {
    const auth = (req as { auth?: { user: { id: string; name: string } } }).auth!;
    const db = ctx.getDb();
    const body = stripDangerousKeys(
      (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>
    );

    const titre = typeof body.titre === 'string' ? sanitizeForSheet(body.titre.trim()).slice(0, 160) : '';
    const date = typeof body.date === 'string' ? body.date.trim() : '';
    const heureDebut = typeof body.heure_debut === 'string' ? body.heure_debut.trim() : '09:00';
    const heureFin = typeof body.heure_fin === 'string' ? body.heure_fin.trim() : '10:00';
    const employeeId = typeof body.employee_id === 'string' ? body.employee_id.trim() : '';
    const type = (typeof body.type === 'string' ? body.type.trim() : 'tâche') as PlanningType;
    const priorite = (typeof body.priorite === 'string' ? body.priorite.trim() : 'normale') as PlanningPriority;
    const statut = (typeof body.statut === 'string' ? body.statut.trim() : 'planifié') as PlanningStatus;

    if (!titre || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !employeeId) {
      return res.status(400).json({
        success: false,
        error: 'titre, date (AAAA-MM-JJ) et employee_id sont obligatoires.',
      });
    }
    if (!/^\d{2}:\d{2}$/.test(heureDebut) || !/^\d{2}:\d{2}$/.test(heureFin) || heureFin < heureDebut) {
      return res.status(400).json({
        success: false,
        error: 'Horaires invalides (format HH:mm, heure_fin >= heure_debut).',
      });
    }
    if (!VALID_TYPES.has(type)) {
      return res.status(400).json({ success: false, error: 'Type de planning invalide.' });
    }
    if (!VALID_PRIORITIES.has(priorite)) {
      return res.status(400).json({ success: false, error: 'Priorité invalide.' });
    }
    if (!VALID_STATUSES.has(statut)) {
      return res.status(400).json({ success: false, error: 'Statut de planning invalide.' });
    }

    const list = Array.isArray(db.planningItems) ? db.planningItems : [];
    const requestedId = typeof body.id === 'string' ? body.id.trim() : '';
    if (requestedId && list.some((p) => p.id === requestedId)) {
      return res.status(409).json({ success: false, error: 'Un créneau avec cet identifiant existe déjà.' });
    }

    const item: PlanningItem = {
      id: requestedId || options.generateNextId('PLN', list.map((p) => p.id)),
      titre,
      description: typeof body.description === 'string' ? sanitizeForSheet(body.description.trim()).slice(0, 1000) : '',
      type,
      date,
      heure_debut: heureDebut,
      heure_fin: heureFin,
      employee_id: employeeId,
      ...(typeof body.client_id === 'string' && body.client_id.trim() ? { client_id: body.client_id.trim() } : {}),
      ...(typeof body.project_id === 'string' && body.project_id.trim() ? { project_id: body.project_id.trim() } : {}),
      lieu: typeof body.lieu === 'string' ? sanitizeForSheet(body.lieu.trim()).slice(0, 160) : '',
      priorite,
      statut,
      created_by: auth.user.id,
      created_at: new Date().toISOString().split('T')[0],
    };

    const prevItems = list;
    const prevAuditLogs = db.auditLogs;
    db.planningItems = [item, ...list];
    const auditEntry = ctx.appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'créer',
      'PlanningItems',
      item.id,
      null,
      { titre: item.titre, date: item.date, employee_id: item.employee_id, statut: item.statut },
      req.ip || 'server'
    );

    const saved = await ctx.runDrizzleMutationOrRespondError(
      res,
      () => upsertPlanningItemWithAuditInDb(item, auditEntry),
      () => {
        db.planningItems = prevItems;
        db.auditLogs = prevAuditLogs;
      }
    );
    if (!saved) return;
    res.status(201).json({ success: true, data: item });
  });

  app.put('/api/planning/:id', ctx.enforcePermission('manage_planning'), async (req, res) => {
    const auth = (req as { auth?: { user: { id: string; name: string } } }).auth!;
    const db = ctx.getDb();
    const list = Array.isArray(db.planningItems) ? db.planningItems : [];
    const idx = list.findIndex((p) => p.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Créneau de planning introuvable.' });

    const prev = list[idx];
    const body = stripDangerousKeys(
      (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>
    );

    const titre = body.titre !== undefined ? sanitizeForSheet(String(body.titre).trim()).slice(0, 160) : prev.titre;
    const date = body.date !== undefined ? String(body.date).trim() : prev.date;
    const heureDebut = body.heure_debut !== undefined ? String(body.heure_debut).trim() : prev.heure_debut;
    const heureFin = body.heure_fin !== undefined ? String(body.heure_fin).trim() : prev.heure_fin;
    const employeeId = body.employee_id !== undefined ? String(body.employee_id).trim() : prev.employee_id;
    const type = (body.type !== undefined ? String(body.type).trim() : prev.type) as PlanningType;
    const priorite = (body.priorite !== undefined ? String(body.priorite).trim() : prev.priorite) as PlanningPriority;
    const statut = (body.statut !== undefined ? String(body.statut).trim() : prev.statut) as PlanningStatus;

    if (!titre || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !employeeId) {
      return res.status(400).json({ success: false, error: 'titre, date et employee_id invalides.' });
    }
    if (!/^\d{2}:\d{2}$/.test(heureDebut) || !/^\d{2}:\d{2}$/.test(heureFin) || heureFin < heureDebut) {
      return res.status(400).json({ success: false, error: 'Horaires invalides.' });
    }
    if (!VALID_TYPES.has(type) || !VALID_PRIORITIES.has(priorite) || !VALID_STATUSES.has(statut)) {
      return res.status(400).json({ success: false, error: 'Type, priorité ou statut invalide.' });
    }

    const updated: PlanningItem = {
      ...prev,
      titre,
      description:
        body.description !== undefined
          ? sanitizeForSheet(String(body.description).trim()).slice(0, 1000)
          : prev.description,
      type,
      date,
      heure_debut: heureDebut,
      heure_fin: heureFin,
      employee_id: employeeId,
      client_id:
        body.client_id !== undefined
          ? typeof body.client_id === 'string' && body.client_id.trim()
            ? body.client_id.trim()
            : undefined
          : prev.client_id,
      project_id:
        body.project_id !== undefined
          ? typeof body.project_id === 'string' && body.project_id.trim()
            ? body.project_id.trim()
            : undefined
          : prev.project_id,
      lieu: body.lieu !== undefined ? sanitizeForSheet(String(body.lieu).trim()).slice(0, 160) : prev.lieu,
      priorite,
      statut,
    };

    const prevItems = list;
    const prevAuditLogs = db.auditLogs;
    db.planningItems = list.map((p, i) => (i === idx ? updated : p));
    const auditEntry = ctx.appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'modifier',
      'PlanningItems',
      prev.id,
      { titre: prev.titre, date: prev.date, statut: prev.statut },
      { titre: updated.titre, date: updated.date, statut: updated.statut },
      req.ip || 'server'
    );

    const saved = await ctx.runDrizzleMutationOrRespondError(
      res,
      () => upsertPlanningItemWithAuditInDb(updated, auditEntry),
      () => {
        db.planningItems = prevItems;
        db.auditLogs = prevAuditLogs;
      }
    );
    if (!saved) return;
    res.json({ success: true, data: updated });
  });

  app.delete('/api/planning/:id', ctx.enforcePermission('manage_planning'), async (req, res) => {
    const auth = (req as { auth?: { user: { id: string; name: string } } }).auth!;
    const db = ctx.getDb();
    const list = Array.isArray(db.planningItems) ? db.planningItems : [];
    const idx = list.findIndex((p) => p.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Créneau de planning introuvable.' });

    const target = list[idx];
    const prevItems = list;
    const prevAuditLogs = db.auditLogs;
    db.planningItems = list.filter((p) => p.id !== target.id);
    const auditEntry = ctx.appendServerAudit(
      { id: auth.user.id, name: auth.user.name },
      'supprimer',
      'PlanningItems',
      target.id,
      { titre: target.titre, date: target.date, employee_id: target.employee_id },
      null,
      req.ip || 'server'
    );

    const saved = await ctx.runDrizzleMutationOrRespondError(
      res,
      () => deletePlanningItemWithAuditInDb(target.id, auditEntry),
      () => {
        db.planningItems = prevItems;
        db.auditLogs = prevAuditLogs;
      }
    );
    if (!saved) return;
    res.json({ success: true, message: 'Créneau supprimé du planning.' });
  });
}
