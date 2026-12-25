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
  updateSettings: (newSettings: Partial<AppSettings>) => void;
  auditLogs: AuditLogEntry[];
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
  createInvoice: (inv: Omit<Invoice, 'id' | 'numero' | 'statut' | 'montant_paye' | 'reste_a_payer'>) => Invoice;
  updateDraftInvoice: (id: string, inv: Partial<Invoice>) => { success: boolean; error?: string };
  validateInvoice: (id: string) => { success: boolean; error?: string; invoice?: Invoice };
  createCreditNote: (originInvoiceId: string, amount: number, motif: string) => Invoice;
  registerPayment: (payment: Omit<Payment, 'id' | 'statut'>) => { success: boolean; error?: string; payment?: Payment };
  createQuote: (q: Omit<Quote, 'id' | 'numero' | 'statut'>) => Quote;
  convertQuoteToInvoice: (quoteId: string) => Invoice;

  // Expenses
  expenses: Expense[];
  expenseCategories: ExpenseCategory[];
  addExpense: (exp: Omit<Expense, 'id'>) => Expense;
  validateExpense: (id: string) => void;

  // Daily Reports, Group Attendance & Site Visits
  dailyReports: DailyReport[];
  attendanceRecords: AttendanceRecord[];
  siteVisits: SiteVisit[];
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

      if (can('manage_settings')) payload.settings = settings;
      // Note: employees, employeeHistory, clients, projects, contracts, payrolls,
      // dailyReports, attendanceRecords, and siteVisits persist directly via REST endpoints
      if (can('manage_invoices')) {
        payload.invoices = invoices;
        payload.payments = payments;
        payload.counters = counters;
      }
      if (can('manage_quotes')) payload.quotes = quotes;
      if (can('manage_expenses')) {
        payload.expenses = expenses;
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
    settings,
    invoices,
    quotes,
    payments,
    expenses,
    expenseCategories,
    counters,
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

  const updateSettings = (newSettings: Partial<AppSettings>) => {
    const old = { ...settings };
    setSettings((prev) => ({ ...prev, ...newSettings }));
    logAction('modifier', 'Settings', 'GLOBAL', old, newSettings);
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
    // CL-6: Facturation récurrente automatique
    const today = new Date().toISOString().split('T')[0];
    const dueContracts = contracts.filter(
      (c) => c.statut === 'actif' && c.prochaine_facturation <= today
    );

    let count = 0;
    const newDrafts: Invoice[] = [];
    for (const c of dueContracts) {
      // Advance next billing date via REST API first so contract updates persist reliably
      const nextDate = new Date(c.prochaine_facturation);
      if (c.periodicite === 'mensuelle') nextDate.setMonth(nextDate.getMonth() + 1);
      else if (c.periodicite === 'trimestrielle') nextDate.setMonth(nextDate.getMonth() + 3);
      else nextDate.setFullYear(nextDate.getFullYear() + 1);

      const updateRes = await patchContractInternal(
        c.id,
        { prochaine_facturation: nextDate.toISOString().split('T')[0] },
        false
      );
      if (!updateRes.success) {
        if (newDrafts.length > 0) {
          setInvoices((prev) => [...newDrafts, ...prev]);
        }
        return { count, error: updateRes.error };
      }

      const client = clients.find((cl) => cl.id === c.client_id);
      const items: InvoiceItem[] = [
        {
          id: `ITEM-${Date.now().toString().slice(-5)}-${count}`,
          invoice_id: '',
          designation: `Maintenance périodique (${c.type}) - ${c.numero_contrat}`,
          quantite: 1,
          unite: c.periodicite === 'mensuelle' ? 'mois' : 'période',
          prix_unitaire_ht: c.montant_ht,
          remise_ligne: 0,
          total_ligne_ht: c.montant_ht,
        },
      ];
      const totals = calculateInvoiceTotals(items, 0, settings.default_vat_rate);

      newDrafts.push({
        id: `INV-${Date.now().toString().slice(-5)}-${count}`,
        numero: `BROUILLON-CTR-${c.numero_contrat}`,
        type: 'maintenance',
        client_id: c.client_id,
        contract_id: c.id,
        project_id: c.project_id,
        date_emission: today,
        date_echeance: new Date(Date.now() + 30 * 86400000).toISOString().split('T')[0],
        total_ht: totals.totalHt,
        taux_tva: totals.tauxTva,
        montant_tva: totals.montantTva,
        total_ttc: totals.totalTtc,
        remise: 0,
        statut: 'brouillon',
        montant_paye: 0,
        reste_a_payer: totals.totalTtc,
        items,
        notes: `Facturation automatique générée pour le contrat ${c.numero_contrat} (${client?.raison_sociale || ''})`,
      });
      count++;
    }

    if (newDrafts.length > 0) {
      setInvoices((prev) => [...newDrafts, ...prev]);
      logAction('créer', 'Invoices', 'RECURRING_BILLING', null, { invoicesCreated: count });
    }
    return { count };
  };

  // Invoices, Quotes, Payments
  const createInvoice = (invData: Omit<Invoice, 'id' | 'numero' | 'statut' | 'montant_paye' | 'reste_a_payer'>) => {
    const items = invData.items || [];
    const totals = calculateInvoiceTotals(items, invData.remise, invData.taux_tva || settings.default_vat_rate);

    const newInv: Invoice = {
      ...invData,
      id: `INV-${Date.now().toString().slice(-6)}`,
      numero: 'BROUILLON', // FA-3: Numéro définitif attribué uniquement à la validation
      statut: 'brouillon',
      total_ht: totals.totalHt,
      remise: totals.remise,
      taux_tva: totals.tauxTva,
      montant_tva: totals.montantTva,
      total_ttc: totals.totalTtc,
      montant_paye: 0,
      reste_a_payer: totals.totalTtc,
      created_at: new Date().toISOString().split('T')[0],
    };
    setInvoices((prev) => [newInv, ...prev]);
    logAction('créer', 'Invoices', newInv.id, null, newInv);
    return newInv;
  };

  const updateDraftInvoice = (id: string, updates: Partial<Invoice>) => {
    const target = invoices.find((inv) => inv.id === id);
    if (!target) return { success: false, error: 'Facture introuvable' };

    // Rule 1: Une facture validée ne peut être ni modifiée ni supprimée ; toute correction passe par un avoir.
    if (target.statut !== 'brouillon' && target.statut !== 'envoyée') {
      return {
        success: false,
        error: `Impossible de modifier la facture ${target.numero} : elle est verrouillée (${target.statut}). Veuillez émettre un avoir pour toute correction.`,
      };
    }

    const items = updates.items || target.items || [];
    const discount = updates.remise !== undefined ? updates.remise : target.remise;
    const vatRate = updates.taux_tva !== undefined ? updates.taux_tva : target.taux_tva;
    const totals = calculateInvoiceTotals(items, discount, vatRate);

    setInvoices((prev) =>
      prev.map((inv) =>
        inv.id === id
          ? {
              ...inv,
              ...updates,
              total_ht: totals.totalHt,
              remise: totals.remise,
              taux_tva: totals.tauxTva,
              montant_tva: totals.montantTva,
              total_ttc: totals.totalTtc,
              reste_a_payer: round2(totals.totalTtc - inv.montant_paye),
            }
          : inv
      )
    );
    logAction('modifier', 'Invoices', id, target, updates);
    return { success: true };
  };

  const validateInvoice = (id: string) => {
    // FA-3 & Rule 1: Validation réservée Admin/Comptable ; attribue le numéro séquentiel définitif FA-AAAA-NNNN sans trou ; verrouillée
    const target = invoices.find((inv) => inv.id === id);
    if (!target) return { success: false, error: 'Facture introuvable' };
    if (target.statut === 'validée' || target.statut === 'payée' || target.statut === 'payée partiellement') {
      return { success: false, error: 'Cette facture est déjà validée.' };
    }

    const year = new Date().getFullYear();
    const nextNumber = counters.invoice + 1;
    setCounters((prev) => ({ ...prev, invoice: nextNumber }));
    const officialNum = `FA-${year}-${String(nextNumber).padStart(4, '0')}`;

    const updated: Invoice = {
      ...target,
      numero: officialNum,
      statut: 'validée',
      validee_par: currentUser.name,
      date_validation: new Date().toISOString().split('T')[0],
    };

    setInvoices((prev) => prev.map((inv) => (inv.id === id ? updated : inv)));
    logAction('valider', 'Invoices', id, { statut: target.statut }, { statut: 'validée', numero: officialNum });
    return { success: true, invoice: updated };
  };

  const createCreditNote = (originInvoiceId: string, amount: number, motif: string) => {
    // FA-10 & Rule 1: Avoir lié à la facture d'origine, numérotation propre AV-AAAA-NNNN
    const origin = invoices.find((inv) => inv.id === originInvoiceId);
    if (!origin) throw new Error('Facture d origine introuvable');

    const year = new Date().getFullYear();
    const nextNum = counters.creditNote + 1;
    setCounters((prev) => ({ ...prev, creditNote: nextNum }));
    const creditNum = `AV-${year}-${String(nextNum).padStart(4, '0')}`;

    const creditAmount = Math.min(amount, origin.total_ttc);
    const vatRate = Number.isFinite(origin.taux_tva) ? Number(origin.taux_tva) : Number(settings.default_vat_rate) || 20;
    const amountHt = round2(creditAmount / (1 + vatRate / 100));
    const tva = round2(creditAmount - amountHt);

    const creditInvoice: Invoice = {
      id: `AVOIR-${Date.now().toString().slice(-6)}`,
      numero: creditNum,
      type: 'avoir',
      client_id: origin.client_id,
      facture_origine_id: origin.id,
      project_id: origin.project_id,
      date_emission: new Date().toISOString().split('T')[0],
      date_echeance: new Date().toISOString().split('T')[0],
      total_ht: -amountHt,
      taux_tva: origin.taux_tva,
      montant_tva: -tva,
      total_ttc: -creditAmount,
      remise: 0,
      statut: 'validée',
      montant_paye: 0,
      reste_a_payer: 0,
      notes: `Avoir émis en régularisation de la facture ${origin.numero}. Motif : ${motif}`,
      items: [
        {
          id: `ITEM-AV-${Date.now().toString().slice(-4)}`,
          invoice_id: '',
          designation: `Avoir sur facture ${origin.numero} : ${motif}`,
          quantite: 1,
          unite: 'forfait',
          prix_unitaire_ht: -amountHt,
          remise_ligne: 0,
          total_ligne_ht: -amountHt,
        },
      ],
    };

    setInvoices((prev) => [creditInvoice, ...prev]);
    logAction('créer', 'Invoices', creditInvoice.id, null, creditInvoice);
    return creditInvoice;
  };

  const registerPayment = (paymentData: Omit<Payment, 'id' | 'statut'>) => {
    // FA-5, FA-6, FA-7 & Rule 4:
    // Interdire un paiement supérieur au reste dû
    const targetInvoice = invoices.find((inv) => inv.id === paymentData.invoice_id);
    if (!targetInvoice) return { success: false, error: 'Facture introuvable' };

    const validation = validatePaymentAmount(paymentData.montant, targetInvoice.reste_a_payer);
    if (!validation.valid) {
      return { success: false, error: validation.error };
    }

    const newPayment: Payment = {
      ...paymentData,
      id: `PAY-${Date.now().toString().slice(-6)}`,
      reference: sanitizeForSheet(paymentData.reference),
      banque: sanitizeForSheet(paymentData.banque),
      statut: 'encaissé',
      created_at: new Date().toISOString().split('T')[0],
    };

    const newMontantPaye = round2(targetInvoice.montant_paye + paymentData.montant);
    const newReste = round2(Math.max(0, targetInvoice.total_ttc - newMontantPaye));
    const newStatut: Invoice['statut'] = newReste <= 0.01 ? 'payée' : 'payée partiellement';

    setPayments((prev) => [newPayment, ...prev]);
    setInvoices((prev) =>
      prev.map((inv) =>
        inv.id === targetInvoice.id
          ? {
              ...inv,
              montant_paye: newMontantPaye,
              reste_a_payer: newReste,
              statut: newStatut,
            }
          : inv
      )
    );

    logAction('paiement', 'Payments', newPayment.id, null, {
      invoice_id: targetInvoice.id,
      montant: paymentData.montant,
      nouveau_statut: newStatut,
    });

    return { success: true, payment: newPayment };
  };

  const createQuote = (quoteData: Omit<Quote, 'id' | 'numero' | 'statut'>) => {
    const year = new Date().getFullYear();
    const nextVal = counters.quote + 1;
    setCounters((prev) => ({ ...prev, quote: nextVal }));
    const num = `DE-${year}-${String(nextVal).padStart(4, '0')}`;

    const totals = calculateInvoiceTotals(quoteData.items, 0, quoteData.taux_tva || settings.default_vat_rate);

    const newQuote: Quote = {
      ...quoteData,
      id: `QUO-${Date.now().toString().slice(-6)}`,
      numero: num,
      statut: 'envoyé',
      total_ht: totals.totalHt,
      montant_tva: totals.montantTva,
      total_ttc: totals.totalTtc,
    };

    setQuotes((prev) => [newQuote, ...prev]);
    logAction('créer', 'Quotes', newQuote.id, null, newQuote);
    return newQuote;
  };

  const convertQuoteToInvoice = (quoteId: string) => {
    // FA-9: Devis -> conversion en facture en un clic
    const quote = quotes.find((q) => q.id === quoteId);
    if (!quote) throw new Error('Devis introuvable');

    const inv = createInvoice({
      type: 'vente',
      client_id: quote.client_id,
      project_id: quote.project_id,
      date_emission: new Date().toISOString().split('T')[0],
      date_echeance: new Date(Date.now() + 30 * 86400000).toISOString().split('T')[0],
      total_ht: quote.total_ht,
      taux_tva: quote.taux_tva,
      montant_tva: quote.montant_tva,
      total_ttc: quote.total_ttc,
      remise: 0,
      items: quote.items,
      notes: `Facture issue de la conversion du devis ${quote.numero}.`,
    });

    setQuotes((prev) =>
      prev.map((q) => (q.id === quoteId ? { ...q, statut: 'converti', converted_invoice_id: inv.id } : q))
    );

    logAction('modifier', 'Quotes', quoteId, { statut: quote.statut }, { statut: 'converti', invoice_id: inv.id });
    return inv;
  };

  // Expenses
  const addExpense = (expData: Omit<Expense, 'id'>) => {
    const newExp: Expense = {
      ...expData,
      id: `EXP-${Date.now().toString().slice(-6)}`,
      libelle: sanitizeForSheet(expData.libelle),
      fournisseur: sanitizeForSheet(expData.fournisseur),
      created_at: new Date().toISOString().split('T')[0],
    };
    setExpenses((prev) => [newExp, ...prev]);
    logAction('créer', 'Expenses', newExp.id, null, newExp);
    return newExp;
  };

  const validateExpense = (id: string) => {
    const target = expenses.find((e) => e.id === id);
    if (!target) return;
    setExpenses((prev) =>
      prev.map((e) => (e.id === id ? { ...e, statut: 'validée', valide_par: currentUser.name } : e))
    );
    logAction('valider', 'Expenses', id, { statut: target.statut }, { statut: 'validée' });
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
    const res = await apiRequest<{ data?: DailyReport }>(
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
        logAction,
        employees,
        employeeHistory,
        payrolls,
        payrollTotals,
        reloadEmployees,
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
        createQuote,
        convertQuoteToInvoice,
        expenses,
        expenseCategories,
        addExpense,
        validateExpense,
        dailyReports,
        attendanceRecords,
        siteVisits,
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
