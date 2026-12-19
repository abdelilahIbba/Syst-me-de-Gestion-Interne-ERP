/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import { Download, Share, X } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { usePWAInstall } from '../hooks/usePWAInstall';

export const PWAInstallButton: React.FC = () => {
  const { mode, install } = usePWAInstall();
  const { t } = useI18n();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (mode === 'hidden') {
    return null;
  }

  const handleClick = async () => {
    if (mode === 'prompt') {
      await install();
      return;
    }
    setShowIOSGuide((prev) => !prev);
  };

  return (
    <div className="space-y-2">
      <button
        type="button"
        data-testid="pwa-install-button"
        onClick={handleClick}
        aria-expanded={mode === 'ios' ? showIOSGuide : undefined}
        className="w-full flex items-center gap-2.5 px-3.5 py-2.5 min-h-[44px] text-xs font-semibold rounded-[13px] bg-gradient-to-b from-[#0EA5E9] to-[#0284C7] text-[#F4F8FD] border border-[#38BDF8]/40 shadow-[0_4px_12px_-4px_rgba(2,132,199,0.5)] hover:brightness-105 active:scale-[0.97] text-start transition-all cursor-pointer"
      >
        <Download className="w-4 h-4 text-[#E0F2FE] shrink-0" />
        <span className="truncate">{t('pwa.installLabel')}</span>
      </button>

      {mode === 'ios' && showIOSGuide && (
        <div
          role="region"
          aria-label={t('pwa.iosTitle')}
          className="p-3 rounded-[13px] bg-[#0C214A] border border-[#284A87] text-[#DCE8FA] text-[11px] leading-relaxed space-y-1.5"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-white flex items-center gap-1.5 min-w-0">
              <Share className="w-3.5 h-3.5 text-[#7DD3FC] shrink-0" />
              <span className="truncate">{t('pwa.iosTitle')}</span>
            </span>
            <button
              type="button"
              onClick={() => setShowIOSGuide(false)}
              aria-label={t('pwa.closeGuide')}
              className="w-6 h-6 rounded-md hover:bg-white/10 flex items-center justify-center text-[#9DB3D8] hover:text-white shrink-0 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <p>{t('pwa.iosStepShare')}</p>
          <p>{t('pwa.iosStepAdd')}</p>
        </div>
      )}
    </div>
  );
};
