/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

export const roles = pgTable('roles', {
  id: text('id').primaryKey(),
  key: text('key').notNull().unique(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  isSystem: boolean('is_system').notNull().default(false),
  permissions: jsonb('permissions').$type<string[]>().notNull().default([]),
  badgeColor: text('badge_color'),
  createdAt: text('created_at'),
  updatedAt: timestamp('updated_at').defaultNow(),
});

export const users = pgTable(
  'users',
  {
    id: text('id').primaryKey(),
    firebaseUid: text('firebase_uid').unique(),
    employeeId: text('employee_id').notNull().default(''),
    email: text('email').notNull().unique(),
    name: text('name').notNull(),
    passwordHash: text('password_hash'),
    role: text('role').notNull().default('employe'),
    roleId: text('role_id'),
    active: boolean('active').notNull().default(true),
    failedAttempts: integer('failed_attempts').notNull().default(0),
    lockedUntil: text('locked_until'),
    mustChangePassword: boolean('must_change_password').notNull().default(false),
    lastLogin: text('last_login'),
    createdAt: text('created_at'),
    updatedAt: timestamp('updated_at').defaultNow(),
  },
  (table) => [
    index('idx_users_employee_id').on(table.employeeId),
    index('idx_users_role_id').on(table.roleId),
  ]
);

export const settings = pgTable('settings', {
  id: integer('id').primaryKey(),
  data: jsonb('data').$type<Record<string, unknown>>().notNull(),
  updatedAt: timestamp('updated_at').defaultNow(),
});

export const counters = pgTable('counters', {
  id: integer('id').primaryKey(),
  invoice: integer('invoice').notNull().default(4),
  quote: integer('quote').notNull().default(1),
  creditNote: integer('credit_note').notNull().default(0),
  contract: integer('contract').notNull().default(3),
  updatedAt: timestamp('updated_at').defaultNow(),
});

export const employees = pgTable(
  'employees',
  {
    id: text('id').primaryKey(),
    matricule: text('matricule').notNull(),
    nom: text('nom').notNull(),
    prenom: text('prenom').notNull(),
    email: text('email').notNull().default(''),
    poste: text('poste').notNull().default(''),
    departement: text('departement').notNull().default(''),
    statut: text('statut').notNull().default('actif'),
    salaireBrutBase: doublePrecision('salaire_brut_base').notNull().default(0),
    salaireNetBase: doublePrecision('salaire_net_base').notNull().default(0),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    updatedAt: timestamp('updated_at').defaultNow(),
  },
  (table) => [
    index('idx_employees_statut').on(table.statut),
    index('idx_employees_departement').on(table.departement),
    index('idx_employees_email').on(table.email),
    index('idx_employees_matricule').on(table.matricule),
  ]
);

export const employeeHistory = pgTable(
  'employee_history',
  {
    id: text('id').primaryKey(),
    employeeId: text('employee_id').notNull(),
    date: text('date').notNull().default(''),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    updatedAt: timestamp('updated_at').defaultNow(),
  },
  (table) => [index('idx_employee_history_emp_date').on(table.employeeId, table.date)]
);

export const payrolls = pgTable(
  'payrolls',
  {
    id: text('id').primaryKey(),
    employeeId: text('employee_id').notNull(),
    mois: text('mois').notNull(),
    statut: text('statut').notNull().default('brouillon'),
    netAPayer: doublePrecision('net_a_payer').notNull().default(0),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    updatedAt: timestamp('updated_at').defaultNow(),
  },
  (table) => [
    index('idx_payrolls_employee_id').on(table.employeeId),
    index('idx_payrolls_statut').on(table.statut),
    index('idx_payrolls_mois_statut').on(table.mois, table.statut),
  ]
);

export const clients = pgTable(
  'clients',
  {
    id: text('id').primaryKey(),
    codeClient: text('code_client').notNull(),
    raisonSociale: text('raison_sociale').notNull(),
    ice: text('ice').notNull().default(''),
    ville: text('ville').notNull().default(''),
    statut: text('statut').notNull().default('actif'),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    updatedAt: timestamp('updated_at').defaultNow(),
  },
  (table) => [
    index('idx_clients_statut').on(table.statut),
    index('idx_clients_ville').on(table.ville),
    index('idx_clients_ice').on(table.ice),
    index('idx_clients_code_client').on(table.codeClient),
  ]
);

export const projects = pgTable(
  'projects',
  {
    id: text('id').primaryKey(),
    clientId: text('client_id').notNull(),
    nomSysteme: text('nom_systeme').notNull(),
    statut: text('statut').notNull().default('en cours'),
    prixVenteHt: doublePrecision('prix_vente_ht').notNull().default(0),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    updatedAt: timestamp('updated_at').defaultNow(),
  },
  (table) => [
    index('idx_projects_client_id').on(table.clientId),
    index('idx_projects_statut').on(table.statut),
  ]
);

export const contracts = pgTable(
  'contracts',
  {
    id: text('id').primaryKey(),
    numeroContrat: text('numero_contrat').notNull(),
    clientId: text('client_id').notNull(),
    projectId: text('project_id').notNull().default(''),
    statut: text('statut').notNull().default('actif'),
    montantHt: doublePrecision('montant_ht').notNull().default(0),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    updatedAt: timestamp('updated_at').defaultNow(),
  },
  (table) => [
    index('idx_contracts_client_id').on(table.clientId),
    index('idx_contracts_project_id').on(table.projectId),
    index('idx_contracts_statut').on(table.statut),
  ]
);

export const invoices = pgTable(
  'invoices',
  {
    id: text('id').primaryKey(),
    numero: text('numero').notNull(),
    clientId: text('client_id').notNull(),
    type: text('type').notNull().default('vente'),
    dateEmission: text('date_emission').notNull().default(''),
    totalTtc: doublePrecision('total_ttc').notNull().default(0),
    resteAPayer: doublePrecision('reste_a_payer').notNull().default(0),
    statut: text('statut').notNull().default('brouillon'),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    updatedAt: timestamp('updated_at').defaultNow(),
  },
  (table) => [
    index('idx_invoices_client_id').on(table.clientId),
    index('idx_invoices_statut').on(table.statut),
    index('idx_invoices_date_emission').on(table.dateEmission),
  ]
);

export const quotes = pgTable(
  'quotes',
  {
    id: text('id').primaryKey(),
    numero: text('numero').notNull(),
    clientId: text('client_id').notNull(),
    dateEmission: text('date_emission').notNull().default(''),
    totalTtc: doublePrecision('total_ttc').notNull().default(0),
    statut: text('statut').notNull().default('brouillon'),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    updatedAt: timestamp('updated_at').defaultNow(),
  },
  (table) => [
    index('idx_quotes_client_id').on(table.clientId),
    index('idx_quotes_statut').on(table.statut),
    index('idx_quotes_date_emission').on(table.dateEmission),
  ]
);

export const payments = pgTable(
  'payments',
  {
    id: text('id').primaryKey(),
    invoiceId: text('invoice_id').notNull(),
    clientId: text('client_id').notNull(),
    datePaiement: text('date_paiement').notNull().default(''),
    montant: doublePrecision('montant').notNull().default(0),
    statut: text('statut').notNull().default('encaisse'),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    updatedAt: timestamp('updated_at').defaultNow(),
  },
  (table) => [
    index('idx_payments_invoice_id').on(table.invoiceId),
    index('idx_payments_client_id').on(table.clientId),
    index('idx_payments_date_paiement').on(table.datePaiement),
    index('idx_payments_statut').on(table.statut),
  ]
);

export const expenseCategories = pgTable('expense_categories', {
  id: text('id').primaryKey(),
  nom: text('nom').notNull(),
  type: text('type').notNull().default('variable'),
  payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
  updatedAt: timestamp('updated_at').defaultNow(),
});

export const expenses = pgTable(
  'expenses',
  {
    id: text('id').primaryKey(),
    date: text('date').notNull().default(''),
    categorieId: text('categorie_id').notNull().default(''),
    libelle: text('libelle').notNull().default(''),
    montantTtc: doublePrecision('montant_ttc').notNull().default(0),
    statut: text('statut').notNull().default('en attente'),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    updatedAt: timestamp('updated_at').defaultNow(),
  },
  (table) => [
    index('idx_expenses_date').on(table.date),
    index('idx_expenses_categorie_id').on(table.categorieId),
    index('idx_expenses_statut').on(table.statut),
  ]
);

export const dailyReports = pgTable(
  'daily_reports',
  {
    id: text('id').primaryKey(),
    employeeId: text('employee_id').notNull(),
    date: text('date').notNull(),
    statut: text('statut').notNull().default('brouillon'),
    heuresTotal: doublePrecision('heures_total').notNull().default(0),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    updatedAt: timestamp('updated_at').defaultNow(),
  },
  (table) => [
    index('idx_daily_reports_date').on(table.date),
    index('idx_daily_reports_statut').on(table.statut),
    index('idx_daily_reports_emp_date').on(table.employeeId, table.date),
  ]
);

export const attendanceRecords = pgTable(
  'attendance_records',
  {
    id: text('id').primaryKey(),
    employeeId: text('employee_id').notNull(),
    date: text('date').notNull(),
    status: text('status').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    updatedAt: timestamp('updated_at').defaultNow(),
  },
  (table) => [
    index('idx_attendance_date').on(table.date),
    index('idx_attendance_status').on(table.status),
    index('idx_attendance_emp_date').on(table.employeeId, table.date),
  ]
);

export const siteVisits = pgTable(
  'site_visits',
  {
    id: text('id').primaryKey(),
    employeeId: text('employee_id').notNull(),
    clientId: text('client_id').notNull(),
    date: text('date').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    updatedAt: timestamp('updated_at').defaultNow(),
  },
  (table) => [
    index('idx_site_visits_employee_id').on(table.employeeId),
    index('idx_site_visits_client_id').on(table.clientId),
    index('idx_site_visits_date').on(table.date),
  ]
);

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: text('id').primaryKey(),
    horodatage: text('horodatage').notNull(),
    userId: text('user_id').notNull().default(''),
    action: text('action').notNull(),
    tableName: text('table_name').notNull(),
    enregistrementId: text('enregistrement_id').notNull().default(''),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp('created_at').defaultNow(),
  },
  (table) => [
    index('idx_audit_logs_table_name').on(table.tableName),
    index('idx_audit_logs_user_id').on(table.userId),
    index('idx_audit_logs_action').on(table.action),
    index('idx_audit_logs_horodatage').on(table.horodatage),
    index('idx_audit_logs_table_horodatage').on(table.tableName, table.horodatage),
  ]
);

export const appStateMeta = pgTable('app_state_meta', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: timestamp('updated_at').defaultNow(),
});

export const accessRequests = pgTable('access_requests', {
  id: text('id').primaryKey(),
  firebaseUid: text('firebase_uid').notNull().unique(),
  email: text('email').notNull().unique(),
  name: text('name').notNull(),
  status: text('status').notNull().default('pending'),
  assignedRole: text('assigned_role'),
  employeeId: text('employee_id'),
  notes: text('notes').notNull().default(''),
  attemptCount: integer('attempt_count').notNull().default(1),
  requestedAt: text('requested_at').notNull(),
  lastAttemptAt: text('last_attempt_at').notNull(),
  reviewedBy: text('reviewed_by'),
  reviewedAt: text('reviewed_at'),
  payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
  updatedAt: timestamp('updated_at').defaultNow(),
});

export const paymentReminders = pgTable(
  'payment_reminders',
  {
    id: text('id').primaryKey(),
    invoiceId: text('invoice_id').notNull(),
    clientId: text('client_id').notNull(),
    dateEnvoi: text('date_envoi').notNull(),
    type: text('type').notNull(),
    statut: text('statut').notNull().default('envoyé'),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    updatedAt: timestamp('updated_at').defaultNow(),
  },
  (table) => [
    index('idx_payment_reminders_invoice_id').on(table.invoiceId),
    index('idx_payment_reminders_client_id').on(table.clientId),
    index('idx_payment_reminders_statut').on(table.statut),
  ]
);

export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    key: text('key').primaryKey(),
    scope: text('scope').notNull(),
    responseJson: jsonb('response_json').$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp('created_at').defaultNow(),
  },
  (table) => [index('idx_idempotency_keys_scope').on(table.scope)]
);

export const sessions = pgTable(
  'sessions',
  {
    tokenHash: text('token_hash').primaryKey(),
    userId: text('user_id').notNull(),
    role: text('role').notNull().default('employe'),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').defaultNow(),
  },
  (table) => [
    index('idx_sessions_user_id').on(table.userId),
    index('idx_sessions_expires_at').on(table.expiresAt),
  ]
);

export const planningItems = pgTable(
  'planning_items',
  {
    id: text('id').primaryKey(),
    titre: text('titre').notNull(),
    date: text('date').notNull(),
    employeeId: text('employee_id').notNull(),
    clientId: text('client_id').notNull().default(''),
    projectId: text('project_id').notNull().default(''),
    statut: text('statut').notNull().default('planifié'),
    priorite: text('priorite').notNull().default('normale'),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    updatedAt: timestamp('updated_at').defaultNow(),
  },
  (table) => [
    index('idx_planning_date').on(table.date),
    index('idx_planning_statut').on(table.statut),
    index('idx_planning_emp_date').on(table.employeeId, table.date),
  ]
);
