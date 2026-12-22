/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type UserCredential,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import { apiUrl } from './apiBase';

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const googleAuthProvider = new GoogleAuthProvider();
googleAuthProvider.setCustomParameters({ prompt: 'select_account' });

export function isEmbeddedIframe(): boolean {
  try {
    return typeof window !== 'undefined' && window.self !== window.top;
  } catch {
    return true;
  }
}

export function formatFirebaseAuthError(err: unknown): string {
  const code = (err as { code?: string })?.code || '';
  switch (code) {
    case 'auth/popup-blocked':
      return isEmbeddedIframe()
        ? 'Popup bloqué dans la fenêtre intégrée. Ouvrez l’application dans un nouvel onglet pour continuer avec Google.'
        : 'Popup bloqué par le navigateur. Redirection vers Google en cours…';
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return 'Connexion Google annulée.';
    case 'auth/unauthorized-domain':
      return 'Ce domaine n’est pas autorisé dans Firebase Authentication.';
    case 'auth/network-request-failed':
      return 'Erreur réseau lors de la connexion à Google. Vérifiez votre connexion internet.';
    case 'auth/operation-not-supported-in-this-environment':
      return 'Ce navigateur ne supporte pas la connexion popup. Ouvrez l’application dans Chrome ou Safari.';
    default:
      return (err as Error)?.message || 'Connexion Google annulée ou indisponible.';
  }
}

export type GoogleSignInOutcome =
  | { mode: 'popup'; credential: UserCredential }
  | { mode: 'redirect' };

export const signInWithGoogle = async (): Promise<GoogleSignInOutcome> => {
  try {
    const credential = await signInWithPopup(auth, googleAuthProvider);
    return { mode: 'popup', credential };
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    const shouldFallbackToRedirect =
      code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment';

    if (shouldFallbackToRedirect && !isEmbeddedIframe()) {
      await signInWithRedirect(auth, googleAuthProvider);
      return { mode: 'redirect' };
    }

    throw err;
  }
};

export const consumeGoogleRedirectResult = async (): Promise<UserCredential | null> => {
  try {
    return await getRedirectResult(auth);
  } catch {
    return null;
  }
};

export const logOut = () => signOut(auth);

export async function getFirebaseIdToken(): Promise<string | null> {
  await auth.authStateReady();
  const user = auth.currentUser;
  if (!user) return null;
  return user.getIdToken();
}

export async function authFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const token = await getFirebaseIdToken();
  if (!token) {
    throw new Error('User must be signed in.');
  }
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return fetch(apiUrl(input), { ...init, headers });
}
