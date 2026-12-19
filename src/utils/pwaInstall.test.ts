/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getInstallMode,
  isIOSDevice,
  isRunningStandalone,
  shouldShowInstallButton,
} from './pwaInstall.ts';

test('isRunningStandalone detects display-mode standalone and iOS navigator.standalone', () => {
  assert.equal(isRunningStandalone({ matchMediaMatches: true, navigatorStandalone: false }), true);
  assert.equal(isRunningStandalone({ matchMediaMatches: false, navigatorStandalone: true }), true);
  assert.equal(isRunningStandalone({ matchMediaMatches: false, navigatorStandalone: false }), false);
  assert.equal(isRunningStandalone({ matchMediaMatches: false }), false);
});

test('isIOSDevice matches iPhone, iPad, iPod, and touch-capable iPadOS Macintosh UA', () => {
  assert.equal(isIOSDevice('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)'), true);
  assert.equal(isIOSDevice('Mozilla/5.0 (iPad; CPU OS 16_0 like Mac OS X)'), true);
  assert.equal(isIOSDevice('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5), true);
  assert.equal(isIOSDevice('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0), false);
  assert.equal(isIOSDevice('Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/120.0'), false);
});

test('shouldShowInstallButton hides when running standalone or already installed', () => {
  assert.equal(
    shouldShowInstallButton({
      isStandalone: true,
      isInstalled: false,
      hasDeferredPrompt: true,
      isIOS: false,
    }),
    false
  );
  assert.equal(
    shouldShowInstallButton({
      isStandalone: true,
      isInstalled: false,
      hasDeferredPrompt: false,
      isIOS: true,
    }),
    false
  );
  assert.equal(
    shouldShowInstallButton({
      isStandalone: false,
      isInstalled: true,
      hasDeferredPrompt: true,
      isIOS: true,
    }),
    false
  );
  assert.equal(
    getInstallMode({
      isStandalone: true,
      isInstalled: false,
      hasDeferredPrompt: true,
      isIOS: true,
    }),
    'hidden'
  );
});

test('shouldShowInstallButton shows prompt on Android/Chromium and ios guide on iOS Safari', () => {
  assert.equal(
    getInstallMode({
      isStandalone: false,
      isInstalled: false,
      hasDeferredPrompt: true,
      isIOS: false,
    }),
    'prompt'
  );
  assert.equal(
    shouldShowInstallButton({
      isStandalone: false,
      isInstalled: false,
      hasDeferredPrompt: true,
      isIOS: false,
    }),
    true
  );

  assert.equal(
    getInstallMode({
      isStandalone: false,
      isInstalled: false,
      hasDeferredPrompt: false,
      isIOS: true,
    }),
    'ios'
  );
  assert.equal(
    shouldShowInstallButton({
      isStandalone: false,
      isInstalled: false,
      hasDeferredPrompt: false,
      isIOS: true,
    }),
    true
  );

  assert.equal(
    getInstallMode({
      isStandalone: false,
      isInstalled: false,
      hasDeferredPrompt: false,
      isIOS: false,
    }),
    'hidden'
  );
});
