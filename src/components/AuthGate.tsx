/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import { useApp } from '../context/AppContext';
import { useI18n } from '../context/I18nContext';
import { Language } from '../i18n/translations';
import loginBrandBg from '../assets/images/login_brand_architecture_1797700888812.jpg';
import {
  Lock,
  Mail,
  ShieldCheck,
  AlertCircle,
  Clock,
  Loader2,
  Eye,
  EyeOff,
  ArrowRight,
  ExternalLink,
  KeyRound,
} from 'lucide-react';

const SHORT_LANG_LABELS: Record<Language, string> = {
  en: 'EN',
  ar: 'العربية',
  fr: 'FR',
};

interface LanguageControlProps {
  tone: 'dark' | 'light';
  language: Language;
  supportedLanguages: Array<{ code: Language; label: string }>;
  ariaLabel: string;
  onSelect: (code: Language) => void;
}

const LanguageControl: React.FC<LanguageControlProps> = ({
  tone,
  language,
  supportedLanguages,
  ariaLabel,
  onSelect,
}) => (
  <div
    role="group"
    aria-label={ariaLabel}
    className={`inline-flex items-center gap-0.5 p-1 rounded-xl ${
      tone === 'dark'
        ? 'bg-white/10 backdrop-blur-md border border-white/15'
        : 'bg-[#E6EEF8] border border-[#CFDDED]'
    }`}
  >
    {supportedLanguages.map((langOpt) => {
      const active = language === langOpt.code;
      return (
        <button
          key={langOpt.code}
          type="button"
          data-testid={active ? 'language-switcher-active' : `language-option-${langOpt.code}`}
          aria-pressed={active}
          onClick={() => onSelect(langOpt.code)}
          className={`min-h-[38px] px-2.5 sm:px-3 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0EA5E9] ${
            active
              ? 'bg-white text-[#0B1733] shadow-sm'
              : tone === 'dark'
                ? 'text-[#CBD9EE] hover:text-white'
                : 'text-[#475E82] hover:text-[#0B1733]'
          }`}
        >
          {SHORT_LANG_LABELS[langOpt.code]}
        </button>
      );
    })}
  </div>
);

export const AuthGate: React.FC = () => {
  const {
    needsAdminSetup,
    bootstrapAdminEmail,
    setupAdmin,
    login,
    loginWithGoogle,
    authNotice,
    clearAuthNotice,
  } = useApp();
  const { language, setLanguage, supportedLanguages, t, dir } = useI18n();

  const [email, setEmail] = useState(needsAdminSetup ? bootstrapAdminEmail : '');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeTone, setNoticeTone] = useState<'error' | 'waitlist'>('error');
  const [showOpenInNewTab, setShowOpenInNewTab] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [bgFailed, setBgFailed] = useState(false);
  const [logoFailed, setLogoFailed] = useState(false);

  useEffect(() => {
    if (authNotice) {
      setNoticeTone(authNotice.tone);
      setErrorMsg(authNotice.message);
      clearAuthNotice();
    }
  }, [authNotice, clearAuthNotice]);

  const logoSrc = `${import.meta.env.BASE_URL}assets/aistudio/devnappLogo_10b7b539.jpg`;

  const handleSetupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setNoticeTone('error');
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
    setNoticeTone('error');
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
    setNoticeTone('error');
    setShowOpenInNewTab(false);
    setSubmitting(true);
    let navigatingAway = false;
    try {
      const res = await loginWithGoogle();
      if (res.redirected) {
        navigatingAway = true;
        return;
      }
      if (!res.success) {
        if (res.status === 'waitlist_pending') {
          setNoticeTone('waitlist');
          setErrorMsg(
            res.error ||
              'Votre compte Google est en liste d’attente. Un Admin ou Super Admin doit confirmer votre accès.'
          );
        } else {
          setNoticeTone('error');
          setErrorMsg(res.error || t('login.authFailed'));
          if (res.code === 'auth/popup-blocked') {
            setShowOpenInNewTab(true);
          }
        }
      }
    } catch {
      setNoticeTone('error');
      setErrorMsg(t('login.authFailed'));
    } finally {
      if (!navigatingAway) setSubmitting(false);
    }
  };

  const brandFeatures = [
    t('login.featureFinance'),
    t('login.featureOps'),
    t('login.featureField'),
  ];

  return (
    <div
      dir={dir}
      className="min-h-dvh w-full bg-[#0B1733] lg:bg-[#F5F8FC] text-[#0D1B38] flex flex-col lg:grid lg:grid-cols-12"
    >
      {/* Desktop Editorial Brand Panel (lg+) */}
      <aside className="hidden lg:flex lg:col-span-6 xl:col-span-7 relative flex-col justify-between overflow-hidden bg-[#0B1733] text-white p-10 xl:p-14">
        {/* Background architectural image + fallback */}
        {!bgFailed && (
          <img
            src={loginBrandBg}
            alt=""
            aria-hidden="true"
            referrerPolicy="no-referrer"
            onError={() => setBgFailed(true)}
            className="absolute inset-0 w-full h-full object-cover object-center scale-[1.01]"
          />
        )}
        <div
          aria-hidden="true"
          className={
            bgFailed
              ? 'absolute inset-0 bg-gradient-to-br from-[#071024] via-[#0B1733] to-[#123163]'
              : 'absolute inset-0 bg-gradient-to-t from-[#060E20]/95 via-[#0B1733]/70 to-[#0B1733]/45'
          }
        />

        {/* Top Brand Wordmark */}
        <div className="relative z-10 flex items-center gap-3.5">
          {!logoFailed ? (
            <img
              src={logoSrc}
              alt="DEVNAPP SARL"
              referrerPolicy="no-referrer"
              onError={() => setLogoFailed(true)}
              className="w-11 h-11 rounded-xl object-cover ring-1 ring-white/25 shrink-0"
            />
          ) : (
            <div className="w-11 h-11 rounded-xl bg-[#0284C7] text-white flex items-center justify-center font-bold text-sm shrink-0">
              DN
            </div>
          )}
          <div className="min-w-0">
            <div className="text-lg font-bold tracking-tight text-white whitespace-nowrap">
              DEVNAPP SARL
            </div>
            <div className="text-xs text-[#BDD0EC] tracking-wide whitespace-nowrap">
              Internal Management System ERP
            </div>
          </div>
        </div>

        {/* Bottom Editorial Statement */}
        <div className="relative z-10 max-w-xl space-y-7">
          <div className="space-y-4">
            <h2 className="text-[clamp(1.85rem,2.75vw,2.75rem)] font-semibold leading-[1.12] tracking-[-0.025em] text-white [text-wrap:balance]">
              {t('login.brandHeadline')}
            </h2>
            <p className="text-[15px] leading-relaxed text-[#CBD9EE] max-w-lg">
              {t('login.brandSummary')}
            </p>
          </div>

          <ul className="border-t border-white/15 divide-y divide-white/12">
            {brandFeatures.map((label, idx) => (
              <li
                key={label}
                className="py-3.5 flex items-baseline gap-4 text-sm text-[#E2ECF9]"
              >
                <span className="font-mono text-xs text-[#7DD3FC] tabular-nums shrink-0">
                  0{idx + 1}
                </span>
                <span>{label}</span>
              </li>
            ))}
          </ul>

          <div className="flex items-center justify-between gap-4 pt-2 text-xs text-[#9DB3D8]">
            <span dir="ltr">© {new Date().getFullYear()} DEVNAPP SARL</span>
            <span>Casablanca, Morocco</span>
          </div>
        </div>
      </aside>

      {/* Mobile Compact Brand Header (< lg) */}
      <header className="lg:hidden relative overflow-hidden bg-[#0B1733] text-white px-5 pt-6 pb-8 shrink-0">
        {!bgFailed && (
          <img
            src={loginBrandBg}
            alt=""
            aria-hidden="true"
            referrerPolicy="no-referrer"
            onError={() => setBgFailed(true)}
            className="absolute inset-0 w-full h-full object-cover object-center opacity-35"
          />
        )}
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-b from-[#071024]/75 via-[#0B1733]/80 to-[#0B1733]"
        />

        <div className="relative z-10 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            {!logoFailed ? (
              <img
                src={logoSrc}
                alt="DEVNAPP SARL"
                referrerPolicy="no-referrer"
                onError={() => setLogoFailed(true)}
                className="w-10 h-10 rounded-xl object-cover ring-1 ring-white/25 shrink-0"
              />
            ) : (
              <div className="w-10 h-10 rounded-xl bg-[#0284C7] text-white flex items-center justify-center font-bold text-xs shrink-0">
                DN
              </div>
            )}
            <div className="min-w-0">
              <div className="text-[15px] font-bold tracking-tight text-white truncate">
                DEVNAPP SARL
              </div>
              <div className="text-xs text-[#BDD0EC] truncate">
                ERP
              </div>
            </div>
          </div>

          <LanguageControl
            tone="dark"
            language={language}
            supportedLanguages={supportedLanguages}
            ariaLabel={t('header.languageSelectAria')}
            onSelect={setLanguage}
          />
        </div>
      </header>

      {/* Auth Form Surface (Mobile Bottom-Sheet Feel / Desktop Centered Column) */}
      <main className="flex-1 lg:col-span-6 xl:col-span-5 bg-[#F7FAFE] rounded-t-[28px] lg:rounded-none -mt-4 lg:mt-0 relative z-20 flex flex-col justify-between px-5 sm:px-10 lg:px-12 xl:px-16 pt-8 pb-6 sm:py-9 lg:py-10 shadow-[0_-12px_32px_rgba(6,14,32,0.22)] lg:shadow-none">
        {/* Desktop top language row */}
        <div className="hidden lg:flex items-center justify-end">
          <LanguageControl
            tone="light"
            language={language}
            supportedLanguages={supportedLanguages}
            ariaLabel={t('header.languageSelectAria')}
            onSelect={setLanguage}
          />
        </div>

        {/* Centered Form Container */}
        <div className="w-full max-w-[400px] mx-auto lg:my-auto py-1 lg:py-8">
          <div className="mb-7 space-y-1.5">
            <h1 className="text-[26px] sm:text-[30px] font-semibold tracking-[-0.025em] leading-tight text-[#0B1733] [text-wrap:balance]">
              {needsAdminSetup ? t('auth.setupTitle') : t('login.welcomeHeading')}
            </h1>
            <p className="text-sm text-[#4F6587] leading-relaxed">
              {t('login.subtitle')}
            </p>
          </div>

          {needsAdminSetup && (
            <div className="mb-5 p-4 rounded-xl bg-[#E8F3FC] border border-[#BBDDF6] text-[#0C4A6E] text-[13px] space-y-1">
              <div className="font-semibold flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-[#0284C7] shrink-0" />
                <span>{t('auth.setupNoticeTitle')}</span>
              </div>
              <p className="leading-relaxed text-[#14507A]">
                {t('auth.setupNoticeDesc', { email: bootstrapAdminEmail })}
              </p>
            </div>
          )}

          {errorMsg && noticeTone === 'waitlist' && (
            <div
              role="status"
              data-testid="waitlist-notice"
              className="mb-5 p-3.5 bg-[#FFFBEB] border border-[#FDE68A] text-[#92400E] rounded-xl text-[13px] flex items-start gap-2.5"
            >
              <Clock className="w-4 h-4 text-[#B45309] shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <div className="font-semibold text-[#78350F]">Accès en attente de validation</div>
                <span className="leading-snug block">{errorMsg}</span>
              </div>
            </div>
          )}

          {errorMsg && noticeTone === 'error' && (
            <div
              role="alert"
              className="mb-5 p-3.5 bg-[#FDF2F4] border border-[#F2C6D0] text-[#9F1239] rounded-xl text-[13px] space-y-2.5"
            >
              <div className="flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 text-[#9F1239] shrink-0 mt-0.5" />
                <span className="leading-snug">{errorMsg}</span>
              </div>
              {showOpenInNewTab && typeof window !== 'undefined' && (
                <a
                  href={window.location.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-[#E5B3BF] text-[#9F1239] hover:bg-[#FFF5F7] text-xs font-semibold transition-colors"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>Ouvrir dans un nouvel onglet</span>
                </a>
              )}
            </div>
          )}

          {needsAdminSetup ? (
            <form onSubmit={handleSetupSubmit} className="space-y-4">
              <div>
                <label className="block text-[13px] font-medium text-[#1E3357] mb-1.5">
                  {t('auth.setupEmailLabel')}
                </label>
                <div className="h-12 px-3.5 rounded-xl bg-[#EBF1F9] border border-[#D4E0F0] flex items-center font-mono text-sm text-[#0D1B38] font-medium truncate">
                  {bootstrapAdminEmail}
                </div>
              </div>

              <div>
                <label
                  htmlFor="setup-password"
                  className="block text-[13px] font-medium text-[#1E3357] mb-1.5"
                >
                  {t('auth.setupPasswordLabel')}
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-[#647B9E] absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="setup-password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={t('auth.passwordMinPlaceholder')}
                    autoComplete="new-password"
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

              <div>
                <label
                  htmlFor="setup-confirm-password"
                  className="block text-[13px] font-medium text-[#1E3357] mb-1.5"
                >
                  {t('auth.setupConfirmLabel')}
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-[#647B9E] absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="setup-confirm-password"
                    type={showConfirmPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder={t('auth.passwordMinPlaceholder')}
                    autoComplete="new-password"
                    className="w-full h-12 ps-10 pe-12 rounded-xl bg-white border border-[#C9D8EB] text-base sm:text-sm text-[#0D1B38] placeholder:text-[#7E92B0] transition-colors focus:outline-none focus:border-[#0284C7] focus:ring-4 focus:ring-[#0284C7]/12"
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirmPassword((prev) => !prev)}
                    aria-label={showConfirmPassword ? t('login.hidePassword') : t('login.showPassword')}
                    className="absolute end-1 top-1/2 -translate-y-1/2 w-10 h-10 rounded-lg flex items-center justify-center text-[#647B9E] hover:text-[#0B1733] hover:bg-[#EDF3FA] transition-colors cursor-pointer"
                  >
                    {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full h-12 mt-2 px-5 rounded-xl bg-[#0B1733] hover:bg-[#132550] text-white text-sm font-semibold flex items-center justify-center gap-2 transition-all active:scale-[0.985] disabled:opacity-60 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0284C7]"
              >
                {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
                <span>{t('auth.setupSubmitBtn')}</span>
              </button>
            </form>
          ) : (
            <form onSubmit={handleLoginSubmit} className="space-y-4">
              <div>
                <label
                  htmlFor="login-email"
                  className="block text-[13px] font-medium text-[#1E3357] mb-1.5"
                >
                  {t('login.emailLabel')}
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-[#647B9E] absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="login-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder={t('login.emailPlaceholder')}
                    autoComplete="username"
                    inputMode="email"
                    className="w-full h-12 ps-10 pe-4 rounded-xl bg-white border border-[#C9D8EB] text-base sm:text-sm text-[#0D1B38] placeholder:text-[13px] placeholder:text-[#7E92B0] transition-colors focus:outline-none focus:border-[#0284C7] focus:ring-4 focus:ring-[#0284C7]/12"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="login-password"
                  className="block text-[13px] font-medium text-[#1E3357] mb-1.5"
                >
                  {t('login.passwordLabel')}
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-[#647B9E] absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="login-password"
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
                className="w-full h-12 mt-2 px-5 rounded-xl bg-[#0284C7] hover:bg-[#0369A1] text-white text-sm font-semibold flex items-center justify-center gap-2 shadow-[0_8px_20px_-8px_rgba(2,132,199,0.55)] transition-all active:scale-[0.985] disabled:opacity-60 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0284C7]"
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

              <div className="flex items-center gap-3 py-1.5" aria-hidden="true">
                <div className="h-px flex-1 bg-[#DAE5F2]" />
                <span className="text-xs text-[#647B9E] font-medium">{t('login.or')}</span>
                <div className="h-px flex-1 bg-[#DAE5F2]" />
              </div>

              <button
                type="button"
                onClick={handleGoogleLogin}
                disabled={submitting}
                className="w-full h-12 px-5 rounded-xl bg-white hover:bg-[#EFF4FB] border border-[#C9D8EB] text-[#0D1B38] text-sm font-medium flex items-center justify-center gap-2.5 transition-all active:scale-[0.985] disabled:opacity-60 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0284C7]"
              >
                <svg className="w-[18px] h-[18px] shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                  <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
                  <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
                  <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/>
                  <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/>
                </svg>
                <span>{t('login.continueWithGoogle')}</span>
              </button>
            </form>
          )}
        </div>

        {/* Quiet Footer */}
        <footer className="w-full max-w-[400px] mx-auto pt-6 lg:pt-0 border-t border-[#E4ECF6] lg:border-t-0 flex items-center justify-between gap-3 text-xs text-[#5B7092]">
          <span className="flex items-center gap-1.5 min-w-0">
            <ShieldCheck className="w-4 h-4 text-[#0284C7] shrink-0" />
            <span className="truncate">{t('login.footerRbac')}</span>
          </span>
          <span dir="ltr" className="lg:hidden shrink-0">© {new Date().getFullYear()}</span>
        </footer>
      </main>
    </div>
  );
};
