/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { useApp } from '../context/AppContext';
import { useI18n } from '../context/I18nContext';
import { canAccessNav, hasPermission } from '../utils/rbac';
import { PWAInstallButton } from './PWAInstallButton';
import {
  LayoutDashboard,
  Users,
  Banknote,
  Building2,
  FolderGit2,
  FileCheck2,
  Receipt,
  FileText,
  BellRing,
  WalletCards,
  CalendarCheck2,
  CalendarDays,
  ClipboardList,
  MapPin,
  BarChart3,
  ShieldCheck,
  Settings,
  History,
  X,
  RefreshCw,
  FileSpreadsheet,
  Smartphone,
} from 'lucide-react';

export type NavItemKey =
  | 'dashboard'
  | 'employees'
  | 'payroll'
  | 'clients'
  | 'projects'
  | 'contracts'
  | 'invoices'
  | 'quotes'
  | 'reminders'
  | 'expenses'
  | 'daily_report'
  | 'team_reports'
  | 'site_visits'
  | 'planning'
  | 'reports_exports'
  | 'users_admin'
  | 'settings'
  | 'audit_log';

interface SidebarProps {
  currentTab: NavItemKey;
  onSelectTab: (tab: NavItemKey) => void;
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
  onOpenSheets?: () => void;
  onToggleMobileSim?: () => void;
  isMobileSimOpen?: boolean;
}

export const Sidebar: React.FC<SidebarProps> = ({
  currentTab,
  onSelectTab,
  mobileOpen = false,
  onCloseMobile,
  onOpenSheets,
  onToggleMobileSim,
  isMobileSimOpen = false,
}) => {
  const { currentUser, roles, sheetsSyncStatus, syncWithGoogleSheets } = useApp();
  const { t, tRole } = useI18n();

  // Automatic RBAC evaluation against dynamic role permissions matrix
  const canSee = (key: NavItemKey) => {
    if (key === 'settings' || key === 'users_admin') {
      return (
        hasPermission(currentUser.role, 'manage_settings', roles) ||
        hasPermission(currentUser.role, 'manage_users', roles) ||
        hasPermission(currentUser.role, 'manage_roles', roles)
      );
    }
    return canAccessNav(key, currentUser.role, roles);
  };

  const navSections = [
    {
      title: t('nav.section.general'),
      items: [
        { key: 'dashboard' as NavItemKey, label: t('nav.dashboard'), icon: LayoutDashboard, visible: canSee('dashboard') },
      ],
    },
    {
      title: t('nav.section.hr'),
      items: [
        { key: 'employees' as NavItemKey, label: t('nav.employees'), icon: Users, visible: canSee('employees') },
        { key: 'payroll' as NavItemKey, label: t('nav.payroll'), icon: Banknote, visible: canSee('payroll') },
      ],
    },
    {
      title: t('nav.section.crm'),
      items: [
        { key: 'clients' as NavItemKey, label: t('nav.clients'), icon: Building2, visible: canSee('clients') },
        { key: 'projects' as NavItemKey, label: t('nav.projects'), icon: FolderGit2, visible: canSee('projects') },
        { key: 'contracts' as NavItemKey, label: t('nav.contracts'), icon: FileCheck2, visible: canSee('contracts') },
      ],
    },
    {
      title: t('nav.section.billing'),
      items: [
        { key: 'invoices' as NavItemKey, label: t('nav.invoices'), icon: Receipt, visible: canSee('invoices') },
        { key: 'quotes' as NavItemKey, label: t('nav.quotes'), icon: FileText, visible: canSee('quotes') },
        { key: 'reminders' as NavItemKey, label: t('nav.reminders'), icon: BellRing, visible: canSee('reminders') },
        { key: 'expenses' as NavItemKey, label: t('nav.expenses'), icon: WalletCards, visible: canSee('expenses') },
      ],
    },
    {
      title: t('nav.section.activity'),
      items: [
        { key: 'daily_report' as NavItemKey, label: t('nav.daily_report'), icon: CalendarCheck2, visible: canSee('daily_report') },
        { key: 'team_reports' as NavItemKey, label: t('nav.team_reports'), icon: ClipboardList, visible: canSee('team_reports') },
        { key: 'site_visits' as NavItemKey, label: t('nav.site_visits'), icon: MapPin, visible: canSee('site_visits') },
        { key: 'planning' as NavItemKey, label: t('nav.planning'), icon: CalendarDays, visible: canSee('planning') },
        { key: 'reports_exports' as NavItemKey, label: t('nav.reports_exports'), icon: BarChart3, visible: canSee('reports_exports') },
      ],
    },
    {
      title: t('nav.section.admin'),
      items: [
        { key: 'users_admin' as NavItemKey, label: t('nav.users_admin'), icon: ShieldCheck, visible: canSee('users_admin') },
        { key: 'settings' as NavItemKey, label: t('nav.settings'), icon: Settings, visible: canSee('settings') },
        { key: 'audit_log' as NavItemKey, label: t('nav.audit_log'), icon: History, visible: canSee('audit_log') },
      ],
    },
  ];

  const renderSidebarBody = (isMobileDrawer: boolean) => (
    <>
      {/* Brand Header with DEVNAPP Logo */}
      <div className="h-16 lg:h-18 px-4 flex items-center justify-between gap-2 border-b border-[#1E3566]/80 bg-[#09132B]/75 backdrop-blur-xl shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <img
            src="/assets/aistudio/devnappLogo_10b7b539.jpg"
            alt="DEVNAPP SARL"
            className="w-9 h-9 lg:w-10 lg:h-10 rounded-[12px] object-cover border border-[#38BDF8]/40 shadow-[0_4px_12px_rgba(2,132,199,0.28)] shrink-0"
          />
          <div className="min-w-0">
            <div className="text-sm font-extrabold text-[#F4F8FD] tracking-tight truncate flex items-center gap-1.5">
              <span className="bg-gradient-to-r from-[#38BDF8] via-[#7DD3FC] to-[#E0F2FE] bg-clip-text text-transparent">DEVNAPP</span>
              <span className="text-[10px] text-[#90A8CE] font-bold font-mono">SARL</span>
            </div>
            <div className="text-[10px] text-[#38BDF8] font-mono tracking-tight uppercase truncate">{t('app.tagline')}</div>
          </div>
        </div>
        {isMobileDrawer && onCloseMobile && (
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label={t('common.close')}
            className="w-9 h-9 rounded-full bg-[#172D5C]/80 text-[#C6D5EC] hover:text-[#F4F8FD] hover:bg-[#1E3A73] active:scale-[0.92] flex items-center justify-center shrink-0 transition-all"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Navigation Items */}
      <nav className="flex-1 overflow-y-auto overscroll-contain px-3 py-4 space-y-5">
        {navSections.map((section) => {
          const visibleItems = section.items.filter((i) => i.visible);
          if (visibleItems.length === 0) return null;

          return (
            <div key={section.title} className="space-y-1">
              <div className="px-3 text-[11px] font-semibold text-[#7E96BE] uppercase tracking-[0.05em]">
                {section.title}
              </div>
              <div className="space-y-1 mt-1.5">
                {visibleItems.map((item) => {
                  const Icon = item.icon;
                  const isActive = currentTab === item.key;
                  return (
                    <button
                      key={item.key}
                      onClick={() => {
                        onSelectTab(item.key as NavItemKey);
                        if (isMobileDrawer && onCloseMobile) onCloseMobile();
                      }}
                      className={`w-full flex items-center gap-2.5 px-3.5 py-2.5 lg:py-2 min-h-[42px] lg:min-h-[38px] text-[13px] lg:text-xs font-medium rounded-[13px] transition-all duration-150 active:scale-[0.97] text-start ${
                        isActive
                          ? 'bg-gradient-to-b from-[#0EA5E9] to-[#0284C7] text-[#F4F8FD] font-semibold shadow-[0_4px_14px_-2px_rgba(2,132,199,0.45),inset_0_1px_0_rgba(224,242,254,0.32)]'
                          : 'text-[#C6D5EC] hover:bg-[#172D5C]/80 hover:text-[#F4F8FD]'
                      }`}
                    >
                      <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-[#F4F8FD]' : 'text-[#7DA0CE]'}`} />
                      <span className="truncate">{item.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}

        {/* Mobile Quick Tools (exposed inside mobile drawer so nothing is lost on phones) */}
        {isMobileDrawer && (
          <div className="pt-3 border-t border-[#1E3566]/80 space-y-2">
            <button
              type="button"
              onClick={() => syncWithGoogleSheets()}
              className="w-full flex items-center justify-between gap-2 px-3.5 py-2.5 min-h-[42px] text-xs font-medium rounded-[13px] bg-[#11244D] text-[#E4ECF6] border border-[#223F78] hover:bg-[#183166] active:scale-[0.97] transition-all"
            >
              <span className="flex items-center gap-2 truncate">
                <RefreshCw className={`w-3.5 h-3.5 text-[#38BDF8] shrink-0 ${sheetsSyncStatus === 'syncing' ? 'animate-spin' : ''}`} />
                <span className="truncate">Google Sheets</span>
              </span>
              <span className="text-[11px] font-semibold text-[#38BDF8] shrink-0">
                {sheetsSyncStatus === 'syncing' ? t('header.sheetsSyncing') : t('header.sheetsSynced')}
              </span>
            </button>

            {onOpenSheets && (
              <button
                type="button"
                onClick={() => {
                  onCloseMobile?.();
                  onOpenSheets();
                }}
                className="w-full flex items-center gap-2 px-3.5 py-2.5 min-h-[42px] text-xs font-semibold rounded-[13px] bg-[#0C3559]/80 text-[#BAE6FD] border border-[#0284C7]/50 hover:bg-[#0E4470]/80 active:scale-[0.97] text-start transition-all"
              >
                <FileSpreadsheet className="w-4 h-4 text-[#38BDF8] shrink-0" />
                <span className="truncate">{t('header.sheetsWorkbooks')}</span>
              </button>
            )}

            {onToggleMobileSim && (
              <button
                type="button"
                onClick={() => {
                  onCloseMobile?.();
                  onToggleMobileSim();
                }}
                className={`w-full flex items-center gap-2 px-3.5 py-2.5 min-h-[42px] text-xs font-semibold rounded-[13px] border text-start active:scale-[0.97] transition-all ${
                  isMobileSimOpen
                    ? 'bg-gradient-to-b from-[#0EA5E9] to-[#0284C7] text-[#F4F8FD] border-transparent shadow-[inset_0_1px_0_rgba(224,242,254,0.3)]'
                    : 'bg-[#11244D] text-[#E4ECF6] border-[#223F78] hover:bg-[#183166]'
                }`}
              >
                <Smartphone className="w-4 h-4 text-[#38BDF8] shrink-0" />
                <span className="truncate">{t('header.mobileApp')}</span>
              </button>
            )}

            <PWAInstallButton />
          </div>
        )}
      </nav>

      {/* User Info Footer */}
      <div className="p-3 border-t border-[#1E3566]/80 bg-[#09132B]/75 backdrop-blur-xl shrink-0">
        <div className="flex items-center gap-3 px-3 py-2.5 rounded-[16px] bg-[#12254E]/90 border border-[#223E76] shadow-[inset_0_1px_0_rgba(125,211,252,0.12)]">
          <div className="w-8 h-8 rounded-full bg-gradient-to-tr from-[#0284C7]/40 to-[#22D3EE]/30 text-[#7DD3FC] border border-[#38BDF8]/40 flex items-center justify-center font-bold text-xs shrink-0 font-mono">
            {currentUser.name.charAt(0)}
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-xs font-semibold text-[#F4F8FD] truncate">{currentUser.name}</div>
            <div className="text-[10px] text-[#7DD3FC] truncate font-mono">
              {t('sidebar.roleFooter')}: {tRole(currentUser.role, currentUser.role)}
            </div>
          </div>
        </div>
      </div>
    </>
  );

  return (
    <>
      {/* Desktop Fixed Sidebar */}
      <aside className="hidden lg:flex w-64 bg-gradient-to-b from-[#0B1733] via-[#0F2045] to-[#09132B] text-[#C6D5EC] flex-col shrink-0 h-screen border-e border-[#1E3566]/80 shadow-[4px_0_24px_-12px_rgba(11,23,51,0.35)]">
        {renderSidebarBody(false)}
      </aside>

      {/* Mobile Slide-over Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-[#0B1733]/55 backdrop-blur-md transition-opacity"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-72 max-w-[85vw] h-full rounded-e-[28px] overflow-hidden bg-gradient-to-b from-[#0B1733] via-[#0F2045] to-[#09132B] text-[#C6D5EC] flex flex-col border-e border-[#1E3566]/80 shadow-2xl">
            {renderSidebarBody(true)}
          </aside>
        </div>
      )}
    </>
  );
};
