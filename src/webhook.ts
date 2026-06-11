import { createHmac, timingSafeEqual } from 'node:crypto';
import { WebhookVerificationError } from './errors.js';

export const SIGNATURE_HEADER = 'x-openbcp-signature';
export const TIMESTAMP_HEADER = 'x-openbcp-timestamp';

export function verifyWebhook(
  payload: Buffer | string,
  signature: string,
  timestamp: string | number,
  apiKey: string,
  options?: { maxAgeSec?: number }
): void {
  const maxAgeSec = options?.maxAgeSec ?? 300;
  const sig = signature.trim().toLowerCase();

  if (sig.length !== 64) {
    throw new WebhookVerificationError('Invalid signature format — expected 64 hex characters');
  }

  const ts = typeof timestamp === 'string' ? parseInt(timestamp, 10) : timestamp;
  if (isNaN(ts)) {
    throw new WebhookVerificationError('Invalid timestamp');
  }

  const now = Math.floor(Date.now() / 1000);
  const age = Math.abs(now - ts);
  if (age > maxAgeSec) {
    throw new WebhookVerificationError(
      `Webhook timestamp outside replay window (${age}s ago, max ${maxAgeSec}s)`
    );
  }

  const body = typeof payload === 'string' ? Buffer.from(payload, 'utf8') : payload;
  const prefix = Buffer.from(`${ts}.`, 'ascii');
  const msg = Buffer.concat([prefix, body]);

  const expected = createHmac('sha256', apiKey).update(msg).digest('hex');

  // constant-time comparison
  const expectedBuf = Buffer.from(expected, 'utf8');
  const sigBuf = Buffer.from(sig, 'utf8');
  if (expectedBuf.length !== sigBuf.length || !timingSafeEqual(expectedBuf, sigBuf)) {
    throw new WebhookVerificationError('Webhook signature mismatch');
  }
}
