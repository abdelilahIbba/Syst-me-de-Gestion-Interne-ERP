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
  initialClients,
  initialContracts,
  initialDailyReports,
  initialAttendanceRecords,
  initialEmployeeHistory,
  initialEmployees,
  initialExpenseCategories,
  initialExpenses,
  initialInvoices,
  initialPayments,
  initialPayrolls,
  initialProjects,
  initialQuotes,
  initialSettings,
  initialSiteVisits,
  initialUsers,
  initialAuditLogs,
  initialRoles,
} from '../data/mockData';
import {
  PayrollVariableUpdates,
  buildMonthlyPayrollBatch,
  calculateInvoiceTotals,
  recalculatePayrollRecord,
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
  addEmployee: (emp: Omit<Employee, 'id'>) => Promise<{ success: boolean; employee?: Employee; error?: string }>;
  updateEmployee: (
    id: string,
    emp: Partial<Employee>,
    motif?: string
  ) => Promise<{ success: boolean; employee?: Employee; error?: string }>;
  deactivateEmployee: (id: string) => Promise<{ success: boolean; employee?: Employee; error?: string }>;
  reactivateEmployee: (id: string) => Promise<{ success: boolean; employee?: Employee; error?: string }>;
  deleteEmployee: (id: string) => Promise<{ success: boolean; error?: string }>;
  generateMonthlyPayroll: (monthStr: string) => { created: number; updated: number; preserved: number };
  updatePayroll: (
    payrollId: string,
    updates: PayrollVariableUpdates
  ) => { success: boolean; error?: string; payroll?: Payroll };
  validatePayroll: (payrollId: string) => void;
  markPayrollPaid: (payrollId: string) => void;

  // Clients, Projects, Contracts
  clients: Client[];
  projects: Project[];
  contracts: Contract[];
  addClient: (client: Omit<Client, 'id' | 'code_client'>) => { success: boolean; error?: string; client?: Client };
  updateClient: (id: string, client: Partial<Client>) => { success: boolean; error?: string };
  deleteClient: (id: string) => { success: boolean; error?: string };
  importClients: (items: Omit<Client, 'id' | 'code_client'>[]) => { imported: number; skipped: number; clients: Client[] };
  addProject: (proj: Omit<Project, 'id'>) => Project;
  updateProject: (id: string, proj: Partial<Project>) => void;
  addContract: (contract: Omit<Contract, 'id' | 'numero_contrat'>) => Contract;
  updateContract: (id: string, contract: Partial<Contract>) => void;
  runRecurringMaintenanceBilling: () => number;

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
  saveDailyReport: (report: Partial<DailyReport> & { employee_id: string; date: string }) => DailyReport;
  validateDailyReport: (reportId: string, comment?: string) => void;
  markGroupAttendance: (entries: GroupAttendanceEntry[]) => { created: number; updated: number };
  saveSiteVisit: (visit: Partial<SiteVisit> & { employee_id: string; client_id: string; date: string }) => SiteVisit;
  validateSiteVisit: (visitId: string) => void;

  // Google Sheets & server persistence integration state
  sheetsSyncStatus: 'synced' | 'syncing' | 'error';
  sheetsSyncMode: 'idle' | 'webhook' | 'local_persisted' | 'error';
  sheetsSyncMessage: string | null;
  lastSheetsSync: string;
  syncWithGoogleSheets: () => Promise<void>;
  offlineQueueCount: number;
  setOfflineQueueCount: (count: number) => void;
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

  const [clients, setClients] = useState<Client[]>([]);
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
      // Note: employees & employeeHistory persist directly via /api/employees REST endpoints
      if (can('manage_payroll')) payload.payrolls = payrolls;
      if (can('manage_clients')) payload.clients = clients;
      if (can('manage_projects')) payload.projects = projects;
      if (can('manage_contracts')) payload.contracts = contracts;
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
      if (can('fill_daily_report')) payload.dailyReports = dailyReports;
      if (can('manage_team_reports')) payload.attendanceRecords = attendanceRecords;
      if (can('manage_site_visits')) payload.siteVisits = siteVisits;

      if (Object.keys(payload).length === 0) {
        pendingSyncWriteRef.current = false;
        return;
      }
      try {
        await apiRequest('/api/erp/sync', {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
      } catch {
        // Keep UI responsive; manual sync surfaces connectivity issues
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
    payrolls,
    clients,
    projects,
    contracts,
    invoices,
    quotes,
    payments,
    expenses,
    expenseCategories,
    dailyReports,
    attendanceRecords,
    siteVisits,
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

  const generateMonthlyPayroll = (monthStr: string) => {
    // RH-4: Génération / rafraîchissement de la paie mensuelle sans écraser les bulletins validés/payés
    // ni les primes/heures sup/avances/retenues déjà saisies sur les brouillons.
    const result = buildMonthlyPayrollBatch({
      monthStr,
      employees,
      siteVisits,
      existingPayrolls: payrolls,
      settings,
    });

    setPayrolls(result.payrolls);
    logAction('créer', 'Payrolls', monthStr, null, {
      created: result.created,
      updated: result.updated,
      preserved: result.preserved,
    });

    return {
      created: result.created,
      updated: result.updated,
      preserved: result.preserved,
    };
  };

  const updatePayroll = (payrollId: string, updates: PayrollVariableUpdates) => {
    const target = payrolls.find((p) => p.id === payrollId);
    if (!target) {
      return { success: false, error: 'Bulletin introuvable.' };
    }
    const emp = employees.find((e) => e.id === target.employee_id);
    const res = recalculatePayrollRecord({
      payroll: target,
      employee: emp,
      updates,
      settings,
    });
    if (!res.success || !res.payroll) {
      return res;
    }

    const updatedPayroll = res.payroll;
    setPayrolls((prev) => prev.map((p) => (p.id === payrollId ? updatedPayroll : p)));
    logAction('modifier', 'Payrolls', payrollId, target, updatedPayroll);
    return { success: true, payroll: updatedPayroll };
  };

  const validatePayroll = (payrollId: string) => {
    // RH-6 & CH-3: Brouillon -> validée -> payée. À la validation, une ligne Expenses (catégorie Salaires)
    // est créée automatiquement (source = paie, payroll_id)
    const target = payrolls.find((p) => p.id === payrollId);
    if (!target || target.statut !== 'brouillon') return;

    const emp = employees.find((e) => e.id === target.employee_id);
    const expId = `EXP-${Date.now().toString().slice(-6)}`;

    // Create automatic Expense
    const autoExpense: Expense = {
      id: expId,
      date: new Date().toISOString().split('T')[0],
      categorie_id: 'CAT-001', // Salaires
      libelle: `Salaire ${target.mois} - ${emp ? emp.prenom + ' ' + emp.nom : target.employee_id}`,
      fournisseur: emp ? `${emp.prenom} ${emp.nom}` : 'Salarié',
      montant_ht: target.salaire_brut,
      tva: 0,
      montant_ttc: target.salaire_brut,
      mode_paiement: emp?.mode_paiement || 'virement',
      recurrente: true,
      periodicite: 'mensuelle',
      source: 'paie',
      payroll_id: target.id,
      statut: 'validée',
      valide_par: currentUser.name,
      created_at: new Date().toISOString().split('T')[0],
    };

    setExpenses((prev) => [autoExpense, ...prev]);

    setPayrolls((prev) =>
      prev.map((p) => (p.id === payrollId ? { ...p, statut: 'validée', expense_id: expId } : p))
    );

    logAction('valider', 'Payrolls', payrollId, target, { statut: 'validée', expense_id: expId });
  };

  const markPayrollPaid = (payrollId: string) => {
    setPayrolls((prev) =>
      prev.map((p) =>
        p.id === payrollId
          ? { ...p, statut: 'payée', date_paiement: new Date().toISOString().split('T')[0] }
          : p
      )
    );
    logAction('paiement', 'Payrolls', payrollId, null, { statut: 'payée' });
  };

  // Clients, Projects, Contracts
  const addClient = (clientData: Omit<Client, 'id' | 'code_client'>) => {
    // CL-1: Détection des doublons (ICE, nom)
    const normalizedName = clientData.raison_sociale.trim().toLowerCase();
    const existingName = clients.find(
      (c) => c.raison_sociale.trim().toLowerCase() === normalizedName
    );
    if (existingName) {
      return { success: false, error: `Un client nommé "${clientData.raison_sociale}" existe déjà.` };
    }

    if (clientData.ice && clientData.ice !== '000000000000000') {
      const existingIce = clients.find((c) => c.ice === clientData.ice);
      if (existingIce) {
        return { success: false, error: `Un client avec le numéro ICE ${clientData.ice} existe déjà (${existingIce.raison_sociale}).` };
      }
    }

    const code = 'CLI-' + clientData.raison_sociale.slice(0, 8).toUpperCase().replace(/[^A-Z0-9]/g, '');
    const newClient: Client = {
      ...clientData,
      id: `CLI-${Date.now().toString().slice(-5)}`,
      code_client: code,
      raison_sociale: sanitizeForSheet(clientData.raison_sociale),
      contact_nom: sanitizeForSheet(clientData.contact_nom),
      date_creation: new Date().toISOString().split('T')[0],
    };
    setClients((prev) => [newClient, ...prev]);
    logAction('créer', 'Clients', newClient.id, null, newClient);
    return { success: true, client: newClient };
  };

  const updateClient = (id: string, clientUpdates: Partial<Client>): { success: boolean; error?: string } => {
    const target = clients.find((c) => c.id === id);
    if (!target) {
      return { success: false, error: 'Client introuvable.' };
    }

    if (clientUpdates.raison_sociale !== undefined) {
      const normalizedName = clientUpdates.raison_sociale.trim().toLowerCase();
      if (!normalizedName) {
        return { success: false, error: 'La raison sociale est obligatoire.' };
      }
      const dupName = clients.find(
        (c) => c.id !== id && c.raison_sociale.trim().toLowerCase() === normalizedName
      );
      if (dupName) {
        return { success: false, error: `Un client nommé "${clientUpdates.raison_sociale}" existe déjà.` };
      }
    }

    if (clientUpdates.ice !== undefined) {
      const trimmedIce = clientUpdates.ice.trim();
      if (trimmedIce && trimmedIce !== '000000000000000') {
        const dupIce = clients.find((c) => c.id !== id && c.ice.trim() === trimmedIce);
        if (dupIce) {
          return { success: false, error: `Un client avec le numéro ICE ${trimmedIce} existe déjà (${dupIce.raison_sociale}).` };
        }
      }
    }

    const sanitizedUpdates: Partial<Client> = {
      ...clientUpdates,
      ...(clientUpdates.raison_sociale !== undefined
        ? { raison_sociale: sanitizeForSheet(clientUpdates.raison_sociale.trim()) }
        : {}),
      ...(clientUpdates.contact_nom !== undefined
        ? { contact_nom: sanitizeForSheet(clientUpdates.contact_nom.trim()) }
        : {}),
    };

    setClients((prev) => prev.map((c) => (c.id === id ? { ...c, ...sanitizedUpdates } : c)));
    logAction('modifier', 'Clients', id, target, sanitizedUpdates);
    return { success: true };
  };

  const deleteClient = (id: string): { success: boolean; error?: string } => {
    const target = clients.find((c) => c.id === id);
    if (!target) {
      return { success: false, error: 'Client introuvable.' };
    }

    const check = canDeleteClientSafely(id, projects, contracts, invoices);
    if (!check.allowed) {
      return {
        success: false,
        error: `Impossible de supprimer "${target.raison_sociale}" : ${check.counts.projects} projet(s), ${check.counts.contracts} contrat(s) et ${check.counts.invoices} facture(s) sont liés.`,
      };
    }

    setClients((prev) => prev.filter((c) => c.id !== id));
    logAction('supprimer', 'Clients', id, target, null);
    return { success: true };
  };

  const importClients = (items: Omit<Client, 'id' | 'code_client'>[]) => {
    const existingNames = new Set(clients.map((c) => c.raison_sociale.trim().toLowerCase()));
    const existingIces = new Set(
      clients.map((c) => c.ice.trim()).filter((ice) => Boolean(ice) && ice !== '000000000000000')
    );

    const stamp = Date.now().toString().slice(-6);
    const created: Client[] = [];
    let skipped = 0;

    items.forEach((raw, idx) => {
      const nameKey = raw.raison_sociale.trim().toLowerCase();
      const iceTrim = raw.ice.trim();
      const meaningfulIce = iceTrim && iceTrim !== '000000000000000' ? iceTrim : '';

      if (!nameKey || existingNames.has(nameKey) || (meaningfulIce && existingIces.has(meaningfulIce))) {
        skipped++;
        return;
      }

      const codeSlug = raw.raison_sociale.slice(0, 6).toUpperCase().replace(/[^A-Z0-9]/g, '') || 'IMP';
      const newClient: Client = {
        ...raw,
        id: `CLI-IMP-${stamp}-${idx + 1}`,
        code_client: `CLI-${codeSlug}-${String(idx + 1).padStart(2, '0')}`,
        raison_sociale: sanitizeForSheet(raw.raison_sociale.trim()),
        contact_nom: sanitizeForSheet(raw.contact_nom.trim()),
        notes: sanitizeForSheet(raw.notes || ''),
      };
      existingNames.add(nameKey);
      if (meaningfulIce) existingIces.add(meaningfulIce);
      created.push(newClient);
    });

    if (created.length > 0) {
      setClients((prev) => [...created, ...prev]);
      logAction('créer', 'Clients', `IMPORT-${stamp}`, null, { imported: created.length, skipped });
    }

    return { imported: created.length, skipped, clients: created };
  };

  const addProject = (projData: Omit<Project, 'id'>) => {
    const newProj: Project = {
      ...projData,
      id: `PRJ-${Date.now().toString().slice(-5)}`,
      nom_systeme: sanitizeForSheet(projData.nom_systeme),
    };
    setProjects((prev) => [newProj, ...prev]);
    logAction('créer', 'Projects', newProj.id, null, newProj);
    return newProj;
  };

  const updateProject = (id: string, projUpdates: Partial<Project>) => {
    const target = projects.find((p) => p.id === id);
    if (!target) return;
    setProjects((prev) => prev.map((p) => (p.id === id ? { ...p, ...projUpdates } : p)));
    logAction('modifier', 'Projects', id, target, projUpdates);
  };

  const addContract = (contractData: Omit<Contract, 'id' | 'numero_contrat'>) => {
    const year = new Date().getFullYear();
    const nextVal = counters.contract + 1;
    setCounters((prev) => ({ ...prev, contract: nextVal }));
    const num = `CTR-${year}-${String(nextVal).padStart(3, '0')}`;

    const newContract: Contract = {
      ...contractData,
      id: `CTR-${Date.now().toString().slice(-5)}`,
      numero_contrat: num,
    };
    setContracts((prev) => [newContract, ...prev]);
    logAction('créer', 'Contracts', newContract.id, null, newContract);
    return newContract;
  };

  const updateContract = (id: string, contractUpdates: Partial<Contract>) => {
    const target = contracts.find((c) => c.id === id);
    if (!target) return;
    setContracts((prev) => prev.map((c) => (c.id === id ? { ...c, ...contractUpdates } : c)));
    logAction('modifier', 'Contracts', id, target, contractUpdates);
  };

  const runRecurringMaintenanceBilling = () => {
    // CL-6: Facturation récurrente automatique
    const today = new Date().toISOString().split('T')[0];
    const dueContracts = contracts.filter(
      (c) => c.statut === 'actif' && c.prochaine_facturation <= today
    );

    let count = 0;
    dueContracts.forEach((c) => {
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

      const draftInv: Invoice = {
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
      };

      setInvoices((prev) => [draftInv, ...prev]);

      // Advance next billing date
      const nextDate = new Date(c.prochaine_facturation);
      if (c.periodicite === 'mensuelle') nextDate.setMonth(nextDate.getMonth() + 1);
      else if (c.periodicite === 'trimestrielle') nextDate.setMonth(nextDate.getMonth() + 3);
      else nextDate.setFullYear(nextDate.getFullYear() + 1);

      updateContract(c.id, { prochaine_facturation: nextDate.toISOString().split('T')[0] });
      count++;
    });

    if (count > 0) {
      logAction('créer', 'Invoices', 'RECURRING_BILLING', null, { invoicesCreated: count });
    }
    return count;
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

  // Daily Reports & Site Visits
  const saveDailyReport = (reportData: Partial<DailyReport> & { employee_id: string; date: string }) => {
    const existingIndex = dailyReports.findIndex(
      (r) => r.employee_id === reportData.employee_id && r.date === reportData.date
    );

    // Calculate total hours
    const tasks = reportData.tasks || [];
    const totalHours = round2(tasks.reduce((sum, t) => sum + (Number(t.heures) || 0), 0));

    let savedReport: DailyReport;

    if (existingIndex >= 0) {
      savedReport = {
        ...dailyReports[existingIndex],
        ...reportData,
        heures_total: totalHours,
        blocages: sanitizeForSheet(reportData.blocages),
        plan_demain: sanitizeForSheet(reportData.plan_demain),
      };
      setDailyReports((prev) =>
        prev.map((r, i) => (i === existingIndex ? savedReport : r))
      );
      logAction('modifier', 'DailyReports', savedReport.id, null, savedReport);
    } else {
      savedReport = {
        id: `REP-${Date.now().toString().slice(-6)}`,
        employee_id: reportData.employee_id,
        date: reportData.date,
        lieu: reportData.lieu || 'bureau',
        heures_total: totalHours,
        blocages: sanitizeForSheet(reportData.blocages),
        plan_demain: sanitizeForSheet(reportData.plan_demain),
        statut: reportData.statut || 'soumis',
        soumis_le: new Date().toISOString().replace('T', ' ').slice(0, 16),
        tasks: tasks.map((t, idx) => ({
          ...t,
          id: t.id || `TSK-${Date.now().toString().slice(-4)}-${idx}`,
          report_id: `REP-${Date.now().toString().slice(-6)}`,
          description: sanitizeForSheet(t.description),
        })),
      };
      setDailyReports((prev) => [savedReport, ...prev]);
      logAction('créer', 'DailyReports', savedReport.id, null, savedReport);
    }
    return savedReport;
  };

  const validateDailyReport = (reportId: string, comment?: string) => {
    setDailyReports((prev) =>
      prev.map((r) =>
        r.id === reportId
          ? {
              ...r,
              statut: 'validé',
              commentaire_manager: comment || r.commentaire_manager,
              valide_par: currentUser.name,
            }
          : r
      )
    );
    logAction('valider', 'DailyReports', reportId, null, { statut: 'validé', comment });
  };

  const markGroupAttendance = (entries: GroupAttendanceEntry[]) => {
    const result = upsertGroupAttendanceBatch(
      attendanceRecords,
      entries,
      currentUser.name || currentUser.email || 'Admin'
    );
    setAttendanceRecords(result.records);
    logAction('modifier', 'Attendance', entries[0]?.date || 'BATCH', null, {
      count: entries.length,
      created: result.created,
      updated: result.updated,
    });
    return { created: result.created, updated: result.updated };
  };

  const saveSiteVisit = (visitData: Partial<SiteVisit> & { employee_id: string; client_id: string; date: string }) => {
    let savedVisit: SiteVisit;
    if (visitData.id) {
      savedVisit = {
        ...(siteVisits.find((v) => v.id === visitData.id)!),
        ...visitData,
        travail_effectue: sanitizeForSheet(visitData.travail_effectue),
      } as SiteVisit;
      setSiteVisits((prev) => prev.map((v) => (v.id === visitData.id ? savedVisit : v)));
      logAction('modifier', 'SiteVisits', savedVisit.id, null, savedVisit);
    } else {
      const newId = `VIS-${Date.now().toString().slice(-6)}`;
      savedVisit = {
        id: newId,
        report_id: visitData.report_id,
        employee_id: visitData.employee_id,
        client_id: visitData.client_id,
        project_id: visitData.project_id,
        contract_id: visitData.contract_id,
        date: visitData.date,
        motif: sanitizeForSheet(visitData.motif || ''),
        heure_depart: visitData.heure_depart || '09:00',
        heure_arrivee: visitData.heure_arrivee || '10:00',
        heure_retour: visitData.heure_retour || '17:00',
        travail_effectue: sanitizeForSheet(visitData.travail_effectue || ''),
        resultat: visitData.resultat || 'résolu',
        problemes: sanitizeForSheet(visitData.problemes),
        materiel_utilise: sanitizeForSheet(visitData.materiel_utilise),
        facturable: !!visitData.facturable,
        montant_facturable: visitData.montant_facturable || 0,
        signature_client_url: visitData.signature_client_url,
        expenses: visitData.expenses || [],
      };
      setSiteVisits((prev) => [savedVisit, ...prev]);
      logAction('créer', 'SiteVisits', newId, null, savedVisit);
    }
    return savedVisit;
  };

  const validateSiteVisit = (visitId: string) => {
    // DP-4: Validation des frais de déplacement -> créent une charge automatique
    const visit = siteVisits.find((v) => v.id === visitId);
    if (!visit) return;

    const validatedExpenses = (visit.expenses || []).map((exp) => {
      if (exp.statut !== 'validé') {
        const expId = `EXP-${Date.now().toString().slice(-6)}-${exp.id}`;
        // Create expense in Déplacements category (CAT-008)
        const autoExp: Expense = {
          id: expId,
          date: visit.date,
          categorie_id: 'CAT-008',
          libelle: `Frais déplacement (${exp.type}) - ${visit.motif}`,
          fournisseur: 'Indemnités collaborateur',
          montant_ht: exp.montant,
          tva: 0,
          montant_ttc: exp.montant,
          mode_paiement: 'espèces',
          recurrente: false,
          source: 'déplacement',
          visit_expense_id: exp.id,
          statut: 'validée',
          valide_par: currentUser.name,
        };
        setExpenses((prev) => [autoExp, ...prev]);
        return { ...exp, statut: 'validé' as const, expense_id: expId };
      }
      return exp;
    });

    setSiteVisits((prev) =>
      prev.map((v) => (v.id === visitId ? { ...v, expenses: validatedExpenses } : v))
    );

    logAction('valider', 'SiteVisits', visitId, null, { expensesCount: validatedExpenses.length });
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
        projects,
        contracts,
        addClient,
        updateClient,
        deleteClient,
        importClients,
        addProject,
        updateProject,
        addContract,
        updateContract,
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
