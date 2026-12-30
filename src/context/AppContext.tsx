/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { createContext, useContext, useState, useEffect, useRef } from 'react';
import {
  AccessRequest,
  AccessRequestStatus,
  AppSettings,
  AttendanceRecord,
  AuditLogEntry,
  Client,
  Contract,
  DailyReport,
  Employee,
  EmployeeHistory,
  Expense,
  ExpenseCategory,
  Invoice,
  InvoiceItem,
  Payment,
  Payroll,
  PlanningItem,
  Project,
  Quote,
  SiteVisit,
  User,
  UserRole,
  Role,
  PermissionKey,
} from '../types';
import {
  initialContracts,
  initialEmployeeHistory,
  initialEmployees,
  initialExpenseCategories,
  initialExpenses,
  initialInvoices,
  initialPayments,
  initialProjects,
  initialQuotes,
  initialSettings,
  initialUsers,
  initialAuditLogs,
  initialRoles,
} from '../data/mockData';
import {
  PayrollVariableUpdates,
  calculateInvoiceTotals,
  round2,
  sanitizeForSheet,
  validatePaymentAmount,
} from '../utils/calculations';
import {
  hasPermission,
  canDeleteRole,
  canDeleteUser,
  canDemoteSuperAdmin,
  canExecuteWorkflowAction,
  findRole,
  normalizeRoleKey,
} from '../utils/rbac';
import {
  GroupAttendanceEntry,
  upsertGroupAttendanceBatch,
} from '../utils/attendance';
import { canDeleteClientSafely } from '../utils/clientDelete';
import {
  consumeGoogleRedirectResult,
  formatFirebaseAuthError,
  logOut as firebaseLogOut,
  signInWithGoogle,
} from '../lib/firebase';
import { apiUrl } from '../lib/apiBase';

interface AppContextType {
  currentUser: User;
  isAuthenticated: boolean;
  authReady: boolean;
  needsAdminSetup: boolean;
  bootstrapAdminEmail: string;
  setupAdmin: (password: string, confirmPassword: string) => Promise<{ success: boolean; user?: User; error?: string }>;
  login: (email: string, password: string) => Promise<{ success: boolean; user?: User; error?: string }>;
  loginWithGoogle: () => Promise<{
    success: boolean;
    redirected?: boolean;
    user?: User;
    error?: string;
    status?: string;
    code?: string;
  }>;
  authNotice: { tone: 'error' | 'waitlist'; message: string } | null;
  clearAuthNotice: () => void;
  logout: () => Promise<void>;
  refreshAuthData: () => Promise<void>;
  isRefreshing: boolean;
  lastRefreshedAt: string | null;
  fetchAccessRequests: (status?: string) => Promise<{ success: boolean; data?: AccessRequest[]; error?: string }>;
  approveAccessRequest: (
    id: string,
    payload: { role: string; employee_id?: string; notes?: string }
  ) => Promise<{ success: boolean; data?: AccessRequest; user?: User; error?: string }>;
  rejectAccessRequest: (id: string, notes?: string) => Promise<{ success: boolean; data?: AccessRequest; error?: string }>;
  updateAccessRequest: (
    id: string,
    updates: {
      name?: string;
      notes?: string;
      assigned_role?: string;
      employee_id?: string;
      status?: AccessRequestStatus;
    }
  ) => Promise<{ success: boolean; data?: AccessRequest; error?: string }>;
  deleteAccessRequest: (id: string) => Promise<{ success: boolean; error?: string }>;
  exportAccessRequestsCsv: (status?: string) => Promise<{ success: boolean; csv?: string; error?: string }>;
  users: User[];
  addUser: (userData: Omit<User, 'id'>) => Promise<{ success: boolean; user?: User; error?: string }>;
  updateUser: (id: string, updates: Partial<User>) => Promise<{ success: boolean; error?: string }>;
  resetUserPassword: (id: string, password: string) => Promise<{ success: boolean; error?: string }>;
  deleteUser: (id: string) => Promise<{ success: boolean; error?: string }>;
  roles: Role[];
  addRole: (roleData: Omit<Role, 'id'>) => Promise<{ success: boolean; role?: Role; error?: string }>;
  updateRole: (id: string, updates: Partial<Role>) => Promise<{ success: boolean; error?: string }>;
  deleteRole: (id: string) => Promise<{ success: boolean; error?: string }>;
  updateRolePermissions: (roleIdOrKey: string, permissions: PermissionKey[]) => Promise<{ success: boolean; error?: string }>;
  hasUserPermission: (permission: PermissionKey) => boolean;
  cancelPack: (contractId: string, motif?: string) => Promise<{ success: boolean; error?: string }>;
  cancelExtras: (invoiceId: string, itemId?: string, motif?: string) => Promise<{ success: boolean; error?: string }>;
  settings: AppSettings;
  updateSettings: (newSettings: Partial<AppSettings>) => Promise<{ success: boolean; error?: string; settings?: AppSettings }>;
  auditLogs: AuditLogEntry[];
  fetchAuditLogs: (params?: {
    search?: string;
    table?: string;
    action?: string;
    user_id?: string;
    from?: string;
    to?: string;
    limit?: number;
    offset?: number;
  }) => Promise<{
    success: boolean;
    data: AuditLogEntry[];
    total: number;
    tables: string[];
    error?: string;
  }>;
  logAction: (action: AuditLogEntry['action'], table: string, id: string, oldVal?: unknown, newVal?: unknown) => void;

  // Employees & Payroll
  employees: Employee[];
  employeeHistory: EmployeeHistory[];
  payrolls: Payroll[];
  payrollTotals: {
    count: number;
    salaire_brut: number;
    cnss_salarie: number;
    amo: number;
    ir: number;
    net_a_payer: number;
  } | null;
  reloadEmployees: (filter?: { search?: string; statut?: string; departement?: string }) => Promise<void>;
  fetchEmployeeHistory: (employeeId: string) => Promise<{ success: boolean; data: EmployeeHistory[]; error?: string }>;
  reloadPayrolls: (filter?: { mois?: string; statut?: string; search?: string; departement?: string }) => Promise<void>;
  addEmployee: (emp: Omit<Employee, 'id'>) => Promise<{ success: boolean; employee?: Employee; error?: string }>;
  updateEmployee: (
    id: string,
    emp: Partial<Employee>,
    motif?: string
  ) => Promise<{ success: boolean; employee?: Employee; error?: string }>;
  deactivateEmployee: (id: string) => Promise<{ success: boolean; employee?: Employee; error?: string }>;
  reactivateEmployee: (id: string) => Promise<{ success: boolean; employee?: Employee; error?: string }>;
  deleteEmployee: (id: string) => Promise<{ success: boolean; error?: string }>;
  generateMonthlyPayroll: (
    monthStr: string
  ) => Promise<{ success: boolean; error?: string; created: number; updated: number; preserved: number }>;
  updatePayroll: (
    payrollId: string,
    updates: PayrollVariableUpdates
  ) => Promise<{ success: boolean; error?: string; payroll?: Payroll }>;
  validatePayroll: (payrollId: string) => Promise<{ success: boolean; error?: string }>;
  markPayrollPaid: (payrollId: string) => Promise<{ success: boolean; error?: string }>;

  // Clients, Projects, Contracts
  clients: Client[];
  clientsLoading: boolean;
  clientsError: string | null;
  reloadClients: (filter?: { search?: string; statut?: string }) => Promise<void>;
  projects: Project[];
  contracts: Contract[];
  addClient: (
    client: Omit<Client, 'id' | 'code_client'>
  ) => Promise<{ success: boolean; error?: string; client?: Client }>;
  updateClient: (
    id: string,
    client: Partial<Client>
  ) => Promise<{ success: boolean; error?: string; client?: Client }>;
  deleteClient: (id: string) => Promise<{ success: boolean; error?: string }>;
  importClients: (
    items: Omit<Client, 'id' | 'code_client'>[]
  ) => Promise<{ success: boolean; imported: number; skipped: number; clients: Client[]; error?: string }>;
  addProject: (
    proj: Omit<Project, 'id'>
  ) => Promise<{ success: boolean; error?: string; project?: Project }>;
  updateProject: (
    id: string,
    proj: Partial<Project>
  ) => Promise<{ success: boolean; error?: string; project?: Project }>;
  deleteProject: (id: string) => Promise<{ success: boolean; error?: string }>;
  addContract: (
    contract: Omit<Contract, 'id' | 'numero_contrat'>
  ) => Promise<{ success: boolean; error?: string; contract?: Contract }>;
  updateContract: (
    id: string,
    contract: Partial<Contract>
  ) => Promise<{ success: boolean; error?: string; contract?: Contract }>;
  deleteContract: (id: string) => Promise<{ success: boolean; error?: string }>;
  runRecurringMaintenanceBilling: () => Promise<{ count: number; error?: string }>;

  // Invoices, Quotes, Payments
  invoices: Invoice[];
  quotes: Quote[];
  payments: Payment[];
  createInvoice: (inv: Omit<Invoice, 'id' | 'numero' | 'statut' | 'montant_paye' | 'reste_a_payer'>) => Promise<{ success: boolean; error?: string; invoice?: Invoice }>;
  updateDraftInvoice: (id: string, inv: Partial<Invoice>) => Promise<{ success: boolean; error?: string; invoice?: Invoice }>;
  validateInvoice: (id: string) => Promise<{ success: boolean; error?: string; invoice?: Invoice }>;
  createCreditNote: (originInvoiceId: string, amount: number, motif: string) => Promise<{ success: boolean; error?: string; invoice?: Invoice }>;
  registerPayment: (payment: Omit<Payment, 'id' | 'statut'>, idempotencyKey?: string) => Promise<{ success: boolean; error?: string; payment?: Payment; invoice?: Invoice }>;
  deletePayment: (id: string) => Promise<{ success: boolean; error?: string; invoice?: Invoice }>;
  createQuote: (q: Omit<Quote, 'id' | 'numero' | 'statut'>) => Promise<{ success: boolean; error?: string; quote?: Quote }>;
  deleteQuote: (id: string) => Promise<{ success: boolean; error?: string }>;
  convertQuoteToInvoice: (quoteId: string) => Promise<{ success: boolean; error?: string; invoice?: Invoice; quote?: Quote; alreadyConverted?: boolean }>;

  // Reminders & Dashboard KPIs
  fetchReminders: (params?: { eligible?: boolean; limit?: number; offset?: number }) => Promise<{
    success: boolean;
    data: Array<{
      invoice_id: string;
      numero: string;
      client_id: string;
      client_name: string;
      client_email: string;
      client_phone: string;
      contact_nom: string;
      date_emission: string;
      date_echeance: string;
      total_ttc: number;
      reste_a_payer: number;
      days_overdue: number;
      eligible_for_reminder: boolean;
      reminders_sent_count: number;
      last_reminder_date: string | null;
    }>;
    history: Array<{
      id: string;
      invoice_id: string;
      client_id: string;
      date_envoi: string;
      type: 'email' | 'whatsapp';
      destinataire: string;
      message: string;
      statut: 'envoyé' | 'lu' | 'en attente';
    }>;
    total: number;
    error?: string;
  }>;
  logPaymentReminder: (
    payload: { invoice_id: string; type: 'email' | 'whatsapp'; destinataire?: string; message?: string },
    idempotencyKey?: string
  ) => Promise<{ success: boolean; error?: string; reminder?: any }>;
  updatePaymentReminder: (
    id: string,
    updates: { statut?: 'en attente' | 'envoyé' | 'lu'; destinataire?: string; message?: string }
  ) => Promise<{ success: boolean; error?: string; reminder?: any }>;
  deletePaymentReminder: (id: string) => Promise<{ success: boolean; error?: string }>;
  fetchDashboardKpis: (period: 'mois' | 'trimestre' | 'annee') => Promise<{
    success: boolean;
    data?: {
      period: 'mois' | 'trimestre' | 'annee';
      asOf: string;
      total_revenus_encaisses: number;
      total_revenus_periode: number;
      ca_facture: number;
      charges_totales: number;
      benefice_net: number;
      total_impayes: number;
      factures_en_retard_count: number;
      montant_retard: number;
      contrats_a_renouveler_count: number;
      active_employees_count: number;
      masse_salariale: number;
      ratio_masse_salariale: number;
      frais_en_attente: number;
      reports_today_count: number;
      missing_reports_count: number;
      top_clients: Array<{ client_id: string; raison_sociale: string; ville: string; amount: number }>;
    };
    error?: string;
  }>;

  // Expenses
  expenses: Expense[];
  expenseCategories: ExpenseCategory[];
  addExpense: (exp: Omit<Expense, 'id'>) => Promise<{ success: boolean; error?: string; expense?: Expense }>;
  validateExpense: (id: string) => Promise<{ success: boolean; error?: string; expense?: Expense }>;
  deleteExpense: (id: string) => Promise<{ success: boolean; error?: string }>;
  addExpenseCategory: (cat: Omit<ExpenseCategory, 'id'>) => Promise<{ success: boolean; error?: string; category?: ExpenseCategory }>;
  updateExpenseCategory: (id: string, updates: Partial<ExpenseCategory>) => Promise<{ success: boolean; error?: string; category?: ExpenseCategory }>;
  deleteExpenseCategory: (id: string) => Promise<{ success: boolean; error?: string }>;

  // Daily Reports, Group Attendance & Site Visits
  dailyReports: DailyReport[];
  attendanceRecords: AttendanceRecord[];
  siteVisits: SiteVisit[];
  planningItems: PlanningItem[];
  reloadPlanningItems: (filter?: { date?: string; from?: string; to?: string; employee_id?: string; statut?: string; type?: string; search?: string }) => Promise<void>;
  addPlanningItem: (item: Omit<PlanningItem, 'id'>) => Promise<{ success: boolean; error?: string; item?: PlanningItem }>;
  updatePlanningItem: (id: string, updates: Partial<PlanningItem>) => Promise<{ success: boolean; error?: string; item?: PlanningItem }>;
  deletePlanningItem: (id: string) => Promise<{ success: boolean; error?: string }>;
  reloadDailyReports: (filter?: { date?: string; from?: string; to?: string; statut?: string; search?: string; departement?: string; employee_id?: string }) => Promise<void>;
  reloadAttendance: (filter?: { date?: string; from?: string; to?: string; status?: string; search?: string; departement?: string; employee_id?: string }) => Promise<void>;
  reloadSiteVisits: (filter?: { date?: string; from?: string; to?: string; statut?: string; resultat?: string; search?: string; departement?: string; client_id?: string }) => Promise<void>;
  saveDailyReport: (
    report: Partial<DailyReport> & { employee_id: string; date: string }
  ) => Promise<{ success: boolean; report?: DailyReport; error?: string }>;
  validateDailyReport: (
    reportId: string,
    comment?: string
  ) => Promise<{ success: boolean; error?: string }>;
  markGroupAttendance: (
    entries: GroupAttendanceEntry[]
  ) => Promise<{ success: boolean; created: number; updated: number; error?: string }>;
  saveSiteVisit: (
    visit: Partial<SiteVisit> & { employee_id: string; client_id: string; date: string }
  ) => Promise<{ success: boolean; visit?: SiteVisit; error?: string }>;
  validateSiteVisit: (visitId: string) => Promise<{ success: boolean; error?: string }>;

  // Google Sheets & server persistence integration state
  sheetsSyncStatus: 'synced' | 'syncing' | 'error';
  sheetsSyncMode: 'idle' | 'webhook' | 'local_persisted' | 'error';
  sheetsSyncMessage: string | null;
  lastSheetsSync: string;
  syncWithGoogleSheets: () => Promise<void>;
  offlineQueueCount: number;
  setOfflineQueueCount: (count: number) => void;
  queryList: <T = any>(
    endpoint: string,
    params?: Record<string, string | number | undefined | null>
  ) => Promise<{
    ok: boolean;
    data: T[];
    total?: number;
    totalsOnly?: boolean;
    totals?: {
      count: number;
      salaire_brut: number;
      cnss_salarie: number;
      amo: number;
      ir: number;
      net_a_payer: number;
    };
    error?: string;
  }>;
  syncError: string | null;
  clearSyncError: () => void;
  triggerOfflineSync: () => void;
}

const AppContext = createContext<AppContextType | null>(null);

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // Load initial state; session token is kept strictly in React memory (never localStorage/sessionStorage)
  const [roles, setRoles] = useState<Role[]>(initialRoles);
  const [users, setUsers] = useState<User[]>([]);
  const [currentUser, setCurrentUser] = useState<User>({
    id: '',
    employee_id: '',
    email: '',
    name: '',
    role: 'employe',
    active: false,
    failed_attempts: 0,
  });
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [authReady, setAuthReady] = useState(false);
  const [needsAdminSetup, setNeedsAdminSetup] = useState(false);
  const [bootstrapAdminEmail, setBootstrapAdminEmail] = useState('superadmin@devnapp.ma');
  const [settings, setSettings] = useState<AppSettings>(initialSettings);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);

  const [employees, setEmployees] = useState<Employee[]>([]);
  const [employeeHistory, setEmployeeHistory] = useState<EmployeeHistory[]>([]);
  const [payrolls, setPayrolls] = useState<Payroll[]>([]);
  const [payrollTotals, setPayrollTotals] = useState<{
    count: number;
    salaire_brut: number;
    cnss_salarie: number;
    amo: number;
    ir: number;
    net_a_payer: number;
  } | null>(null);

  const [clients, setClients] = useState<Client[]>([]);
  const [clientsLoading, setClientsLoading] = useState<boolean>(false);
  const [clientsError, setClientsError] = useState<string | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [contracts, setContracts] = useState<Contract[]>([]);

  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [quotes, setQuotes] = useState<Quote[]>([]);
  const [payments, setPayments] = useState<Payment[]>([]);

  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [expenseCategories, setExpenseCategories] = useState<ExpenseCategory[]>([]);

  const [dailyReports, setDailyReports] = useState<DailyReport[]>([]);
  const [attendanceRecords, setAttendanceRecords] = useState<AttendanceRecord[]>([]);
  const [siteVisits, setSiteVisits] = useState<SiteVisit[]>([]);
  const [planningItems, setPlanningItems] = useState<PlanningItem[]>([]);

  const [sheetsSyncStatus, setSheetsSyncStatus] = useState<'synced' | 'syncing' | 'error'>('synced');
  const [sheetsSyncMode, setSheetsSyncMode] = useState<'idle' | 'webhook' | 'local_persisted' | 'error'>('idle');
  const [sheetsSyncMessage, setSheetsSyncMessage] = useState<string | null>(null);
  const [lastSheetsSync, setLastSheetsSync] = useState<string>('Aujourd\'hui à ' + new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }));
  const [offlineQueueCount, setOfflineQueueCount] = useState<number>(0);
  const [isHydrated, setIsHydrated] = useState<boolean>(false);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [lastRefreshedAt, setLastRefreshedAt] = useState<string | null>(null);
  const [authNotice, setAuthNotice] = useState<{ tone: 'error' | 'waitlist'; message: string } | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const clearSyncError = () => setSyncError(null);
  const skipNextSyncRef = useRef<boolean>(true);
  const refreshInFlightRef = useRef<boolean>(false);
  const lastRefreshTimeRef = useRef<number>(0);
  const pendingSyncWriteRef = useRef<boolean>(false);

  // Counters for atomic sequential numbering (Section 4.18)
  const [counters, setCounters] = useState({
    invoice: 4,
    quote: 1,
    creditNote: 0,
    contract: 3,
  });

  const logAction = (action: AuditLogEntry['action'], table: string, id: string, oldVal?: unknown, newVal?: unknown) => {
    const entry: AuditLogEntry = {
      id: `LOG-${Date.now().toString().slice(-6)}`,
      horodatage: new Date().toISOString().replace('T', ' ').slice(0, 19),
      user_id: currentUser.id,
      user_name: currentUser.name,
      action,
      table,
      enregistrement_id: id,
      ancien: oldVal ? (oldVal as Record<string, unknown>) : null,
      nouveau: newVal ? (newVal as Record<string, unknown>) : null,
      ip: '196.200.150.' + (Math.floor(Math.random() * 20) + 10),
    };
    setAuditLogs((prev) => [entry, ...prev]);
  };

  // --- API Helper (attaches in-memory Bearer token) ---
  const apiRequest = async <T = any>(
    url: string,
    options: RequestInit = {},
    tokenOverride?: string | null
  ): Promise<{ ok: boolean; status: number; data: T & { success?: boolean; error?: string } }> => {
    const token = tokenOverride !== undefined ? tokenOverride : sessionToken;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...((options.headers as Record<string, string>) || {}),
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const response = await fetch(apiUrl(url), { ...options, headers });
    let data: any = {};
    try {
      data = await response.json();
    } catch {
      data = {};
    }
    if (response.status === 401 && token) {
      // Session expired or revoked server-side
      setSessionToken(null);
      setIsAuthenticated(false);
      setUsers([]);
    }
    return { ok: response.ok, status: response.status, data };
  };

  const loadAuthorizedData = async (token: string, roleKey: UserRole, loadedRoles: Role[]) => {
    const rolesRes = await apiRequest<{ data?: Role[] }>('/api/roles', { method: 'GET' }, token);
    const activeRoles = rolesRes.ok && Array.isArray(rolesRes.data.data) ? rolesRes.data.data : loadedRoles;
    if (rolesRes.ok && Array.isArray(rolesRes.data.data)) {
      setRoles(rolesRes.data.data);
    }

    const canListUsers =
      hasPermission(roleKey, 'manage_users', activeRoles) ||
      hasPermission(roleKey, 'manage_roles', activeRoles);
    if (canListUsers) {
      const usersRes = await apiRequest<{ data?: User[] }>('/api/users', { method: 'GET' }, token);
      if (usersRes.ok && Array.isArray(usersRes.data.data)) {
        setUsers(usersRes.data.data);
      }
    } else {
      setUsers([]);
    }
    const bootstrapRes = await apiRequest<{ data?: any; updatedAt?: string }>(
      '/api/erp/bootstrap',
      { method: 'GET' },
      token
    );
    if (bootstrapRes.ok && bootstrapRes.data.data) {
      const snap = bootstrapRes.data.data;
      skipNextSyncRef.current = true;
      if (snap.settings) setSettings(snap.settings);
      setAuditLogs(Array.isArray(snap.auditLogs) ? snap.auditLogs : []);
      setEmployees(Array.isArray(snap.employees) ? snap.employees : []);
      setEmployeeHistory(Array.isArray(snap.employeeHistory) ? snap.employeeHistory : []);
      setPayrolls(Array.isArray(snap.payrolls) ? snap.payrolls : []);
      setClients(Array.isArray(snap.clients) ? snap.clients : []);
      setClientsError(null);
      setProjects(Array.isArray(snap.projects) ? snap.projects : []);
      setContracts(Array.isArray(snap.contracts) ? snap.contracts : []);
      setInvoices(Array.isArray(snap.invoices) ? snap.invoices : []);
      setQuotes(Array.isArray(snap.quotes) ? snap.quotes : []);
      setPayments(Array.isArray(snap.payments) ? snap.payments : []);
      setExpenses(Array.isArray(snap.expenses) ? snap.expenses : []);
      setExpenseCategories(Array.isArray(snap.expenseCategories) ? snap.expenseCategories : []);
      setDailyReports(Array.isArray(snap.dailyReports) ? snap.dailyReports : []);
      setAttendanceRecords(Array.isArray(snap.attendanceRecords) ? snap.attendanceRecords : []);
      setSiteVisits(Array.isArray(snap.siteVisits) ? snap.siteVisits : []);
      if (snap.counters) setCounters(snap.counters);
      setIsHydrated(true);
    }

    const canReadClients = [
      'manage_clients',
      'manage_projects',
      'manage_contracts',
      'manage_invoices',
      'manage_quotes',
      'manage_reminders',
      'manage_site_visits',
    ].some((p) => hasPermission(roleKey, p as PermissionKey, activeRoles));
    if (canReadClients) {
      setClientsLoading(true);
      setClientsError(null);
      try {
        const clientsRes = await apiRequest<{ data?: Client[] }>('/api/clients', { method: 'GET' }, token);
        if (clientsRes.ok && Array.isArray(clientsRes.data.data)) {
          setClients(clientsRes.data.data);
        } else {
          setClientsError(clientsRes.data.error || 'Impossible de charger la liste des clients.');
        }
      } catch {
        setClientsError('Erreur réseau lors du chargement des clients.');
      } finally {
        setClientsLoading(false);
      }
    } else {
      setClients([]);
      setClientsError(null);
    }

    if (hasPermission(roleKey, 'manage_planning', activeRoles)) {
      try {
        const planRes = await apiRequest<{ data?: PlanningItem[] }>('/api/planning', { method: 'GET' }, token);
        if (planRes.ok && Array.isArray(planRes.data.data)) {
          setPlanningItems(planRes.data.data);
        }
      } catch {
        // non-blocking
      }
    } else {
      setPlanningItems([]);
    }
  };

  // Debounced auto-persistence of authorized collections to /api/erp/sync
  useEffect(() => {
    if (!isAuthenticated || !isHydrated || !sessionToken) return;
    if (skipNextSyncRef.current) {
      skipNextSyncRef.current = false;
      return;
    }

    pendingSyncWriteRef.current = true;
    const timer = window.setTimeout(async () => {
      const payload: Record<string, unknown> = {};
      const can = (perm: PermissionKey) => hasPermission(currentUser.role, perm, roles);

      // Note: settings, employees, employeeHistory, clients, projects, contracts, payrolls,
      // invoices, quotes, payments, expenses, counters, dailyReports, attendanceRecords,
      // and siteVisits now persist directly via dedicated REST endpoints.
      if (can('manage_expenses')) {
        payload.expenseCategories = expenseCategories;
      }

      if (Object.keys(payload).length === 0) {
        pendingSyncWriteRef.current = false;
        return;
      }
      try {
        const res = await apiRequest('/api/erp/sync', {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        if (!res.ok || !res.data?.success) {
          const msg = res.data?.error || `Échec de synchronisation serveur (HTTP ${res.status}).`;
          setSyncError(msg);
        } else {
          setSyncError(null);
        }
      } catch {
        setSyncError('Impossible de joindre le serveur pour enregistrer les modifications.');
      } finally {
        pendingSyncWriteRef.current = false;
      }
    }, 350);

    return () => {
      window.clearTimeout(timer);
      pendingSyncWriteRef.current = false;
    };
  }, [
    isAuthenticated,
    isHydrated,
    sessionToken,
    currentUser.role,
    roles,
    expenseCategories,
  ]);

  const clearAuthNotice = () => setAuthNotice(null);

  const exchangeFirebaseIdToken = async (
    idToken: string
  ): Promise<{ success: boolean; user?: User; error?: string; status?: string }> => {
    const res = await apiRequest<{ token?: string; user?: User; status?: string }>(
      '/api/auth/firebase',
      {
        method: 'POST',
        body: JSON.stringify({ idToken }),
      },
      null
    );
    if (!res.ok || !res.data.success || !res.data.token || !res.data.user) {
      // Clear Firebase client session so next Google attempt prompts account selection cleanly
      try {
        await firebaseLogOut();
      } catch {
        // ignore signOut failure
      }
      const status = res.data.status;
      const error = res.data.error || 'Authentification Google refusée.';
      return { success: false, status, error };
    }
    const token = res.data.token;
    const authedUser = res.data.user;
    setAuthNotice(null);
    setSessionToken(token);
    setCurrentUser(authedUser);
    setIsAuthenticated(true);
    setNeedsAdminSetup(false);
    await loadAuthorizedData(token, authedUser.role, roles);
    logAction('connexion', 'Users', authedUser.id, null, { role: authedUser.role, provider: 'google' });
    return { success: true, user: authedUser };
  };

  // Check bootstrap status and complete any pending Google redirect sign-in on mount
  useEffect(() => {
    let active = true;
    const checkBootstrapAndRedirect = async () => {
      try {
        const res = await fetch(apiUrl('/api/auth/bootstrap-status'));
        if (res.ok) {
          const data = await res.json();
          if (active) {
            setNeedsAdminSetup(Boolean(data.needsSetup));
            if (data.adminEmail) setBootstrapAdminEmail(data.adminEmail);
          }
        }
      } catch {
        // Keep login screen ready if offline
      }

      try {
        const redirectCred = await consumeGoogleRedirectResult();
        if (active && redirectCred?.user) {
          const idToken = await redirectCred.user.getIdToken();
          const result = await exchangeFirebaseIdToken(idToken);
          if (active && !result.success) {
            setAuthNotice({
              tone: result.status === 'waitlist_pending' ? 'waitlist' : 'error',
              message: result.error || 'Authentification Google refusée.',
            });
          }
        }
      } catch (err) {
        if (active) {
          setAuthNotice({
            tone: 'error',
            message: formatFirebaseAuthError(err),
          });
        }
      } finally {
        if (active) setAuthReady(true);
      }
    };
    void checkBootstrapAndRedirect();
    return () => {
      active = false;
    };
  }, []);

  const refreshAuthData = async () => {
    if (!sessionToken || !isAuthenticated) return;
    if (refreshInFlightRef.current) return;
    refreshInFlightRef.current = true;
    setIsRefreshing(true);
    try {
      await loadAuthorizedData(sessionToken, currentUser.role, roles);
      lastRefreshTimeRef.current = Date.now();
      setLastRefreshedAt(new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
    } catch {
      // Keep current screen usable if phone briefly loses network
    } finally {
      refreshInFlightRef.current = false;
      setIsRefreshing(false);
    }
  };

  // Automatic background refresh on mobile/desktop (visibility change, focus, online, and periodic poll)
  useEffect(() => {
    if (!isAuthenticated || !isHydrated || !sessionToken) return;

    const triggerSafeRefresh = () => {
      if (document.visibilityState !== 'visible') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      if (pendingSyncWriteRef.current) return;
      if (Date.now() - lastRefreshTimeRef.current < 2000) return;
      void refreshAuthData();
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') triggerSafeRefresh();
    };
    const handleFocus = () => triggerSafeRefresh();
    const handleOnline = () => triggerSafeRefresh();

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleFocus);
    window.addEventListener('online', handleOnline);
    const intervalId = window.setInterval(triggerSafeRefresh, 20000);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('online', handleOnline);
      window.clearInterval(intervalId);
    };
  }, [isAuthenticated, isHydrated, sessionToken, currentUser.role, roles]);

  // --- RBAC & ROLE CHECKING ---
  const hasUserPermission = (permission: PermissionKey): boolean => {
    if (!isAuthenticated) return false;
    return hasPermission(currentUser.role, permission, roles);
  };

  // First-run Super Admin setup
  const setupAdmin = async (
    password: string,
    confirmPassword: string
  ): Promise<{ success: boolean; user?: User; error?: string }> => {
    const res = await apiRequest<{ token?: string; user?: User }>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({ password, confirmPassword }),
    }, null);

    if (!res.ok || !res.data.success || !res.data.token || !res.data.user) {
      return { success: false, error: res.data.error || 'Échec de la configuration initiale.' };
    }

    const token = res.data.token;
    const authedUser = res.data.user;
    setSessionToken(token);
    setCurrentUser(authedUser);
    setIsAuthenticated(true);
    setNeedsAdminSetup(false);
    await loadAuthorizedData(token, authedUser.role, roles);
    logAction('connexion', 'Users', authedUser.id, null, { role: authedUser.role, setup: true });
    return { success: true, user: authedUser };
  };

  // Authenticate user strictly on the server
  const login = async (
    email: string,
    password: string
  ): Promise<{ success: boolean; user?: User; error?: string }> => {
    const res = await apiRequest<{ token?: string; user?: User }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }, null);

    if (!res.ok || !res.data.success || !res.data.token || !res.data.user) {
      return { success: false, error: res.data.error || 'Identifiants invalides.' };
    }

    const token = res.data.token;
    const authedUser = res.data.user;
    setSessionToken(token);
    setCurrentUser(authedUser);
    setIsAuthenticated(true);
    setNeedsAdminSetup(false);
    await loadAuthorizedData(token, authedUser.role, roles);
    logAction('connexion', 'Users', authedUser.id, null, { role: authedUser.role, email: authedUser.email });
    return { success: true, user: authedUser };
  };

  // Authenticate with Google via Firebase Auth (popup with automatic redirect fallback) and verify ID token server-side
  const loginWithGoogle = async (): Promise<{
    success: boolean;
    redirected?: boolean;
    user?: User;
    error?: string;
    status?: string;
    code?: string;
  }> => {
    try {
      const outcome = await signInWithGoogle();
      if (outcome.mode === 'redirect') {
        return { success: false, redirected: true };
      }
      const idToken = await outcome.credential.user.getIdToken();
      return await exchangeFirebaseIdToken(idToken);
    } catch (err) {
      const code = (err as { code?: string })?.code;
      return { success: false, code, error: formatFirebaseAuthError(err) };
    }
  };

  // --- GOOGLE WAITLIST (Admin & Super Admin ONLY, strictly enforced server-side) ---
  const fetchAccessRequests = async (
    status?: string
  ): Promise<{ success: boolean; data?: AccessRequest[]; error?: string }> => {
    const query = status && status !== 'all' ? `?status=${encodeURIComponent(status)}` : '';
    const res = await apiRequest<{ data?: AccessRequest[] }>(`/api/access-requests${query}`, { method: 'GET' });
    if (!res.ok || !res.data.success || !Array.isArray(res.data.data)) {
      return { success: false, error: res.data.error || 'Impossible de charger la liste d’attente.' };
    }
    return { success: true, data: res.data.data };
  };

  const approveAccessRequest = async (
    id: string,
    payload: { role: string; employee_id?: string; notes?: string }
  ): Promise<{ success: boolean; data?: AccessRequest; user?: User; error?: string }> => {
    const res = await apiRequest<{ data?: AccessRequest; user?: User }>(
      `/api/access-requests/${encodeURIComponent(id)}/approve`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
    if (!res.ok || !res.data.success || !res.data.data) {
      return { success: false, error: res.data.error || 'Impossible de valider cette demande.' };
    }
    if (res.data.user) {
      const approvedUser = res.data.user;
      setUsers((prev) => {
        const exists = prev.some((u) => u.id === approvedUser.id);
        return exists ? prev.map((u) => (u.id === approvedUser.id ? approvedUser : u)) : [approvedUser, ...prev];
      });
    }
    return { success: true, data: res.data.data, user: res.data.user };
  };

  const rejectAccessRequest = async (
    id: string,
    notes?: string
  ): Promise<{ success: boolean; data?: AccessRequest; error?: string }> => {
    const res = await apiRequest<{ data?: AccessRequest }>(
      `/api/access-requests/${encodeURIComponent(id)}/reject`,
      {
        method: 'POST',
        body: JSON.stringify({ notes: notes || '' }),
      }
    );
    if (!res.ok || !res.data.success || !res.data.data) {
      return { success: false, error: res.data.error || 'Impossible de refuser cette demande.' };
    }
    return { success: true, data: res.data.data };
  };

  const updateAccessRequest = async (
    id: string,
    updates: {
      name?: string;
      notes?: string;
      assigned_role?: string;
      employee_id?: string;
      status?: AccessRequestStatus;
    }
  ): Promise<{ success: boolean; data?: AccessRequest; error?: string }> => {
    const res = await apiRequest<{ data?: AccessRequest }>(
      `/api/access-requests/${encodeURIComponent(id)}`,
      {
        method: 'PUT',
        body: JSON.stringify(updates),
      }
    );
    if (!res.ok || !res.data.success || !res.data.data) {
      return { success: false, error: res.data.error || 'Impossible de modifier cet enregistrement.' };
    }
    return { success: true, data: res.data.data };
  };

  const deleteAccessRequest = async (id: string): Promise<{ success: boolean; error?: string }> => {
    const res = await apiRequest(`/api/access-requests/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    if (!res.ok || !res.data.success) {
      return { success: false, error: res.data.error || 'Impossible de supprimer cet enregistrement.' };
    }
    return { success: true };
  };

  const exportAccessRequestsCsv = async (
    status?: string
  ): Promise<{ success: boolean; csv?: string; error?: string }> => {
    if (!sessionToken) {
      return { success: false, error: 'Session expirée.' };
    }
    try {
      const query = status && status !== 'all' ? `?status=${encodeURIComponent(status)}` : '';
      const response = await fetch(apiUrl(`/api/access-requests/export${query}`), {
        method: 'GET',
        headers: { Authorization: `Bearer ${sessionToken}` },
      });
      if (response.status === 401) {
        setSessionToken(null);
        setIsAuthenticated(false);
        setUsers([]);
        return { success: false, error: 'Session expirée.' };
      }
      if (!response.ok) {
        let errMsg = 'Impossible d’exporter la liste d’attente.';
        try {
          const errJson = await response.json();
          if (errJson?.error) errMsg = errJson.error;
        } catch {
          // ignore non-json error body
        }
        return { success: false, error: errMsg };
      }
      const csv = await response.text();
      return { success: true, csv };
    } catch {
      return { success: false, error: 'Erreur réseau lors de l’export CSV.' };
    }
  };

  const logout = async () => {
    if (sessionToken) {
      try {
        await apiRequest('/api/auth/logout', { method: 'POST' });
      } catch {
        // Clear client memory regardless
      }
    }
    setSessionToken(null);
    setIsAuthenticated(false);
    setIsHydrated(false);
    skipNextSyncRef.current = true;
    setUsers([]);
    setCurrentUser({
      id: '',
      employee_id: '',
      email: '',
      name: '',
      role: 'employe',
      active: false,
      failed_attempts: 0,
    });
  };

  // --- USER CRUD (backed by /api/users) ---
  const addUser = async (userData: Omit<User, 'id'>): Promise<{ success: boolean; user?: User; error?: string }> => {
    const res = await apiRequest<{ data?: User }>('/api/users', {
      method: 'POST',
      body: JSON.stringify(userData),
    });
    if (!res.ok || !res.data.success || !res.data.data) {
      return { success: false, error: res.data.error || 'Impossible de créer cet utilisateur.' };
    }
    const created = res.data.data;
    setUsers((prev) => [...prev, created]);
    logAction('créer', 'Users', created.id, null, { id: created.id, name: created.name, role: created.role });
    return { success: true, user: created };
  };

  const updateUser = async (id: string, updates: Partial<User>): Promise<{ success: boolean; error?: string }> => {
    const target = users.find((u) => u.id === id);
    const res = await apiRequest<{ data?: User }>(`/api/users/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(updates),
    });
    if (!res.ok || !res.data.success || !res.data.data) {
      return { success: false, error: res.data.error || 'Impossible de modifier cet utilisateur.' };
    }
    const updatedUser = res.data.data;
    setUsers((prev) => prev.map((u) => (u.id === id ? updatedUser : u)));
    if (currentUser.id === id) {
      setCurrentUser(updatedUser);
    }
    logAction('modifier', 'Users', id, target ? { role: target.role, active: target.active } : null, {
      role: updatedUser.role,
      active: updatedUser.active,
    });
    return { success: true };
  };

  const resetUserPassword = async (id: string, password: string): Promise<{ success: boolean; error?: string }> => {
    const res = await apiRequest<{ data?: User }>(`/api/users/${encodeURIComponent(id)}/reset-password`, {
      method: 'POST',
      body: JSON.stringify({ password }),
    });
    if (!res.ok || !res.data.success || !res.data.data) {
      return { success: false, error: res.data.error || 'Impossible de réinitialiser le mot de passe.' };
    }
    const updatedUser = res.data.data;
    setUsers((prev) => prev.map((u) => (u.id === id ? updatedUser : u)));
    logAction('modifier', 'Users', id, null, { must_change_password: true });
    return { success: true };
  };

  const deleteUser = async (id: string): Promise<{ success: boolean; error?: string }> => {
    const target = users.find((u) => u.id === id);
    const res = await apiRequest(`/api/users/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!res.ok || !res.data.success) {
      return { success: false, error: res.data.error || 'Impossible de supprimer cet utilisateur.' };
    }
    setUsers((prev) => prev.filter((u) => u.id !== id));
    logAction('supprimer', 'Users', id, target ? { id: target.id, email: target.email } : null, null);
    return { success: true };
  };

  // --- ROLE CRUD (backed by /api/roles) ---
  const addRole = async (roleData: Omit<Role, 'id'>): Promise<{ success: boolean; role?: Role; error?: string }> => {
    const res = await apiRequest<{ data?: Role }>('/api/roles', {
      method: 'POST',
      body: JSON.stringify(roleData),
    });
    if (!res.ok || !res.data.success || !res.data.data) {
      return { success: false, error: res.data.error || 'Impossible de créer ce rôle.' };
    }
    const created = res.data.data;
    setRoles((prev) => [...prev, created]);
    logAction('créer', 'Roles', created.id, null, created);
    return { success: true, role: created };
  };

  const updateRole = async (id: string, updates: Partial<Role>): Promise<{ success: boolean; error?: string }> => {
    const target = roles.find((r) => r.id === id);
    const res = await apiRequest<{ data?: Role }>(`/api/roles/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(updates),
    });
    if (!res.ok || !res.data.success || !res.data.data) {
      return { success: false, error: res.data.error || 'Impossible de modifier ce rôle.' };
    }
    const updatedRole = res.data.data;
    setRoles((prev) => prev.map((r) => (r.id === id ? updatedRole : r)));
    logAction('modifier', 'Roles', id, target, updatedRole);
    return { success: true };
  };

  const deleteRole = async (id: string): Promise<{ success: boolean; error?: string }> => {
    const target = roles.find((r) => r.id === id);
    const res = await apiRequest(`/api/roles/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!res.ok || !res.data.success) {
      return { success: false, error: res.data.error || 'Impossible de supprimer ce rôle.' };
    }
    setRoles((prev) => prev.filter((r) => r.id !== id));
    logAction('supprimer', 'Roles', id, target, null);
    return { success: true };
  };

  const updateRolePermissions = async (
    roleIdOrKey: string,
    permissions: PermissionKey[]
  ): Promise<{ success: boolean; error?: string }> => {
    const target = findRole(roleIdOrKey, roles);
    if (!target) {
      return { success: false, error: 'Rôle introuvable.' };
    }
    const res = await apiRequest<{ data?: Role }>(
      `/api/roles/${encodeURIComponent(target.id)}/permissions`,
      {
        method: 'PUT',
        body: JSON.stringify({ permissions }),
      }
    );
    if (!res.ok || !res.data.success || !res.data.data) {
      return { success: false, error: res.data.error || 'Impossible de mettre à jour les permissions.' };
    }
    const updatedRole = res.data.data;
    setRoles((prev) => prev.map((r) => (r.id === updatedRole.id ? updatedRole : r)));
    logAction('modifier', 'Roles_Permissions', target.id, target.permissions, updatedRole.permissions);
    return { success: true };
  };

  // --- WORKFLOW ACTIONS (verified server-side before updating state) ---
  const cancelPack = async (contractId: string, motif?: string): Promise<{ success: boolean; error?: string }> => {
    const res = await apiRequest('/api/actions/cancel-pack', {
      method: 'POST',
      body: JSON.stringify({ contractId, motif }),
    });
    if (!res.ok || !res.data.success) {
      return {
        success: false,
        error: res.data.error || 'Action refusée : vous ne disposez pas de la permission requise.',
      };
    }

    const targetContract = contracts.find((c) => c.id === contractId);
    if (!targetContract) {
      return { success: false, error: 'Contrat introuvable.' };
    }

    setContracts((prev) =>
      prev.map((c) => (c.id === contractId ? { ...c, statut: 'résilié' } : c))
    );

    logAction('modifier', 'Contracts', contractId, { statut: targetContract.statut }, {
      statut: 'résilié',
      motif: motif || 'Annulation du pack demandée',
    });

    return { success: true };
  };

  const cancelExtras = async (
    invoiceId: string,
    itemId?: string,
    motif?: string
  ): Promise<{ success: boolean; error?: string }> => {
    const res = await apiRequest('/api/actions/cancel-extras', {
      method: 'POST',
      body: JSON.stringify({ invoiceId, extraId: itemId, motif }),
    });
    if (!res.ok || !res.data.success) {
      return {
        success: false,
        error: res.data.error || 'Action refusée : vous ne disposez pas de la permission requise.',
      };
    }

    const invoice = invoices.find((inv) => inv.id === invoiceId);
    if (!invoice) {
      return { success: false, error: 'Facture introuvable.' };
    }

    if (itemId && invoice.items) {
      const remainingItems = invoice.items.filter((item) => item.id !== itemId);
      const totals = calculateInvoiceTotals(remainingItems, invoice.remise, invoice.taux_tva);
      setInvoices((prev) =>
        prev.map((inv) =>
          inv.id === invoiceId
            ? {
                ...inv,
                items: remainingItems,
                total_ht: totals.totalHt,
                montant_tva: totals.montantTva,
                total_ttc: totals.totalTtc,
                reste_a_payer: Math.max(0, totals.totalTtc - inv.montant_paye),
              }
            : inv
        )
      );
    }

    logAction('modifier', 'Invoices_Extras', invoiceId, null, {
      extra_id: itemId,
      motif: motif || 'Extras cancellation workflow',
    });

    return { success: true };
  };

  const updateSettings = async (
    newSettings: Partial<AppSettings>
  ): Promise<{ success: boolean; error?: string; settings?: AppSettings }> => {
    const res = await apiRequest<{ data?: AppSettings }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(newSettings),
    });
    if (!res.ok || !res.data.success || !res.data.data) {
      const msg = res.data.error || 'Impossible d’enregistrer les paramètres.';
      setSyncError(msg);
      return { success: false, error: msg };
    }
    const saved = res.data.data;
    setSettings(saved);
    return { success: true, settings: saved };
  };

  const fetchAuditLogs = async (params?: {
    search?: string;
    table?: string;
    action?: string;
    user_id?: string;
    from?: string;
    to?: string;
    limit?: number;
    offset?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.search?.trim()) qs.set('search', params.search.trim());
    if (params?.table && params.table !== 'all') qs.set('table', params.table);
    if (params?.action && params.action !== 'all') qs.set('action', params.action);
    if (params?.user_id && params.user_id !== 'all') qs.set('user_id', params.user_id);
    if (params?.from) qs.set('from', params.from);
    if (params?.to) qs.set('to', params.to);
    if (typeof params?.limit === 'number') qs.set('limit', String(params.limit));
    if (typeof params?.offset === 'number') qs.set('offset', String(params.offset));
    const queryStr = qs.toString();
    const res = await apiRequest<{ data?: AuditLogEntry[]; total?: number; tables?: string[] }>(
      `/api/audit-logs${queryStr ? `?${queryStr}` : ''}`,
      { method: 'GET' }
    );
    if (!res.ok || !res.data.success) {
      const msg = res.data.error || 'Impossible de charger le journal d’audit.';
      setSyncError(msg);
      return { success: false, data: [], total: 0, tables: [], error: msg };
    }
    const rows = Array.isArray(res.data.data) ? res.data.data : [];
    return {
      success: true,
      data: rows,
      total: Number(res.data.total ?? rows.length),
      tables: Array.isArray(res.data.tables) ? res.data.tables : [],
    };
  };

  // Employees & Payroll (backed directly by /api/employees REST endpoints)
  const addEmployee = async (
    empData: Omit<Employee, 'id'>
  ): Promise<{ success: boolean; employee?: Employee; error?: string }> => {
    const res = await apiRequest<{ data?: Employee }>('/api/employees', {
      method: 'POST',
      body: JSON.stringify({
        ...empData,
        nom: sanitizeForSheet(empData.nom.trim()),
        prenom: sanitizeForSheet(empData.prenom.trim()),
        email: (empData.email || '').trim().toLowerCase(),
        telephone: (empData.telephone || '').trim(),
      }),
    });
    if (!res.ok || !res.data.success || !res.data.data) {
      return { success: false, error: res.data.error || 'Impossible de créer cet employé.' };
    }
    const created = res.data.data;
    setEmployees((prev) => [...prev, created]);
    return { success: true, employee: created };
  };

  const updateEmployee = async (
    id: string,
    empUpdates: Partial<Employee>,
    motif?: string
  ): Promise<{ success: boolean; employee?: Employee; error?: string }> => {
    const res = await apiRequest<{ data?: Employee; historyEntry?: EmployeeHistory | null }>(
      `/api/employees/${encodeURIComponent(id)}`,
      {
        method: 'PUT',
        body: JSON.stringify({
          ...empUpdates,
          ...(motif !== undefined ? { motif } : {}),
        }),
      }
    );
    if (!res.ok || !res.data.success || !res.data.data) {
      return { success: false, error: res.data.error || 'Impossible de modifier cet employé.' };
    }
    const updated = res.data.data;
    setEmployees((prev) => prev.map((e) => (e.id === id ? updated : e)));
    if (res.data.historyEntry) {
      const entry = res.data.historyEntry;
      setEmployeeHistory((prev) => [entry, ...prev]);
    }
    return { success: true, employee: updated };
  };

  const deactivateEmployee = async (
    id: string
  ): Promise<{ success: boolean; employee?: Employee; error?: string }> => {
    return updateEmployee(id, { statut: 'suspendu' }, 'Suspension / désactivation du salarié');
  };

  const reactivateEmployee = async (
    id: string
  ): Promise<{ success: boolean; employee?: Employee; error?: string }> => {
    return updateEmployee(id, { statut: 'actif' }, 'Réactivation du salarié');
  };

  const deleteEmployee = async (id: string): Promise<{ success: boolean; error?: string }> => {
    const res = await apiRequest(`/api/employees/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    if (!res.ok || !res.data.success) {
      return { success: false, error: res.data.error || 'Impossible de supprimer cet employé.' };
    }
    setEmployees((prev) => prev.filter((e) => e.id !== id));
    return { success: true };
  };

  const reloadEmployees = async (filter?: {
    search?: string;
    statut?: string;
    departement?: string;
  }): Promise<void> => {
    if (!sessionToken) return;
    const params = new URLSearchParams();
    if (filter?.search?.trim()) params.set('search', filter.search.trim());
    if (filter?.statut && filter.statut !== 'all') params.set('statut', filter.statut);
    if (filter?.departement && filter.departement !== 'all') params.set('departement', filter.departement);
    const qs = params.toString();
    const res = await apiRequest<{ data?: Employee[] }>(
      `/api/employees${qs ? `?${qs}` : ''}`,
      { method: 'GET' }
    );
    if (res.ok && Array.isArray(res.data.data)) {
      setEmployees(res.data.data);
    } else if (!res.ok) {
      setSyncError(res.data.error || 'Impossible de charger les employés.');
    }
  };

  const fetchEmployeeHistory = async (
    employeeId: string
  ): Promise<{ success: boolean; data: EmployeeHistory[]; error?: string }> => {
    const res = await apiRequest<{ data?: EmployeeHistory[] }>(
      `/api/employees/${encodeURIComponent(employeeId)}/history`,
      { method: 'GET' }
    );
    if (!res.ok || !res.data.success) {
      return {
        success: false,
        data: [],
        error: res.data.error || 'Impossible de charger l’historique de cet employé.',
      };
    }
    return { success: true, data: Array.isArray(res.data.data) ? res.data.data : [] };
  };

  const reloadPayrolls = async (filter?: {
    mois?: string;
    statut?: string;
    search?: string;
    departement?: string;
  }): Promise<void> => {
    if (!sessionToken) return;
    const params = new URLSearchParams();
    if (filter?.mois && filter.mois !== 'all') params.set('mois', filter.mois);
    if (filter?.statut && filter.statut !== 'all') params.set('statut', filter.statut);
    if (filter?.departement && filter.departement !== 'all') params.set('departement', filter.departement);
    if (filter?.search?.trim()) params.set('search', filter.search.trim());
    const qs = params.toString();
    const res = await apiRequest<{
      data?: Payroll[];
      totals?: {
        count: number;
        salaire_brut: number;
        cnss_salarie: number;
        amo: number;
        ir: number;
        net_a_payer: number;
      };
    }>(`/api/payrolls${qs ? `?${qs}` : ''}`, { method: 'GET' });
    if (res.ok && Array.isArray(res.data.data)) {
      setPayrolls(res.data.data);
      if (res.data.totals) setPayrollTotals(res.data.totals);
    } else if (!res.ok) {
      setSyncError(res.data.error || 'Impossible de charger la paie.');
    }
  };

  const generateMonthlyPayroll = async (monthStr: string) => {
    const res = await apiRequest<{
      data?: Payroll[];
      summary?: { created: number; updated: number; preserved: number };
    }>('/api/payrolls/generate', {
      method: 'POST',
      body: JSON.stringify({ mois: monthStr }),
    });
    if (!res.ok || !res.data.success) {
      const msg = res.data.error || 'Échec de génération de la paie.';
      setSyncError(msg);
      return { success: false, error: msg, created: 0, updated: 0, preserved: 0 };
    }
    const generated = Array.isArray(res.data.data) ? res.data.data : [];
    setPayrolls((prev) => [
      ...generated,
      ...prev.filter((p) => p.mois !== monthStr),
    ]);
    const summary = res.data.summary || { created: 0, updated: 0, preserved: 0 };
    return { success: true, ...summary };
  };

  const updatePayroll = async (payrollId: string, updates: PayrollVariableUpdates) => {
    const res = await apiRequest<{ data?: Payroll }>(`/api/payrolls/${encodeURIComponent(payrollId)}`, {
      method: 'PUT',
      body: JSON.stringify(updates),
    });
    if (!res.ok || !res.data.success || !res.data.data) {
      const msg = res.data.error || 'Échec de mise à jour du bulletin.';
      setSyncError(msg);
      return { success: false, error: msg };
    }
    const updatedPayroll = res.data.data;
    setPayrolls((prev) => prev.map((p) => (p.id === payrollId ? updatedPayroll : p)));
    return { success: true, payroll: updatedPayroll };
  };

  const validatePayroll = async (payrollId: string) => {
    const res = await apiRequest<{ data?: Payroll; expense?: Expense | null }>(
      `/api/payrolls/${encodeURIComponent(payrollId)}`,
      {
        method: 'PUT',
        body: JSON.stringify({ statut: 'validée' }),
      }
    );
    if (!res.ok || !res.data.success || !res.data.data) {
      const msg = res.data.error || 'Échec de validation du bulletin.';
      setSyncError(msg);
      return { success: false, error: msg };
    }
    const updated = res.data.data;
    setPayrolls((prev) => prev.map((p) => (p.id === payrollId ? updated : p)));
    if (res.data.expense) {
      const autoExp = res.data.expense;
      setExpenses((prev) => [autoExp, ...prev.filter((e) => e.id !== autoExp.id)]);
    }
    return { success: true };
  };

  const markPayrollPaid = async (payrollId: string) => {
    const res = await apiRequest<{ data?: Payroll }>(
      `/api/payrolls/${encodeURIComponent(payrollId)}`,
      {
        method: 'PUT',
        body: JSON.stringify({
          statut: 'payée',
          date_paiement: new Date().toISOString().split('T')[0],
        }),
      }
    );
    if (!res.ok || !res.data.success || !res.data.data) {
      const msg = res.data.error || 'Échec du marquage en payé.';
      setSyncError(msg);
      return { success: false, error: msg };
    }
    const updated = res.data.data;
    setPayrolls((prev) => prev.map((p) => (p.id === payrollId ? updated : p)));
    return { success: true };
  };

  const scheduleSafeRefresh = () => {
    if (!pendingSyncWriteRef.current) {
      void refreshAuthData();
    }
  };

  const queryList = async <T = any>(
    endpoint: string,
    params?: Record<string, string | number | undefined | null>
  ): Promise<{
    ok: boolean;
    data: T[];
    total?: number;
    totalsOnly?: boolean;
    totals?: {
      count: number;
      salaire_brut: number;
      cnss_salarie: number;
      amo: number;
      ir: number;
      net_a_payer: number;
    };
    error?: string;
  }> => {
    if (!sessionToken) return { ok: false, data: [] };
    const sp = new URLSearchParams();
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        if (v === undefined || v === null) continue;
        const s = String(v).trim();
        if (!s || s === 'all') continue;
        sp.set(k, s);
      }
    }
    const qs = sp.toString();
    const res = await apiRequest<{
      data?: T[];
      total?: number;
      totalsOnly?: boolean;
      totals?: {
        count: number;
        salaire_brut: number;
        cnss_salarie: number;
        amo: number;
        ir: number;
        net_a_payer: number;
      };
    }>(`${endpoint}${qs ? `?${qs}` : ''}`, { method: 'GET' });
    if (!res.ok) {
      return {
        ok: false,
        data: [],
        error: res.data.error || 'Erreur lors du chargement des données.',
      };
    }
    return {
      ok: true,
      data: Array.isArray(res.data.data) ? res.data.data : [],
      total: res.data.total,
      totalsOnly: res.data.totalsOnly,
      totals: res.data.totals,
    };
  };

  const reloadClients = async (filter?: { search?: string; statut?: string }): Promise<void> => {
    if (!sessionToken) return;
    setClientsLoading(true);
    setClientsError(null);
    try {
      const params = new URLSearchParams();
      if (filter?.search?.trim()) params.set('search', filter.search.trim());
      if (filter?.statut && filter.statut !== 'all') params.set('statut', filter.statut);
      const qs = params.toString();
      const res = await apiRequest<{ data?: Client[] }>(
        `/api/clients${qs ? `?${qs}` : ''}`,
        { method: 'GET' }
      );
      if (res.ok && Array.isArray(res.data.data)) {
        setClients(res.data.data);
      } else {
        setClientsError(res.data.error || 'Impossible de charger la liste des clients.');
      }
    } catch {
      setClientsError('Erreur réseau lors du chargement des clients.');
    } finally {
      setClientsLoading(false);
    }
  };

  // Clients, Projects, Contracts (backed directly by REST endpoints with server-side audit logs & dependency guards)
  const addClient = async (
    clientData: Omit<Client, 'id' | 'code_client'>
  ): Promise<{ success: boolean; error?: string; client?: Client }> => {
    const res = await apiRequest<{ data?: Client }>('/api/clients', {
      method: 'POST',
      body: JSON.stringify({
        ...clientData,
        raison_sociale: clientData.raison_sociale.trim(),
        ice: (clientData.ice || '').trim(),
        email: (clientData.email || '').trim().toLowerCase(),
        telephone: (clientData.telephone || '').trim(),
      }),
    });
    if (!res.ok || !res.data.success || !res.data.data) {
      return { success: false, error: res.data.error || 'Impossible de créer ce client.' };
    }
    const created = res.data.data;
    await reloadClients();
    scheduleSafeRefresh();
    return { success: true, client: created };
  };

  const updateClient = async (
    id: string,
    clientUpdates: Partial<Client>
  ): Promise<{ success: boolean; error?: string; client?: Client }> => {
    const res = await apiRequest<{ data?: Client }>(`/api/clients/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(clientUpdates),
    });
    if (!res.ok || !res.data.success || !res.data.data) {
      return { success: false, error: res.data.error || 'Impossible de modifier ce client.' };
    }
    const updated = res.data.data;
    await reloadClients();
    scheduleSafeRefresh();
    return { success: true, client: updated };
  };

  const deleteClient = async (id: string): Promise<{ success: boolean; error?: string }> => {
    const res = await apiRequest(`/api/clients/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    if (!res.ok || !res.data.success) {
      return { success: false, error: res.data.error || 'Impossible de supprimer ce client.' };
    }
    await reloadClients();
    scheduleSafeRefresh();
    return { success: true };
  };

  const importClients = async (
    items: Omit<Client, 'id' | 'code_client'>[]
  ): Promise<{ success: boolean; imported: number; skipped: number; clients: Client[]; error?: string }> => {
    const res = await apiRequest<{ imported?: number; skipped?: number; data?: Client[] }>(
      '/api/clients/import',
      {
        method: 'POST',
        body: JSON.stringify({ items }),
      }
    );
    if (!res.ok || !res.data.success) {
      return {
        success: false,
        imported: 0,
        skipped: 0,
        clients: [],
        error: res.data.error || "Impossible d'importer les clients.",
      };
    }
    const created = Array.isArray(res.data.data) ? res.data.data : [];
    if (created.length > 0) {
      await reloadClients();
      scheduleSafeRefresh();
    }
    return {
      success: true,
      imported: Number(res.data.imported ?? created.length),
      skipped: Number(res.data.skipped ?? 0),
      clients: created,
    };
  };

  const addProject = async (
    projData: Omit<Project, 'id'>
  ): Promise<{ success: boolean; error?: string; project?: Project }> => {
    const res = await apiRequest<{ data?: Project }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify(projData),
    });
    if (!res.ok || !res.data.success || !res.data.data) {
      return { success: false, error: res.data.error || 'Impossible de créer ce projet.' };
    }
    const created = res.data.data;
    setProjects((prev) => [created, ...prev]);
    scheduleSafeRefresh();
    return { success: true, project: created };
  };

  const updateProject = async (
    id: string,
    projUpdates: Partial<Project>
  ): Promise<{ success: boolean; error?: string; project?: Project }> => {
    const res = await apiRequest<{ data?: Project }>(`/api/projects/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(projUpdates),
    });
    if (!res.ok || !res.data.success || !res.data.data) {
      return { success: false, error: res.data.error || 'Impossible de modifier ce projet.' };
    }
    const updated = res.data.data;
    setProjects((prev) => prev.map((p) => (p.id === id ? updated : p)));
    scheduleSafeRefresh();
    return { success: true, project: updated };
  };

  const deleteProject = async (id: string): Promise<{ success: boolean; error?: string }> => {
    const res = await apiRequest(`/api/projects/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    if (!res.ok || !res.data.success) {
      return { success: false, error: res.data.error || 'Impossible de supprimer ce projet.' };
    }
    setProjects((prev) => prev.filter((p) => p.id !== id));
    scheduleSafeRefresh();
    return { success: true };
  };

  const addContract = async (
    contractData: Omit<Contract, 'id' | 'numero_contrat'>
  ): Promise<{ success: boolean; error?: string; contract?: Contract }> => {
    const res = await apiRequest<{ data?: Contract; counters?: typeof counters }>('/api/contracts', {
      method: 'POST',
      body: JSON.stringify(contractData),
    });
    if (!res.ok || !res.data.success || !res.data.data) {
      return { success: false, error: res.data.error || 'Impossible de créer ce contrat.' };
    }
    const created = res.data.data;
    setContracts((prev) => [created, ...prev]);
    if (res.data.counters) setCounters(res.data.counters);
    scheduleSafeRefresh();
    return { success: true, contract: created };
  };

  const patchContractInternal = async (
    id: string,
    contractUpdates: Partial<Contract>,
    refreshAfter: boolean
  ): Promise<{ success: boolean; error?: string; contract?: Contract }> => {
    const res = await apiRequest<{ data?: Contract }>(`/api/contracts/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(contractUpdates),
    });
    if (!res.ok || !res.data.success || !res.data.data) {
      return { success: false, error: res.data.error || 'Impossible de modifier ce contrat.' };
    }
    const updated = res.data.data;
    setContracts((prev) => prev.map((c) => (c.id === id ? updated : c)));
    if (refreshAfter) {
      scheduleSafeRefresh();
    }
    return { success: true, contract: updated };
  };

  const updateContract = (id: string, contractUpdates: Partial<Contract>) =>
    patchContractInternal(id, contractUpdates, true);

  const deleteContract = async (id: string): Promise<{ success: boolean; error?: string }> => {
    const res = await apiRequest(`/api/contracts/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    if (!res.ok || !res.data.success) {
      return { success: false, error: res.data.error || 'Impossible de supprimer ce contrat.' };
    }
    setContracts((prev) => prev.filter((c) => c.id !== id));
    scheduleSafeRefresh();
    return { success: true };
  };

  const runRecurringMaintenanceBilling = async (): Promise<{ count: number; error?: string }> => {
    // CL-6: Facturation récurrente exécutée et idempotente côté serveur
    const res = await apiRequest<{
      count?: number;
      data?: { invoices?: Invoice[]; updatedContracts?: Contract[]; count?: number };
    }>('/api/contracts/run-billing', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    if (!res.ok || !res.data.success) {
      const msg = res.data.error || 'Échec de la facturation récurrente.';
      setSyncError(msg);
      return { count: 0, error: msg };
    }
    const createdInvoices = Array.isArray(res.data.data?.invoices) ? res.data.data!.invoices! : [];
    const updatedContracts = Array.isArray(res.data.data?.updatedContracts)
      ? res.data.data!.updatedContracts!
      : [];
    if (createdInvoices.length > 0) {
      const newIds = new Set(createdInvoices.map((i) => i.id));
      setInvoices((prev) => [...createdInvoices, ...prev.filter((i) => !newIds.has(i.id))]);
    }
    if (updatedContracts.length > 0) {
      const contractMap = new Map(updatedContracts.map((c) => [c.id, c]));
      setContracts((prev) => prev.map((c) => contractMap.get(c.id) || c));
    }
    return { count: Number(res.data.count ?? res.data.data?.count ?? createdInvoices.length) };
  };

  // Invoices, Quotes, Payments (direct server-side REST + idempotency + audit logs)
  const createInvoice = async (
    invData: Omit<Invoice, 'id' | 'numero' | 'statut' | 'montant_paye' | 'reste_a_payer'>
  ): Promise<{ success: boolean; error?: string; invoice?: Invoice }> => {
    const res = await apiRequest<{ data?: Invoice }>('/api/invoices', {
      method: 'POST',
      body: JSON.stringify(invData),
    });
    if (!res.ok || !res.data.success || !res.data.data) {
      const msg = res.data.error || 'Impossible de créer cette facture.';
      setSyncError(msg);
      return { success: false, error: msg };
    }
    const created = res.data.data;
    setInvoices((prev) => [created, ...prev.filter((i) => i.id !== created.id)]);
    return { success: true, invoice: created };
  };

  const updateDraftInvoice = async (
    id: string,
    updates: Partial<Invoice>
  ): Promise<{ success: boolean; error?: string; invoice?: Invoice }> => {
    const res = await apiRequest<{ data?: Invoice }>(`/api/invoices/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(updates),
    });
    if (!res.ok || !res.data.success || !res.data.data) {
      const msg = res.data.error || 'Impossible de modifier cette facture.';
      setSyncError(msg);
      return { success: false, error: msg };
    }
    const updated = res.data.data;
    setInvoices((prev) => prev.map((inv) => (inv.id === id ? updated : inv)));
    return { success: true, invoice: updated };
  };

  const validateInvoice = async (
    id: string
  ): Promise<{ success: boolean; error?: string; invoice?: Invoice }> => {
    const res = await apiRequest<{ data?: Invoice; counters?: typeof counters }>(
      `/api/invoices/${encodeURIComponent(id)}/validate`,
      {
        method: 'POST',
        body: JSON.stringify({}),
      }
    );
    if (!res.ok || !res.data.success || !res.data.data) {
      const msg = res.data.error || 'Impossible de valider cette facture.';
      setSyncError(msg);
      return { success: false, error: msg };
    }
    const updated = res.data.data;
    setInvoices((prev) => prev.map((inv) => (inv.id === id ? updated : inv)));
    if (res.data.counters) setCounters(res.data.counters);
    return { success: true, invoice: updated };
  };

  const createCreditNote = async (
    originInvoiceId: string,
    amount: number,
    motif: string
  ): Promise<{ success: boolean; error?: string; invoice?: Invoice }> => {
    const idempotencyKey = `credit:${originInvoiceId}:${Math.round(amount * 100)}:${motif.trim().slice(0, 40)}`;
    const res = await apiRequest<{ data?: Invoice; counters?: typeof counters }>(
      `/api/invoices/${encodeURIComponent(originInvoiceId)}/credit-note`,
      {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({ amount, motif }),
      }
    );
    if (!res.ok || !res.data.success || !res.data.data) {
      const msg = res.data.error || 'Impossible d’émettre cet avoir.';
      setSyncError(msg);
      return { success: false, error: msg };
    }
    const creditInvoice = res.data.data;
    setInvoices((prev) => [creditInvoice, ...prev.filter((i) => i.id !== creditInvoice.id)]);
    if (res.data.counters) setCounters(res.data.counters);
    return { success: true, invoice: creditInvoice };
  };

  const registerPayment = async (
    paymentData: Omit<Payment, 'id' | 'statut'>,
    idempotencyKey?: string
  ): Promise<{ success: boolean; error?: string; payment?: Payment; invoice?: Invoice }> => {
    const key =
      idempotencyKey ||
      `pay:${paymentData.invoice_id}:${Math.round(Number(paymentData.montant || 0) * 100)}:${paymentData.date_paiement}:${(paymentData.reference || '').trim() || Date.now()}`;
    const res = await apiRequest<{ data?: Payment; invoice?: Invoice }>('/api/payments', {
      method: 'POST',
      headers: { 'Idempotency-Key': key },
      body: JSON.stringify({
        ...paymentData,
        reference: sanitizeForSheet(paymentData.reference),
        banque: sanitizeForSheet(paymentData.banque),
      }),
    });
    if (!res.ok || !res.data.success || !res.data.data) {
      const msg = res.data.error || 'Impossible d’enregistrer ce paiement.';
      setSyncError(msg);
      return { success: false, error: msg };
    }
    const newPayment = res.data.data;
    const updatedInvoice = res.data.invoice;
    setPayments((prev) => [newPayment, ...prev.filter((p) => p.id !== newPayment.id)]);
    if (updatedInvoice) {
      setInvoices((prev) =>
        prev.map((inv) => (inv.id === updatedInvoice.id ? updatedInvoice : inv))
      );
    }
    return { success: true, payment: newPayment, invoice: updatedInvoice };
  };

  const deletePayment = async (
    id: string
  ): Promise<{ success: boolean; error?: string; invoice?: Invoice }> => {
    const res = await apiRequest<{ invoice?: Invoice }>(`/api/payments/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    if (!res.ok || !res.data.success) {
      const msg = res.data.error || 'Impossible de supprimer ce paiement.';
      setSyncError(msg);
      return { success: false, error: msg };
    }
    setPayments((prev) => prev.filter((p) => p.id !== id));
    const updatedInvoice = res.data.invoice;
    if (updatedInvoice) {
      setInvoices((prev) =>
        prev.map((inv) => (inv.id === updatedInvoice.id ? updatedInvoice : inv))
      );
    }
    return { success: true, invoice: updatedInvoice };
  };

  const createQuote = async (
    quoteData: Omit<Quote, 'id' | 'numero' | 'statut'>
  ): Promise<{ success: boolean; error?: string; quote?: Quote }> => {
    const res = await apiRequest<{ data?: Quote; counters?: typeof counters }>('/api/quotes', {
      method: 'POST',
      body: JSON.stringify(quoteData),
    });
    if (!res.ok || !res.data.success || !res.data.data) {
      const msg = res.data.error || 'Impossible de créer ce devis.';
      setSyncError(msg);
      return { success: false, error: msg };
    }
    const created = res.data.data;
    setQuotes((prev) => [created, ...prev.filter((q) => q.id !== created.id)]);
    if (res.data.counters) setCounters(res.data.counters);
    return { success: true, quote: created };
  };

  const deleteQuote = async (id: string): Promise<{ success: boolean; error?: string }> => {
    const res = await apiRequest(`/api/quotes/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    if (!res.ok || !res.data.success) {
      const msg = res.data.error || 'Impossible de supprimer ce devis.';
      setSyncError(msg);
      return { success: false, error: msg };
    }
    setQuotes((prev) => prev.filter((q) => q.id !== id));
    return { success: true };
  };

  const convertQuoteToInvoice = async (
    quoteId: string
  ): Promise<{
    success: boolean;
    error?: string;
    invoice?: Invoice;
    quote?: Quote;
    alreadyConverted?: boolean;
  }> => {
    const res = await apiRequest<{
      quote?: Quote;
      invoice?: Invoice;
      alreadyConverted?: boolean;
    }>(`/api/quotes/${encodeURIComponent(quoteId)}/accept`, {
      method: 'POST',
      headers: { 'Idempotency-Key': `quote-accept:${quoteId}` },
      body: JSON.stringify({}),
    });
    if (!res.ok || !res.data.success || !res.data.invoice) {
      const msg = res.data.error || 'Impossible de convertir ce devis en facture.';
      setSyncError(msg);
      return { success: false, error: msg };
    }
    const inv = res.data.invoice;
    const updatedQuote = res.data.quote;
    setInvoices((prev) => [inv, ...prev.filter((i) => i.id !== inv.id)]);
    if (updatedQuote) {
      setQuotes((prev) => prev.map((q) => (q.id === quoteId ? updatedQuote : q)));
    }
    return {
      success: true,
      invoice: inv,
      quote: updatedQuote,
      alreadyConverted: Boolean(res.data.alreadyConverted),
    };
  };

  // Reminders & Dashboard KPIs (server-computed from DB)
  const fetchReminders = async (params?: { eligible?: boolean; limit?: number; offset?: number }) => {
    const qs = new URLSearchParams();
    if (params?.eligible) qs.set('eligible', 'true');
    if (typeof params?.limit === 'number') qs.set('limit', String(params.limit));
    if (typeof params?.offset === 'number') qs.set('offset', String(params.offset));
    const queryStr = qs.toString();
    const res = await apiRequest<{
      data?: any[];
      history?: any[];
      total?: number;
    }>(`/api/reminders${queryStr ? `?${queryStr}` : ''}`, { method: 'GET' });
    if (!res.ok || !res.data.success) {
      const msg = res.data.error || 'Impossible de charger les relances.';
      setSyncError(msg);
      return { success: false, data: [], history: [], total: 0, error: msg };
    }
    return {
      success: true,
      data: Array.isArray(res.data.data) ? res.data.data : [],
      history: Array.isArray(res.data.history) ? res.data.history : [],
      total: Number(res.data.total ?? (Array.isArray(res.data.data) ? res.data.data.length : 0)),
    };
  };

  const logPaymentReminder = async (
    payload: { invoice_id: string; type: 'email' | 'whatsapp'; destinataire?: string; message?: string },
    idempotencyKey?: string
  ) => {
    const today = new Date().toISOString().split('T')[0];
    const key = idempotencyKey || `reminder:${payload.invoice_id}:${today}:${payload.type}`;
    const res = await apiRequest<{ data?: any }>('/api/reminders', {
      method: 'POST',
      headers: { 'Idempotency-Key': key },
      body: JSON.stringify(payload),
    });
    if (!res.ok || !res.data.success) {
      const msg = res.data.error || 'Impossible d’enregistrer cette relance.';
      setSyncError(msg);
      return { success: false, error: msg };
    }
    return { success: true, reminder: res.data.data };
  };

  const updatePaymentReminder = async (
    id: string,
    updates: { statut?: 'en attente' | 'envoyé' | 'lu'; destinataire?: string; message?: string }
  ) => {
    const res = await apiRequest<{ data?: any }>(`/api/reminders/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(updates),
    });
    if (!res.ok || !res.data.success) {
      const msg = res.data.error || 'Impossible de mettre à jour cette relance.';
      setSyncError(msg);
      return { success: false, error: msg };
    }
    return { success: true, reminder: res.data.data };
  };

  const deletePaymentReminder = async (id: string): Promise<{ success: boolean; error?: string }> => {
    const res = await apiRequest(`/api/reminders/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    if (!res.ok || !res.data.success) {
      const msg = res.data.error || 'Impossible de supprimer cette relance.';
      setSyncError(msg);
      return { success: false, error: msg };
    }
    return { success: true };
  };

  const fetchDashboardKpis = async (period: 'mois' | 'trimestre' | 'annee') => {
    const res = await apiRequest<{ data?: any }>(
      `/api/dashboard/kpis?period=${encodeURIComponent(period)}`,
      { method: 'GET' }
    );
    if (!res.ok || !res.data.success || !res.data.data) {
      const msg = res.data.error || 'Impossible de charger les indicateurs KPI.';
      return { success: false, error: msg };
    }
    return { success: true, data: res.data.data };
  };

  // Expenses (direct server-side REST + audit logs)
  const addExpense = async (
    expData: Omit<Expense, 'id'>
  ): Promise<{ success: boolean; error?: string; expense?: Expense }> => {
    const res = await apiRequest<{ data?: Expense }>('/api/expenses', {
      method: 'POST',
      body: JSON.stringify({
        ...expData,
        libelle: sanitizeForSheet(expData.libelle),
        fournisseur: sanitizeForSheet(expData.fournisseur),
      }),
    });
    if (!res.ok || !res.data.success || !res.data.data) {
      const msg = res.data.error || 'Impossible d’ajouter cette dépense.';
      setSyncError(msg);
      return { success: false, error: msg };
    }
    const created = res.data.data;
    setExpenses((prev) => [created, ...prev.filter((e) => e.id !== created.id)]);
    return { success: true, expense: created };
  };

  const validateExpense = async (
    id: string
  ): Promise<{ success: boolean; error?: string; expense?: Expense }> => {
    const res = await apiRequest<{ data?: Expense }>(`/api/expenses/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify({ statut: 'validée' }),
    });
    if (!res.ok || !res.data.success || !res.data.data) {
      const msg = res.data.error || 'Impossible de valider cette dépense.';
      setSyncError(msg);
      return { success: false, error: msg };
    }
    const updated = res.data.data;
    setExpenses((prev) => prev.map((e) => (e.id === id ? updated : e)));
    return { success: true, expense: updated };
  };

  const deleteExpense = async (id: string): Promise<{ success: boolean; error?: string }> => {
    const res = await apiRequest(`/api/expenses/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    if (!res.ok || !res.data.success) {
      const msg = res.data.error || 'Impossible de supprimer cette dépense.';
      setSyncError(msg);
      return { success: false, error: msg };
    }
    setExpenses((prev) => prev.filter((e) => e.id !== id));
    return { success: true };
  };

  const addExpenseCategory = async (
    cat: Omit<ExpenseCategory, 'id'>
  ): Promise<{ success: boolean; error?: string; category?: ExpenseCategory }> => {
    const res = await apiRequest<{ data?: ExpenseCategory }>('/api/expense-categories', {
      method: 'POST',
      body: JSON.stringify(cat),
    });
    if (!res.ok || !res.data.success || !res.data.data) {
      const msg = res.data.error || 'Impossible d’ajouter cette catégorie.';
      setSyncError(msg);
      return { success: false, error: msg };
    }
    const created = res.data.data;
    setExpenseCategories((prev) => [...prev, created]);
    return { success: true, category: created };
  };

  const updateExpenseCategory = async (
    id: string,
    updates: Partial<ExpenseCategory>
  ): Promise<{ success: boolean; error?: string; category?: ExpenseCategory }> => {
    const res = await apiRequest<{ data?: ExpenseCategory }>(`/api/expense-categories/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(updates),
    });
    if (!res.ok || !res.data.success || !res.data.data) {
      const msg = res.data.error || 'Impossible de modifier cette catégorie.';
      setSyncError(msg);
      return { success: false, error: msg };
    }
    const updated = res.data.data;
    setExpenseCategories((prev) => prev.map((c) => (c.id === id ? updated : c)));
    return { success: true, category: updated };
  };

  const deleteExpenseCategory = async (id: string): Promise<{ success: boolean; error?: string }> => {
    const res = await apiRequest(`/api/expense-categories/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    if (!res.ok || !res.data.success) {
      const msg = res.data.error || 'Impossible de supprimer cette catégorie.';
      setSyncError(msg);
      return { success: false, error: msg };
    }
    setExpenseCategories((prev) => prev.filter((c) => c.id !== id));
    return { success: true };
  };

  // Daily Reports, Group Attendance & Site Visits (direct REST persistence)
  const reloadDailyReports = async (filter?: {
    date?: string;
    from?: string;
    to?: string;
    statut?: string;
    search?: string;
    departement?: string;
    employee_id?: string;
  }): Promise<void> => {
    if (!sessionToken) return;
    const params = new URLSearchParams();
    if (filter?.date) params.set('date', filter.date);
    if (filter?.from) params.set('from', filter.from);
    if (filter?.to) params.set('to', filter.to);
    if (filter?.statut && filter.statut !== 'all') params.set('statut', filter.statut);
    if (filter?.departement && filter.departement !== 'all') params.set('departement', filter.departement);
    if (filter?.employee_id && filter.employee_id !== 'all') params.set('employee_id', filter.employee_id);
    if (filter?.search?.trim()) params.set('search', filter.search.trim());
    const qs = params.toString();
    const res = await apiRequest<{ data?: DailyReport[] }>(
      `/api/daily-reports${qs ? `?${qs}` : ''}`,
      { method: 'GET' }
    );
    if (res.ok && Array.isArray(res.data.data)) {
      setDailyReports(res.data.data);
    } else if (!res.ok) {
      setSyncError(res.data.error || 'Impossible de charger les rapports journaliers.');
    }
  };

  const reloadAttendance = async (filter?: {
    date?: string;
    from?: string;
    to?: string;
    status?: string;
    search?: string;
    departement?: string;
    employee_id?: string;
  }): Promise<void> => {
    if (!sessionToken) return;
    const params = new URLSearchParams();
    if (filter?.date) params.set('date', filter.date);
    if (filter?.from) params.set('from', filter.from);
    if (filter?.to) params.set('to', filter.to);
    if (filter?.status && filter.status !== 'all') params.set('status', filter.status);
    if (filter?.departement && filter.departement !== 'all') params.set('departement', filter.departement);
    if (filter?.employee_id && filter.employee_id !== 'all') params.set('employee_id', filter.employee_id);
    if (filter?.search?.trim()) params.set('search', filter.search.trim());
    const qs = params.toString();
    const res = await apiRequest<{ data?: AttendanceRecord[] }>(
      `/api/attendance${qs ? `?${qs}` : ''}`,
      { method: 'GET' }
    );
    if (res.ok && Array.isArray(res.data.data)) {
      setAttendanceRecords(res.data.data);
    } else if (!res.ok) {
      setSyncError(res.data.error || 'Impossible de charger le pointage.');
    }
  };

  const reloadSiteVisits = async (filter?: {
    date?: string;
    from?: string;
    to?: string;
    statut?: string;
    resultat?: string;
    search?: string;
    departement?: string;
    client_id?: string;
  }): Promise<void> => {
    if (!sessionToken) return;
    const params = new URLSearchParams();
    if (filter?.date) params.set('date', filter.date);
    if (filter?.from) params.set('from', filter.from);
    if (filter?.to) params.set('to', filter.to);
    if (filter?.statut && filter.statut !== 'all') params.set('statut', filter.statut);
    if (filter?.resultat && filter.resultat !== 'all') params.set('resultat', filter.resultat);
    if (filter?.departement && filter.departement !== 'all') params.set('departement', filter.departement);
    if (filter?.client_id && filter.client_id !== 'all') params.set('client_id', filter.client_id);
    if (filter?.search?.trim()) params.set('search', filter.search.trim());
    const qs = params.toString();
    const res = await apiRequest<{ data?: SiteVisit[] }>(
      `/api/site-visits${qs ? `?${qs}` : ''}`,
      { method: 'GET' }
    );
    if (res.ok && Array.isArray(res.data.data)) {
      setSiteVisits(res.data.data);
    } else if (!res.ok) {
      setSyncError(res.data.error || 'Impossible de charger les visites terrain.');
    }
  };

  const saveDailyReport = async (reportData: Partial<DailyReport> & { employee_id: string; date: string }) => {
    const existing = dailyReports.find(
      (r) => r.employee_id === reportData.employee_id && r.date === reportData.date
    );
    const tasks = reportData.tasks || [];
    const totalHours = round2(tasks.reduce((sum, t) => sum + (Number(t.heures) || 0), 0));
    const payload = {
      ...reportData,
      heures_total: totalHours,
      blocages: sanitizeForSheet(reportData.blocages),
      plan_demain: sanitizeForSheet(reportData.plan_demain),
      tasks: tasks.map((t, idx) => ({
        ...t,
        id: t.id || `TSK-${Date.now().toString().slice(-4)}-${idx}`,
        report_id: existing?.id || '',
        description: sanitizeForSheet(t.description),
      })),
    };
    const res = existing
      ? await apiRequest<{ data?: DailyReport }>(`/api/daily-reports/${encodeURIComponent(existing.id)}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        })
      : await apiRequest<{ data?: DailyReport }>('/api/daily-reports', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
    if (!res.ok || !res.data.success || !res.data.data) {
      const msg = res.data.error || 'Échec de l’enregistrement du rapport journalier.';
      setSyncError(msg);
      return { success: false, error: msg };
    }
    const savedReport = res.data.data;
    setDailyReports((prev) =>
      existing
        ? prev.map((r) => (r.id === existing.id ? savedReport : r))
        : [savedReport, ...prev]
    );
    return { success: true, report: savedReport };
  };

  const validateDailyReport = async (reportId: string, comment?: string) => {
    const res = await apiRequest<{ data?: DailyReport; expenses?: Expense[] }>(
      `/api/daily-reports/${encodeURIComponent(reportId)}`,
      {
        method: 'PUT',
        body: JSON.stringify({
          statut: 'validé',
          commentaire_manager: comment,
        }),
      }
    );
    if (!res.ok || !res.data.success || !res.data.data) {
      const msg = res.data.error || 'Échec de validation du rapport journalier.';
      setSyncError(msg);
      return { success: false, error: msg };
    }
    const updated = res.data.data;
    setDailyReports((prev) => prev.map((r) => (r.id === reportId ? updated : r)));
    if (Array.isArray(res.data.expenses) && res.data.expenses.length > 0) {
      const newExps = res.data.expenses;
      const newIds = new Set(newExps.map((e) => e.id));
      setExpenses((prev) => [...newExps, ...prev.filter((e) => !newIds.has(e.id))]);
    }
    return { success: true };
  };

  const markGroupAttendance = async (entries: GroupAttendanceEntry[]) => {
    const res = await apiRequest<{
      data?: AttendanceRecord[];
      summary?: { created: number; updated: number };
    }>('/api/attendance/batch', {
      method: 'POST',
      body: JSON.stringify({ entries }),
    });
    if (!res.ok || !res.data.success) {
      const msg = res.data.error || 'Échec de l’enregistrement du pointage.';
      setSyncError(msg);
      return { success: false, created: 0, updated: 0, error: msg };
    }
    const touched = Array.isArray(res.data.data) ? res.data.data : [];
    const touchedMap = new Map(touched.map((r) => [`${r.employee_id}::${r.date}`, r]));
    setAttendanceRecords((prev) => {
      const next = prev.map((r) => touchedMap.get(`${r.employee_id}::${r.date}`) || r);
      const existingKeys = new Set(prev.map((r) => `${r.employee_id}::${r.date}`));
      const brandNew = touched.filter((r) => !existingKeys.has(`${r.employee_id}::${r.date}`));
      return [...brandNew, ...next];
    });
    const summary = res.data.summary || { created: 0, updated: 0 };
    return { success: true, ...summary };
  };

  const saveSiteVisit = async (visitData: Partial<SiteVisit> & { employee_id: string; client_id: string; date: string }) => {
    const payload = {
      ...visitData,
      motif: sanitizeForSheet(visitData.motif || ''),
      travail_effectue: sanitizeForSheet(visitData.travail_effectue || ''),
      problemes: sanitizeForSheet(visitData.problemes),
      materiel_utilise: sanitizeForSheet(visitData.materiel_utilise),
    };
    const res = visitData.id
      ? await apiRequest<{ data?: SiteVisit }>(`/api/site-visits/${encodeURIComponent(visitData.id)}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        })
      : await apiRequest<{ data?: SiteVisit }>('/api/site-visits', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
    if (!res.ok || !res.data.success || !res.data.data) {
      const msg = res.data.error || 'Échec de l’enregistrement de la visite terrain.';
      setSyncError(msg);
      return { success: false, error: msg };
    }
    const savedVisit = res.data.data;
    setSiteVisits((prev) =>
      visitData.id
        ? prev.map((v) => (v.id === visitData.id ? savedVisit : v))
        : [savedVisit, ...prev]
    );
    return { success: true, visit: savedVisit };
  };

  const validateSiteVisit = async (visitId: string) => {
    const res = await apiRequest<{ data?: SiteVisit; expenses?: Expense[] }>(
      `/api/site-visits/${encodeURIComponent(visitId)}/validate`,
      {
        method: 'POST',
        body: JSON.stringify({}),
      }
    );
    if (!res.ok || !res.data.success || !res.data.data) {
      const msg = res.data.error || 'Échec de validation des frais de visite.';
      setSyncError(msg);
      return { success: false, error: msg };
    }
    const updated = res.data.data;
    setSiteVisits((prev) => prev.map((v) => (v.id === visitId ? updated : v)));
    if (Array.isArray(res.data.expenses) && res.data.expenses.length > 0) {
      const newExps = res.data.expenses;
      const newIds = new Set(newExps.map((e) => e.id));
      setExpenses((prev) => [...newExps, ...prev.filter((e) => !newIds.has(e.id))]);
    }
    return { success: true };
  };

  const reloadPlanningItems = async (filter?: {
    date?: string;
    from?: string;
    to?: string;
    employee_id?: string;
    statut?: string;
    type?: string;
    search?: string;
  }): Promise<void> => {
    if (!sessionToken) return;
    const params = new URLSearchParams();
    if (filter?.date) params.set('date', filter.date);
    if (filter?.from) params.set('from', filter.from);
    if (filter?.to) params.set('to', filter.to);
    if (filter?.employee_id && filter.employee_id !== 'all') params.set('employee_id', filter.employee_id);
    if (filter?.statut && filter.statut !== 'all') params.set('statut', filter.statut);
    if (filter?.type && filter.type !== 'all') params.set('type', filter.type);
    if (filter?.search?.trim()) params.set('search', filter.search.trim());
    const qs = params.toString();
    const res = await apiRequest<{ data?: PlanningItem[] }>(
      `/api/planning${qs ? `?${qs}` : ''}`,
      { method: 'GET' }
    );
    if (res.ok && Array.isArray(res.data.data)) {
      setPlanningItems(res.data.data);
    } else if (!res.ok) {
      setSyncError(res.data.error || 'Impossible de charger le planning.');
    }
  };

  const addPlanningItem = async (
    itemData: Omit<PlanningItem, 'id'>
  ): Promise<{ success: boolean; error?: string; item?: PlanningItem }> => {
    const res = await apiRequest<{ data?: PlanningItem }>('/api/planning', {
      method: 'POST',
      body: JSON.stringify(itemData),
    });
    if (!res.ok || !res.data.success || !res.data.data) {
      const msg = res.data.error || 'Impossible d’ajouter ce créneau au planning.';
      setSyncError(msg);
      return { success: false, error: msg };
    }
    const created = res.data.data;
    setPlanningItems((prev) => [created, ...prev.filter((p) => p.id !== created.id)]);
    return { success: true, item: created };
  };

  const updatePlanningItem = async (
    id: string,
    updates: Partial<PlanningItem>
  ): Promise<{ success: boolean; error?: string; item?: PlanningItem }> => {
    const res = await apiRequest<{ data?: PlanningItem }>(`/api/planning/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(updates),
    });
    if (!res.ok || !res.data.success || !res.data.data) {
      const msg = res.data.error || 'Impossible de modifier ce créneau.';
      setSyncError(msg);
      return { success: false, error: msg };
    }
    const updated = res.data.data;
    setPlanningItems((prev) => prev.map((p) => (p.id === id ? updated : p)));
    return { success: true, item: updated };
  };

  const deletePlanningItem = async (id: string): Promise<{ success: boolean; error?: string }> => {
    const res = await apiRequest(`/api/planning/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    if (!res.ok || !res.data.success) {
      const msg = res.data.error || 'Impossible de supprimer ce créneau.';
      setSyncError(msg);
      return { success: false, error: msg };
    }
    setPlanningItems((prev) => prev.filter((p) => p.id !== id));
    return { success: true };
  };

  const syncWithGoogleSheets = async () => {
    setSheetsSyncStatus('syncing');
    setSheetsSyncMessage(null);
    try {
      const res = await apiRequest<{
        mode?: 'webhook' | 'local_persisted' | 'error';
        message?: string;
        syncedAt?: string;
      }>('/api/integrations/sheets-sync', {
        method: 'POST',
        body: JSON.stringify({}),
      });

      if (!res.ok || !res.data.success) {
        setSheetsSyncStatus('error');
        setSheetsSyncMode('error');
        setSheetsSyncMessage(res.data.error || 'Échec de la synchronisation avec le serveur.');
        return;
      }

      const mode = res.data.mode === 'webhook' ? 'webhook' : 'local_persisted';
      setSheetsSyncStatus('synced');
      setSheetsSyncMode(mode);
      setSheetsSyncMessage(
        res.data.message ||
          (mode === 'webhook'
            ? 'Données synchronisées avec le webhook Google Sheets.'
            : 'Données enregistrées sur le serveur local.')
      );
      setLastSheetsSync(
        "Aujourd'hui à " + new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
      );
    } catch {
      setSheetsSyncStatus('error');
      setSheetsSyncMode('error');
      setSheetsSyncMessage('Serveur inaccessible pour la synchronisation.');
    }
  };

  const triggerOfflineSync = () => {
    if (offlineQueueCount > 0) {
      syncWithGoogleSheets();
    }
  };

  return (
    <AppContext.Provider
      value={{
        currentUser,
        isAuthenticated,
        authReady,
        needsAdminSetup,
        bootstrapAdminEmail,
        setupAdmin,
        login,
        loginWithGoogle,
        authNotice,
        clearAuthNotice,
        logout,
        refreshAuthData,
        isRefreshing,
        lastRefreshedAt,
        fetchAccessRequests,
        approveAccessRequest,
        rejectAccessRequest,
        updateAccessRequest,
        deleteAccessRequest,
        exportAccessRequestsCsv,
        users,
        addUser,
        updateUser,
        resetUserPassword,
        deleteUser,
        roles,
        addRole,
        updateRole,
        deleteRole,
        updateRolePermissions,
        hasUserPermission,
        cancelPack,
        cancelExtras,
        settings,
        updateSettings,
        auditLogs,
        fetchAuditLogs,
        logAction,
        employees,
        employeeHistory,
        payrolls,
        payrollTotals,
        reloadEmployees,
        fetchEmployeeHistory,
        reloadPayrolls,
        addEmployee,
        updateEmployee,
        deactivateEmployee,
        reactivateEmployee,
        deleteEmployee,
        generateMonthlyPayroll,
        updatePayroll,
        validatePayroll,
        markPayrollPaid,
        clients,
        clientsLoading,
        clientsError,
        reloadClients,
        projects,
        contracts,
        addClient,
        updateClient,
        deleteClient,
        importClients,
        addProject,
        updateProject,
        deleteProject,
        addContract,
        updateContract,
        deleteContract,
        runRecurringMaintenanceBilling,
        invoices,
        quotes,
        payments,
        createInvoice,
        updateDraftInvoice,
        validateInvoice,
        createCreditNote,
        registerPayment,
        deletePayment,
        createQuote,
        deleteQuote,
        convertQuoteToInvoice,
        fetchReminders,
        logPaymentReminder,
        updatePaymentReminder,
        deletePaymentReminder,
        fetchDashboardKpis,
        expenses,
        expenseCategories,
        addExpense,
        validateExpense,
        deleteExpense,
        addExpenseCategory,
        updateExpenseCategory,
        deleteExpenseCategory,
        dailyReports,
        attendanceRecords,
        siteVisits,
        planningItems,
        reloadPlanningItems,
        addPlanningItem,
        updatePlanningItem,
        deletePlanningItem,
        reloadDailyReports,
        reloadAttendance,
        reloadSiteVisits,
        saveDailyReport,
        validateDailyReport,
        markGroupAttendance,
        saveSiteVisit,
        validateSiteVisit,
        sheetsSyncStatus,
        sheetsSyncMode,
        sheetsSyncMessage,
        lastSheetsSync,
        syncWithGoogleSheets,
        offlineQueueCount,
        setOfflineQueueCount,
        queryList,
        syncError,
        clearSyncError,
        triggerOfflineSync,
      }}
    >
      {children}
    </AppContext.Provider>
  );
};

export const useApp = () => {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useApp must be used within an AppProvider');
  }
  return context;
};
