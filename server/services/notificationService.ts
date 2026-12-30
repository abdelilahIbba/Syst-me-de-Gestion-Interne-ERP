/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { PAYLOAD_LIMIT_CONFIG } from '../security.ts';

export type DeliveryMode = 'sent' | 'logged_only' | 'failed';

export interface ReminderDispatchResult {
  deliveryMode: DeliveryMode;
  provider?: string;
  error?: string;
}

type FetchLike = typeof globalThis.fetch;
let customFetcher: FetchLike | null = null;

export function setNotificationFetcherForTests(fetcher: FetchLike | null): void {
  customFetcher = fetcher;
}

function getFetcher(): FetchLike {
  return customFetcher || globalThis.fetch;
}

function isHttpsUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export async function dispatchPaymentReminder(params: {
  type: 'email' | 'whatsapp';
  destinataire: string;
  subject: string;
  message: string;
}): Promise<ReminderDispatchResult> {
  const { type, destinataire, subject, message } = params;
  const recipient = destinataire.trim();

  if (type === 'email') {
    const apiUrl = (process.env.EMAIL_API_URL || '').trim();
    const apiKey = (process.env.EMAIL_API_KEY || '').trim();
    const from = (process.env.EMAIL_FROM || 'noreply@devnapp.ma').trim();
    if (!apiUrl || !apiKey || !recipient) {
      return { deliveryMode: 'logged_only' };
    }
    if (!isHttpsUrl(apiUrl)) {
      return { deliveryMode: 'failed', provider: 'email_api', error: 'EMAIL_API_URL must be HTTPS.' };
    }
    try {
      const res = await getFetcher()(apiUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          from,
          to: [recipient],
          subject,
          text: message,
        }),
        signal: AbortSignal.timeout(PAYLOAD_LIMIT_CONFIG.externalFetchTimeoutMs),
      });
      if (!res.ok) {
        return {
          deliveryMode: 'failed',
          provider: 'email_api',
          error: `Email provider returned HTTP ${res.status}.`,
        };
      }
      return { deliveryMode: 'sent', provider: 'email_api' };
    } catch (err) {
      return {
        deliveryMode: 'failed',
        provider: 'email_api',
        error: err instanceof Error ? err.message : 'Email dispatch failed.',
      };
    }
  }

  // WhatsApp Cloud API / webhook
  const waUrl = (process.env.WHATSAPP_API_URL || '').trim();
  const waToken = (process.env.WHATSAPP_API_TOKEN || '').trim();
  if (!waUrl || !waToken || !recipient) {
    return { deliveryMode: 'logged_only' };
  }
  if (!isHttpsUrl(waUrl)) {
    return { deliveryMode: 'failed', provider: 'whatsapp_api', error: 'WHATSAPP_API_URL must be HTTPS.' };
  }
  try {
    const res = await getFetcher()(waUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${waToken}`,
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: recipient,
        type: 'text',
        text: { body: message },
      }),
      signal: AbortSignal.timeout(PAYLOAD_LIMIT_CONFIG.externalFetchTimeoutMs),
    });
    if (!res.ok) {
      return {
        deliveryMode: 'failed',
        provider: 'whatsapp_api',
        error: `WhatsApp provider returned HTTP ${res.status}.`,
      };
    }
    return { deliveryMode: 'sent', provider: 'whatsapp_api' };
  } catch (err) {
    return {
      deliveryMode: 'failed',
      provider: 'whatsapp_api',
      error: err instanceof Error ? err.message : 'WhatsApp dispatch failed.',
    };
  }
}
