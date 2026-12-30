/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, Suspense, lazy } from 'react';
import { AppProvider, useApp } from './context/AppContext';
import { Header } from './components/Header';
import { Sidebar, NavItemKey } from './components/Sidebar';
import { MobileDeviceSimulator } from './components/MobileDeviceSimulator';
import { AuthGate } from './components/AuthGate';

const DashboardView = lazy(() => import('./components/DashboardView').then((m) => ({ default: m.DashboardView })));
const EmployeesView = lazy(() => import('./components/EmployeesView').then((m) => ({ default: m.EmployeesView })));
const PayrollView = lazy(() => import('./components/PayrollView').then((m) => ({ default: m.PayrollView })));
const ClientsView = lazy(() => import('./components/ClientsView').then((m) => ({ default: m.ClientsView })));
const ProjectsView = lazy(() => import('./components/ProjectsView').then((m) => ({ default: m.ProjectsView })));
const ContractsView = lazy(() => import('./components/ContractsView').then((m) => ({ default: m.ContractsView })));
const InvoicesView = lazy(() => import('./components/InvoicesView').then((m) => ({ default: m.InvoicesView })));
const QuotesView = lazy(() => import('./components/QuotesView').then((m) => ({ default: m.QuotesView })));
const RemindersView = lazy(() => import('./components/RemindersView').then((m) => ({ default: m.RemindersView })));
const ExpensesView = lazy(() => import('./components/ExpensesView').then((m) => ({ default: m.ExpensesView })));
const DailyReportView = lazy(() => import('./components/DailyReportView').then((m) => ({ default: m.DailyReportView })));
const TeamReportsView = lazy(() => import('./components/TeamReportsView').then((m) => ({ default: m.TeamReportsView })));
const SiteVisitsView = lazy(() => import('./components/SiteVisitsView').then((m) => ({ default: m.SiteVisitsView })));
const PlanningView = lazy(() => import('./components/PlanningView').then((m) => ({ default: m.PlanningView })));
const ReportsExportsView = lazy(() => import('./components/ReportsExportsView').then((m) => ({ default: m.ReportsExportsView })));
const UsersAdminView = lazy(() => import('./components/UsersAdminView').then((m) => ({ default: m.UsersAdminView })));
const SettingsView = lazy(() => import('./components/SettingsView').then((m) => ({ default: m.SettingsView })));
const AuditLogView = lazy(() => import('./components/AuditLogView').then((m) => ({ default: m.AuditLogView })));
const GoogleSheetsModal = lazy(() => import('./components/GoogleSheetsModal').then((m) => ({ default: m.GoogleSheetsModal })));
const LoginModal = lazy(() => import('./components/LoginModal').then((m) => ({ default: m.LoginModal })));
import { I18nProvider, useI18n } from './context/I18nContext';
import { TranslationKey } from './i18n/translations';
import { canAccessNav, hasPermission } from './utils/rbac';
import { ShieldAlert, AlertTriangle, Loader2, X } from 'lucide-react';

const viewTitleKeys: Record<NavItemKey, TranslationKey> = {
  dashboard: 'view.dashboard',
  employees: 'view.employees',
  payroll: 'view.payroll',
  clients: 'view.clients',
  projects: 'view.projects',
  contracts: 'view.contracts',
  invoices: 'view.invoices',
  quotes: 'view.quotes',
  reminders: 'view.reminders',
  expenses: 'view.expenses',
  daily_report: 'view.daily_report',
  team_reports: 'view.team_reports',
  site_visits: 'view.site_visits',
  planning: 'view.planning',
  reports_exports: 'view.reports_exports',
  users_admin: 'view.users_admin',
  settings: 'view.settings',
  audit_log: 'view.audit_log',
};

const ALL_NAV_TABS: NavItemKey[] = [
  'dashboard',
  'daily_report',
  'employees',
  'payroll',
  'clients',
  'projects',
  'contracts',
  'invoices',
  'quotes',
  'reminders',
  'expenses',
  'team_reports',
  'site_visits',
  'planning',
  'reports_exports',
  'users_admin',
  'settings',
  'audit_log',
];

function MainLayout() {
  const { currentUser, roles, syncError, clearSyncError } = useApp();
  const { t, tRole, dir } = useI18n();
  const [currentTab, setCurrentTab] = useState<NavItemKey>('dashboard');
  const [isSheetsModalOpen, setIsSheetsModalOpen] = useState(false);
  const [isMobileSimOpen, setIsMobileSimOpen] = useState(false);
  const [isLoginModalOpen, setIsLoginModalOpen] = useState(false);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [accessDeniedPayload, setAccessDeniedPayload] = useState<{
    type: 'redirect' | 'denied';
    tab: NavItemKey;
  } | null>(null);

  const isTabPermitted = (tab: NavItemKey): boolean => {
    if (tab === 'settings' || tab === 'users_admin') {
      return (
        hasPermission(currentUser.role, 'manage_settings', roles) ||
        hasPermission(currentUser.role, 'manage_users', roles) ||
        hasPermission(currentUser.role, 'manage_roles', roles)
      );
    }
    return canAccessNav(tab, currentUser.role, roles);
  };

  // Automatic RBAC route protection: if role/permissions change and currentTab is disallowed, redirect safely
  useEffect(() => {
    if (!isTabPermitted(currentTab)) {
      const fallback = ALL_NAV_TABS.find((tabKey) => isTabPermitted(tabKey)) || 'daily_report';
      setAccessDeniedPayload({ type: 'redirect', tab: currentTab });
      setCurrentTab(fallback);
      const timer = setTimeout(() => setAccessDeniedPayload(null), 5000);
      return () => clearTimeout(timer);
    }
  }, [currentUser.role, roles, currentTab]);

  const handleSelectTab = (tab: NavItemKey) => {
    if (!isTabPermitted(tab)) {
      setAccessDeniedPayload({ type: 'denied', tab });
      setTimeout(() => setAccessDeniedPayload(null), 4500);
      return;
    }
    setAccessDeniedPayload(null);
    setCurrentTab(tab);
  };

  const tabAllowed = isTabPermitted(currentTab);
  const activeRoleLabel = tRole(currentUser.role, currentUser.role);
  const accessDeniedNotice = accessDeniedPayload
    ? t(accessDeniedPayload.type === 'redirect' ? 'access.restrictedRedirect' : 'access.deniedTab', {
        role: activeRoleLabel,
        view: t(viewTitleKeys[accessDeniedPayload.tab]),
      })
    : null;

  return (
    <div dir={dir} className="flex min-h-screen lg:h-screen devnapp-canvas text-[#0D1B38] overflow-x-hidden lg:overflow-hidden font-sans">
      {/* Sidebar Navigation (filters items automatically via RBAC) */}
      <Sidebar
        currentTab={currentTab}
        onSelectTab={handleSelectTab}
        mobileOpen={isMobileMenuOpen}
        onCloseMobile={() => setIsMobileMenuOpen(false)}
        onOpenSheets={() => setIsSheetsModalOpen(true)}
        onToggleMobileSim={() => setIsMobileSimOpen(!isMobileSimOpen)}
        isMobileSimOpen={isMobileSimOpen}
      />

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0 overflow-x-hidden lg:overflow-hidden">
        {/* Top Header */}
        <Header
          activeViewTitle={t(viewTitleKeys[currentTab]) || t('app.systemName')}
          onOpenSheets={() => setIsSheetsModalOpen(true)}
          onToggleMobileSim={() => setIsMobileSimOpen(!isMobileSimOpen)}
          onOpenLogin={() => setIsLoginModalOpen(true)}
          onOpenMobileMenu={() => setIsMobileMenuOpen(true)}
          isMobileSimOpen={isMobileSimOpen}
        />

        {/* Viewport Content */}
        <main className="flex-1 overflow-y-auto overflow-x-hidden p-3 sm:p-6 lg:p-8">
          <div className="max-w-7xl mx-auto space-y-5">
            {syncError && (
              <div
                role="alert"
                className="p-3.5 bg-[#FCE8EC]/95 backdrop-blur-xl border border-[#F3BCC8] text-[#9F1239] rounded-[18px] text-xs flex items-center justify-between gap-2.5 shadow-[inset_0_1px_0_rgba(255,245,247,0.85),0_6px_18px_-8px_rgba(159,18,57,0.18)]"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <AlertTriangle className="w-4 h-4 text-[#BE123C] shrink-0" />
                  <span className="font-medium break-words">{syncError}</span>
                </div>
                <button
                  type="button"
                  onClick={clearSyncError}
                  aria-label={t('common.close')}
                  className="p-1 rounded-full hover:bg-[#F9D6DE] text-[#9F1239] shrink-0 transition-colors"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {accessDeniedNotice && (
              <div className="p-3.5 bg-[#FEF3D6]/90 backdrop-blur-xl border border-[#F2D388] text-[#8F5600] rounded-[18px] text-xs flex items-center gap-2.5 shadow-[inset_0_1px_0_rgba(254,249,231,0.85),0_6px_18px_-8px_rgba(143,86,0,0.18)]">
                <AlertTriangle className="w-4 h-4 text-[#B45309] shrink-0" />
                <span className="font-medium">{accessDeniedNotice}</span>
              </div>
            )}

            {!tabAllowed ? (
              <div className="ios-card border-rose-200/90 p-8 text-center max-w-lg mx-auto my-12 space-y-3">
                <div className="w-12 h-12 rounded-[16px] bg-[#FCE8EC] text-[#9F1239] flex items-center justify-center mx-auto border border-[#F3BCC8] shadow-xs">
                  <ShieldAlert className="w-6 h-6" />
                </div>
                <h3 className="text-base font-bold text-[#0D1B38] tracking-tight">{t('access.unauthorizedTitle')}</h3>
                <p className="text-xs text-[#475D82]">
                  {t('access.unauthorizedDesc', { role: activeRoleLabel })}
                </p>
              </div>
            ) : (
              <Suspense
                fallback={
                  <div className="flex items-center justify-center py-16">
                    <Loader2 className="w-5 h-5 text-[#0284C7] animate-spin" />
                  </div>
                }
              >
                {currentTab === 'dashboard' && <DashboardView onNavigate={handleSelectTab} />}
                {currentTab === 'employees' && <EmployeesView />}
                {currentTab === 'payroll' && <PayrollView />}
                {currentTab === 'clients' && <ClientsView />}
                {currentTab === 'projects' && <ProjectsView />}
                {currentTab === 'contracts' && <ContractsView />}
                {currentTab === 'invoices' && <InvoicesView />}
                {currentTab === 'quotes' && <QuotesView onNavigateToInvoices={() => handleSelectTab('invoices')} />}
                {currentTab === 'reminders' && <RemindersView />}
                {currentTab === 'expenses' && <ExpensesView />}
                {currentTab === 'daily_report' && <DailyReportView />}
                {currentTab === 'team_reports' && <TeamReportsView />}
                {currentTab === 'site_visits' && <SiteVisitsView />}
                {currentTab === 'planning' && <PlanningView />}
                {currentTab === 'reports_exports' && <ReportsExportsView />}
                {currentTab === 'users_admin' && <UsersAdminView />}
                {currentTab === 'settings' && <SettingsView />}
                {currentTab === 'audit_log' && <AuditLogView />}
              </Suspense>
            )}
          </div>
        </main>
      </div>

      {/* Login / Session Switcher Modal */}
      {isLoginModalOpen && (
        <Suspense fallback={null}>
          <LoginModal
            isOpen={isLoginModalOpen}
            onClose={() => setIsLoginModalOpen(false)}
          />
        </Suspense>
      )}

      {/* Google Sheets Architecture & Anti-Injection Modal */}
      {isSheetsModalOpen && (
        <Suspense fallback={null}>
          <GoogleSheetsModal
            isOpen={isSheetsModalOpen}
            onClose={() => setIsSheetsModalOpen(false)}
          />
        </Suspense>
      )}

      {/* Mobile App Simulator (Section 14) */}
      <MobileDeviceSimulator
        isOpen={isMobileSimOpen}
        onClose={() => setIsMobileSimOpen(false)}
      />
    </div>
  );
}

function AppShell() {
  const { authReady, isAuthenticated } = useApp();
  const { t, dir } = useI18n();

  if (!authReady) {
    return (
      <div
        dir={dir}
        className="min-h-screen devnapp-canvas flex items-center justify-center p-6 font-sans"
      >
        <div className="ios-card px-6 py-5 flex items-center gap-3 text-sm font-medium text-[#0D1B38]">
          <Loader2 className="w-5 h-5 text-[#0284C7] animate-spin shrink-0" />
          <span>{t('auth.loadingSession')}</span>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <AuthGate />;
  }

  return <MainLayout />;
}

export default function App() {
  return (
    <I18nProvider>
      <AppProvider>
        <AppShell />
      </AppProvider>
    </I18nProvider>
  );
}
