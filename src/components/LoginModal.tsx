/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import { useApp } from '../context/AppContext';
import { useI18n } from '../context/I18nContext';
import { findRole } from '../utils/rbac';
import {
  Lock,
  Mail,
  CheckCircle2,
  AlertCircle,
  X,
  Shield,
  LogOut,
  Loader2,
} from 'lucide-react';

interface LoginModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const LoginModal: React.FC<LoginModalProps> = ({ isOpen, onClose }) => {
  const { roles, currentUser, login, logout } = useApp();
  const { t, tRole } = useI18n();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  if (!isOpen) return null;

  const activeRole = findRole(currentUser.role_id || currentUser.role, roles);
  const initials = currentUser.name
    .split(' ')
    .filter(Boolean)
    .map((p) => p[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();

  const handleCredentialsLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    setSubmitting(true);
    try {
      const result = await login(email, password);
      if (result.success && result.user) {
        setPassword('');
        setEmail('');
        setSuccessMsg(
          t('login.authSuccess', {
            name: result.user.name,
            role: tRole(result.user.role, result.user.role),
          })
        );
        setTimeout(() => {
          setSuccessMsg(null);
          onClose();
        }, 700);
      } else {
        setErrorMsg(result.error || t('login.authFailed'));
      }
    } catch {
      setErrorMsg(t('login.authFailed'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleLogout = async () => {
    setErrorMsg(null);
    setSubmitting(true);
    try {
      await logout();
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="ios-sheet-backdrop fixed inset-0 flex items-end sm:items-center justify-center p-0 sm:p-4 z-50">
      <div className="ios-sheet rounded-t-[28px] sm:rounded-[26px] max-w-md w-full max-h-[92vh] flex flex-col overflow-hidden">
        {/* Header with DEVNAPP Branding */}
        <div className="bg-[#0B1733] p-4 sm:p-5 text-[#F4F8FD] flex items-center justify-between gap-2 border-b border-[#1E3566] shrink-0">
          <div className="flex items-center gap-3">
            <img
              src="/assets/aistudio/devnappLogo_10b7b539.jpg"
              alt="DEVNAPP SARL"
              className="w-10 h-10 rounded-[13px] object-cover border border-[#38BDF8]/40 shadow-sm shadow-[#0EA5E9]/25"
            />
            <div>
              <div className="text-sm font-bold tracking-wide flex items-center gap-1.5">
                <span className="bg-gradient-to-r from-[#7DD3FC] via-[#BAE6FD] to-[#38BDF8] bg-clip-text text-transparent">
                  {t('login.title')}
                </span>
                <span className="text-[10px] bg-[#10224A] text-[#7DD3FC] border border-[#1E3566] px-1.5 py-0.5 rounded-md font-mono font-bold">
                  AUTH
                </span>
              </div>
              <div className="text-xs text-[#9DB3D8] mt-0.5">{t('login.subtitle')}</div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="w-8 h-8 rounded-full bg-[#132550] hover:bg-[#1B336B] flex items-center justify-center text-[#9DB3D8] hover:text-[#F4F8FD] transition-all active:scale-[0.93]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 sm:p-5 space-y-4 overflow-y-auto flex-1">
          {/* Active Session Summary */}
          <div className="p-3.5 rounded-[18px] bg-[#DFF0FC] border border-[#A5D3F3] flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-[13px] bg-gradient-to-b from-[#0EA5E9] to-[#0284C7] text-[#F4F8FD] flex items-center justify-center font-bold text-xs shrink-0 shadow-xs">
                {initials || 'U'}
              </div>
              <div className="min-w-0">
                <div className="font-semibold text-xs text-[#0D1B38] truncate">
                  {currentUser.name}
                </div>
                <div className="text-[11px] font-mono text-[#035388] truncate">
                  {currentUser.email}
                </div>
                <div className="mt-1">
                  <span
                    className={`inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-sm border uppercase ${
                      activeRole?.badgeColor || 'bg-[#E2EAF5] text-[#1E355E] border-[#B8CAE2]'
                    }`}
                  >
                    <Shield className="w-2.5 h-2.5" />
                    <span>{tRole(activeRole?.key || currentUser.role, activeRole?.name || currentUser.role)}</span>
                  </span>
                </div>
              </div>
            </div>

            <button
              type="button"
              disabled={submitting}
              onClick={handleLogout}
              className="px-3 py-2 bg-[#FCE8EC] hover:bg-[#F8D3DB] border border-[#F3BCC8] text-[#9F1239] rounded-[12px] text-[11px] font-semibold flex items-center gap-1.5 shrink-0 transition-all active:scale-[0.96] disabled:opacity-60"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>{t('auth.logoutBtn')}</span>
            </button>
          </div>

          {errorMsg && (
            <div className="p-3 bg-[#FCE8EC] border border-[#F3BCC8] text-[#9F1239] rounded-[14px] text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-[#9F1239] shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {successMsg && (
            <div className="p-3 bg-[#DCF4E8] border border-[#A7DFC3] text-[#0E6245] rounded-[14px] text-xs flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-[#0E6245] shrink-0" />
              <span>{successMsg}</span>
            </div>
          )}

          {/* Switch Account via Server-Verified Credentials */}
          <form onSubmit={handleCredentialsLogin} className="space-y-3.5 text-xs pt-1 border-t border-[#DCE6F3]">
            <div className="font-semibold text-[#0D1B38] pt-2">
              {t('auth.switchAccountTitle')}
            </div>

            <div>
              <label className="block text-[#273B63] font-medium mb-1 flex items-center gap-1.5">
                <Mail className="w-3.5 h-3.5 text-[#546A8E]" />
                <span>{t('login.emailLabel')}</span>
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder={t('login.emailPlaceholder')}
                className="ios-input w-full p-2.5 font-mono"
                autoComplete="username"
              />
            </div>

            <div>
              <label className="block text-[#273B63] font-medium mb-1 flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5 text-[#546A8E]" />
                <span>{t('login.passwordLabel')}</span>
              </label>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={t('login.passwordPlaceholder')}
                className="ios-input w-full p-2.5 font-mono"
                autoComplete="current-password"
              />
            </div>

            <div className="pt-1">
              <button
                type="submit"
                disabled={submitting}
                className="ios-btn-primary w-full py-2.5 px-4 min-h-[42px] flex items-center justify-center gap-2 disabled:opacity-60"
              >
                {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Lock className="w-4 h-4" />}
                <span>{t('login.submit')}</span>
              </button>
            </div>
          </form>
        </div>

        {/* Footer info */}
        <div className="bg-[#E6EEF8] px-4 sm:px-5 py-3 border-t border-[#CFDDED] text-[11px] text-[#546A8E] flex flex-wrap items-center justify-between gap-2 shrink-0">
          <span className="flex items-center gap-1.5">
            <Shield className="w-3.5 h-3.5 text-[#0284C7] shrink-0" />
            <span>{t('login.footerRbac')}</span>
          </span>
          <button
            type="button"
            onClick={onClose}
            className="ios-btn-secondary px-3.5 py-1.5 text-[11px] font-semibold"
          >
            {t('common.close')}
          </button>
        </div>
      </div>
    </div>
  );
};
