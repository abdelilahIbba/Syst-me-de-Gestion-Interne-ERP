/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import { useApp } from '../context/AppContext';
import { useI18n } from '../context/I18nContext';
import { findRole } from '../utils/rbac';
import {
  Lock,
  Mail,
  CheckCircle2,
  AlertCircle,
  X,
  ShieldCheck,
  LogOut,
  Loader2,
  Eye,
  EyeOff,
  ArrowRight,
} from 'lucide-react';

interface LoginModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const LoginModal: React.FC<LoginModalProps> = ({ isOpen, onClose }) => {
  const { roles, currentUser, login, logout } = useApp();
  const { t, tRole, dir } = useI18n();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const activeRole = findRole(currentUser.role_id || currentUser.role, roles);
  const initials = currentUser.name
    .split(' ')
    .filter(Boolean)
    .map((p) => p[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();
  const logoSrc = `${import.meta.env.BASE_URL}assets/aistudio/devnappLogo_10b7b539.jpg`;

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
    <div
      dir={dir}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 bg-[#0B1733]/50 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4 z-50"
      role="dialog"
      aria-modal="true"
      aria-labelledby="login-modal-title"
    >
      <div className="bg-[#F7FAFE] border border-[#D4E0F0] rounded-t-[28px] sm:rounded-[24px] max-w-[440px] w-full max-h-[92dvh] flex flex-col overflow-hidden shadow-[0_24px_64px_-16px_rgba(6,14,32,0.4)]">
        {/* Mobile grab handle */}
        <div className="sm:hidden pt-3 pb-1 flex justify-center bg-white">
          <div className="w-10 h-1 rounded-full bg-[#C9D8EB]" aria-hidden="true" />
        </div>

        {/* Clean Header */}
        <div className="bg-white px-5 sm:px-6 pt-3 sm:pt-5 pb-4 flex items-center justify-between gap-3 border-b border-[#E4ECF6] shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <img
              src={logoSrc}
              alt="DEVNAPP SARL"
              referrerPolicy="no-referrer"
              className="w-10 h-10 rounded-xl object-cover ring-1 ring-[#D4E0F0] shrink-0"
            />
            <div className="min-w-0">
              <h2 id="login-modal-title" className="text-base font-semibold text-[#0B1733] truncate">
                {t('login.title')}
              </h2>
              <p className="text-xs text-[#5B7092] truncate">{t('login.subtitle')}</p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="w-10 h-10 rounded-xl hover:bg-[#EDF3FA] flex items-center justify-center text-[#5B7092] hover:text-[#0B1733] transition-colors shrink-0 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="px-5 sm:px-6 py-5 space-y-5 overflow-y-auto flex-1">
          {/* Active Session Row (unboxed metadata, hairline bottom divider) */}
          <div className="pb-5 border-b border-[#E4ECF6] flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-11 h-11 rounded-xl bg-[#0B1733] text-white flex items-center justify-center font-semibold text-sm shrink-0">
                {initials || 'U'}
              </div>
              <div className="min-w-0">
                <div className="text-sm font-semibold text-[#0B1733] truncate">
                  {currentUser.name}
                </div>
                <div className="text-xs text-[#5B7092] truncate">
                  <span>{currentUser.email}</span>
                  <span className="mx-1.5" aria-hidden="true">·</span>
                  <span className="font-medium text-[#0284C7]">
                    {tRole(activeRole?.key || currentUser.role, activeRole?.name || currentUser.role)}
                  </span>
                </div>
              </div>
            </div>

            <button
              type="button"
              disabled={submitting}
              onClick={handleLogout}
              className="min-h-[40px] px-3.5 rounded-xl bg-[#FDF2F4] hover:bg-[#FBE4E9] border border-[#F2C6D0] text-[#9F1239] text-xs font-semibold flex items-center gap-1.5 shrink-0 transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>{t('auth.logoutBtn')}</span>
            </button>
          </div>

          {errorMsg && (
            <div
              role="alert"
              className="p-3.5 bg-[#FDF2F4] border border-[#F2C6D0] text-[#9F1239] rounded-xl text-[13px] flex items-start gap-2.5"
            >
              <AlertCircle className="w-4 h-4 text-[#9F1239] shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {successMsg && (
            <div className="p-3.5 bg-[#EDF9F3] border border-[#B7E4CB] text-[#0E6245] rounded-xl text-[13px] flex items-center gap-2.5">
              <CheckCircle2 className="w-4 h-4 text-[#0E6245] shrink-0" />
              <span>{successMsg}</span>
            </div>
          )}

          {/* Switch Account Form */}
          <form onSubmit={handleCredentialsLogin} className="space-y-4">
            <h3 className="text-sm font-semibold text-[#0B1733]">
              {t('auth.switchAccountTitle')}
            </h3>

            <div>
              <label
                htmlFor="modal-login-email"
                className="block text-[13px] font-medium text-[#1E3357] mb-1.5"
              >
                {t('login.emailLabel')}
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-[#647B9E] absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="modal-login-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder={t('login.emailPlaceholder')}
                  autoComplete="username"
                  inputMode="email"
                  className="w-full h-12 ps-10 pe-4 rounded-xl bg-white border border-[#C9D8EB] text-base sm:text-sm text-[#0D1B38] placeholder:text-[#7E92B0] transition-colors focus:outline-none focus:border-[#0284C7] focus:ring-4 focus:ring-[#0284C7]/12"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="modal-login-password"
                className="block text-[13px] font-medium text-[#1E3357] mb-1.5"
              >
                {t('login.passwordLabel')}
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-[#647B9E] absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="modal-login-password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={t('login.passwordPlaceholder')}
                  autoComplete="current-password"
                  className="w-full h-12 ps-10 pe-12 rounded-xl bg-white border border-[#C9D8EB] text-base sm:text-sm text-[#0D1B38] placeholder:text-[#7E92B0] transition-colors focus:outline-none focus:border-[#0284C7] focus:ring-4 focus:ring-[#0284C7]/12"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? t('login.hidePassword') : t('login.showPassword')}
                  className="absolute end-1 top-1/2 -translate-y-1/2 w-10 h-10 rounded-lg flex items-center justify-center text-[#647B9E] hover:text-[#0B1733] hover:bg-[#EDF3FA] transition-colors cursor-pointer"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full h-12 px-5 rounded-xl bg-[#0284C7] hover:bg-[#0369A1] text-white text-sm font-semibold flex items-center justify-center gap-2 shadow-[0_8px_20px_-8px_rgba(2,132,199,0.55)] transition-all active:scale-[0.985] disabled:opacity-60 cursor-pointer"
            >
              {submitting ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <>
                  <span>{t('login.submit')}</span>
                  <ArrowRight className={`w-4 h-4 ${dir === 'rtl' ? 'rotate-180' : ''}`} />
                </>
              )}
            </button>
          </form>
        </div>

        {/* Clean Footer */}
        <div className="bg-white px-5 sm:px-6 py-3.5 border-t border-[#E4ECF6] text-xs text-[#5B7092] flex items-center justify-between gap-3 shrink-0">
          <span className="flex items-center gap-1.5 min-w-0">
            <ShieldCheck className="w-4 h-4 text-[#0284C7] shrink-0" />
            <span className="truncate">{t('login.footerRbac')}</span>
          </span>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[38px] px-4 rounded-xl bg-[#EDF3FA] hover:bg-[#DFE9F6] text-[#1E3357] text-xs font-semibold transition-colors shrink-0 cursor-pointer whitespace-nowrap"
          >
            {t('common.close')}
          </button>
        </div>
      </div>
    </div>
  );
};
