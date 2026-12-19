/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export type InstallButtonMode = 'hidden' | 'prompt' | 'ios';

export interface StandaloneCheckInput {
  matchMediaMatches: boolean;
  navigatorStandalone?: boolean;
}

export interface InstallVisibilityInput {
  isStandalone: boolean;
  isInstalled: boolean;
  hasDeferredPrompt: boolean;
  isIOS: boolean;
}

export function isRunningStandalone({
  matchMediaMatches,
  navigatorStandalone,
}: StandaloneCheckInput): boolean {
  return Boolean(matchMediaMatches || navigatorStandalone === true);
}

export function isIOSDevice(userAgent: string, maxTouchPoints = 0): boolean {
  const ua = (userAgent || '').toLowerCase();
  if (/iphone|ipad|ipod/.test(ua)) return true;
  // iPadOS 13+ reports Macintosh UA with touch support
  return /macintosh/.test(ua) && maxTouchPoints > 1;
}

export function getInstallMode(input: InstallVisibilityInput): InstallButtonMode {
  if (input.isStandalone || input.isInstalled) return 'hidden';
  if (input.hasDeferredPrompt) return 'prompt';
  if (input.isIOS) return 'ios';
  return 'hidden';
}

export function shouldShowInstallButton(input: InstallVisibilityInput): boolean {
  return getInstallMode(input) !== 'hidden';
}
