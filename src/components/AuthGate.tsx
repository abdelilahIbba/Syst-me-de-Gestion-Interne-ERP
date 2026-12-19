/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import { useApp } from '../context/AppContext';
import { useI18n } from '../context/I18nContext';
import { Language } from '../i18n/translations';
import {
  Lock,
  Mail,
  ShieldCheck,
  AlertCircle,
  Loader2,
  Globe,
  KeyRound,
} from 'lucide-react';

export const AuthGate: React.FC = () => {
  const { needsAdminSetup, bootstrapAdminEmail, setupAdmin, login, loginWithGoogle } = useApp();
  const { language, setLanguage, supportedLanguages, t, dir } = useI18n();

  const [email, setEmail] = useState(needsAdminSetup ? bootstrapAdminEmail : '');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSetupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (password.length < 8) {
      setErrorMsg(t('auth.passwordMinLength'));
      return;
    }
    if (password !== confirmPassword) {
      setErrorMsg(t('auth.passwordMismatch'));
      return;
    }
    setSubmitting(true);
    try {
      const res = await setupAdmin(password, confirmPassword);
      if (!res.success) {
        setErrorMsg(res.error || t('login.authFailed'));
      }
    } catch {
      setErrorMsg(t('login.authFailed'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const res = await login(email, password);
      if (!res.success) {
        setErrorMsg(res.error || t('login.authFailed'));
      }
    } catch {
      setErrorMsg(t('login.authFailed'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleLogin = async () => {
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const res = await loginWithGoogle();
      if (!res.success) {
        setErrorMsg(res.error || t('login.authFailed'));
      }
    } catch {
      setErrorMsg(t('login.authFailed'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      dir={dir}
      className="min-h-screen devnapp-canvas flex flex-col items-center justify-center p-4 sm:p-6 font-sans"
    >
      {/* Top Language Switcher */}
      <div className="w-full max-w-md flex justify-end mb-4">
        <div className="flex items-center gap-1.5 bg-[#DCE6F4]/85 border border-[#C6D7EB] rounded-[13px] p-1">
          <Globe className="w-3.5 h-3.5 text-[#0284C7] ms-1" />
          <select
            data-testid="language-switcher"
            value={language}
            onChange={(e) => setLanguage(e.target.value as Language)}
            className="text-xs font-semibold text-[#0D1B38] bg-[#F4F8FD] border border-[#C9D9EC] rounded-[9px] py-1 px-2 focus:outline-hidden focus:ring-2 focus:ring-[#0284C7]/25 cursor-pointer"
            aria-label={t('header.languageSelectAria')}
          >
            {supportedLanguages.map((langOpt) => (
              <option key={langOpt.code} value={langOpt.code}>
                {langOpt.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Main iOS Auth Card */}
      <div className="ios-card w-full max-w-md overflow-hidden">
        {/* DEVNAPP Navy Branded Header */}
        <div className="bg-[#0B1733] p-6 text-[#F4F8FD] border-b border-[#1E3566]">
          <div className="flex items-center gap-3.5">
            <img
              src="/assets/aistudio/devnappLogo_10b7b539.jpg"
              alt="DEVNAPP SARL"
              className="w-12 h-12 rounded-[14px] object-cover border border-[#38BDF8]/40 shadow-sm shrink-0"
            />
            <div>
              <h1 className="text-base font-bold tracking-tight">
                <span className="bg-gradient-to-r from-[#7DD3FC] via-[#BAE6FD] to-[#38BDF8] bg-clip-text text-transparent">
                  {needsAdminSetup ? t('auth.setupTitle') : t('login.title')}
                </span>
              </h1>
              <p className="text-xs text-[#9DB3D8] mt-0.5">{t('login.subtitle')}</p>
            </div>
          </div>
        </div>

        <div className="p-5 sm:p-6 space-y-4">
          {needsAdminSetup && (
            <div className="p-3.5 rounded-[14px] bg-[#DFF0FC] border border-[#A5D3F3] text-[#0C4A6E] text-xs space-y-1">
              <div className="font-bold flex items-center gap-1.5">
                <KeyRound className="w-4 h-4 text-[#0284C7] shrink-0" />
                <span>{t('auth.setupNoticeTitle')}</span>
              </div>
              <p className="leading-relaxed">
                {t('auth.setupNoticeDesc', { email: bootstrapAdminEmail })}
              </p>
            </div>
          )}

          {errorMsg && (
            <div
              role="alert"
              className="p-3 bg-[#FCE8EC] border border-[#F3BCC8] text-[#9F1239] rounded-[14px] text-xs flex items-center gap-2"
            >
              <AlertCircle className="w-4 h-4 text-[#9F1239] shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {needsAdminSetup ? (
            <form onSubmit={handleSetupSubmit} className="space-y-3.5 text-xs">
              <div>
                <label className="block text-[#273B63] font-medium mb-1">
                  {t('auth.setupEmailLabel')}
                </label>
                <div className="ios-well px-3 py-2.5 rounded-[12px] font-mono text-[#0D1B38] font-semibold">
                  {bootstrapAdminEmail}
                </div>
              </div>

              <div>
                <label className="block text-[#273B63] font-medium mb-1">
                  {t('auth.setupPasswordLabel')}
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={t('auth.passwordMinPlaceholder')}
                  className="ios-input w-full p-2.5 font-mono"
                  autoComplete="new-password"
                />
              </div>

              <div>
                <label className="block text-[#273B63] font-medium mb-1">
                  {t('auth.setupConfirmLabel')}
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder={t('auth.passwordMinPlaceholder')}
                  className="ios-input w-full p-2.5 font-mono"
                  autoComplete="new-password"
                />
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="ios-btn-primary w-full py-2.5 px-4 min-h-[42px] flex items-center justify-center gap-2 disabled:opacity-60"
              >
                {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
                <span>{t('auth.setupSubmitBtn')}</span>
              </button>
            </form>
          ) : (
            <form onSubmit={handleLoginSubmit} className="space-y-3.5 text-xs">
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

              <button
                type="submit"
                disabled={submitting}
                className="ios-btn-primary w-full py-2.5 px-4 min-h-[42px] flex items-center justify-center gap-2 disabled:opacity-60"
              >
                {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Lock className="w-4 h-4" />}
                <span>{t('login.submit')}</span>
              </button>

              <div className="relative py-1">
                <div className="absolute inset-0 flex items-center">
                  <div className="w-full border-t border-[#DCE6F3]" />
                </div>
                <div className="relative flex justify-center text-[10px] uppercase tracking-wider">
                  <span className="bg-[#F4F8FD] px-2 text-[#546A8E] font-semibold">ou</span>
                </div>
              </div>

              <button
                type="button"
                onClick={handleGoogleLogin}
                disabled={submitting}
                className="ios-btn-secondary w-full py-2.5 px-4 min-h-[42px] flex items-center justify-center gap-2 text-xs font-semibold disabled:opacity-60"
              >
                <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                  <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
                  <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
                  <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/>
                  <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/>
                </svg>
                <span>Continuer avec Google</span>
              </button>
            </form>
          )}
        </div>

        <div className="bg-[#E6EEF8] px-5 py-3 border-t border-[#CFDDED] text-[11px] text-[#546A8E] flex items-center gap-1.5">
          <ShieldCheck className="w-3.5 h-3.5 text-[#0284C7] shrink-0" />
          <span>{t('login.footerRbac')}</span>
        </div>
      </div>
    </div>
  );
};
