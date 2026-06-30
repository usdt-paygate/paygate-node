import { PayGateError, PaymentNotFoundError } from './errors.js';
import {
  Invoice, CreatePaymentOptions, ResumePaymentResponse,
  Refund, ListRefundsOptions, ListRefundsResponse, RefundSettings, RefundMode,
} from './models.js';

export interface PayGateClientOptions {
  baseUrl: string;
  apiKey: string;
  timeout?: number;
}

export class PayGateClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly timeout: number;

  constructor(options: PayGateClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, '');
    this.apiKey = options.apiKey;
    this.timeout = options.timeout ?? 20_000;
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeout);

    let resp: Response;
    try {
      resp = await fetch(url, {
        method,
        headers: {
          'X-openbcp-Api-Key': this.apiKey,
          'Content-Type': 'application/json',
          'Accept': 'application/json',
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
    } catch (err: unknown) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new PayGateError(`Request timed out after ${this.timeout}ms`);
      }
      throw new PayGateError(`Network error: ${String(err)}`);
    } finally {
      clearTimeout(timer);
    }

    let data: unknown;
    try {
      data = await resp.json();
    } catch {
      data = {};
    }

    if (resp.status === 404) {
      const msg = (data as Record<string, string>)?.message ?? 'not found';
      throw new PaymentNotFoundError(msg);
    }
    if (!resp.ok) {
      const msg = (data as Record<string, string>)?.message ?? `HTTP ${resp.status}`;
      throw new PayGateError(msg, resp.status, data);
    }

    return data as T;
  }

  async createPayment(amountUsdt: string | number, options?: CreatePaymentOptions): Promise<Invoice> {
    const payload: Record<string, unknown> = { amount_usdt: String(amountUsdt) };
    if (options?.external_id !== undefined) payload.external_id = options.external_id;
    if (options?.callback_url !== undefined) payload.callback_url = options.callback_url;
    if (options?.success_url !== undefined) payload.success_url = options.success_url;
    if (options?.metadata !== undefined) payload.metadata = options.metadata;

    return this.request<Invoice>('POST', '/api/v1/payment', payload);
  }

  async getPayment(invoiceId: number): Promise<Invoice> {
    return this.request<Invoice>('GET', `/api/v1/payment/${invoiceId}`);
  }

  async getPaymentStatus(invoiceId: number): Promise<Invoice> {
    const url = `${this.baseUrl}/api/v1/payment/${invoiceId}/status`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeout);

    let resp: Response;
    try {
      resp = await fetch(url, { signal: controller.signal });
    } catch (err: unknown) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new PayGateError(`Request timed out after ${this.timeout}ms`);
      }
      throw new PayGateError(`Network error: ${String(err)}`);
    } finally {
      clearTimeout(timer);
    }

    if (resp.status === 404) throw new PaymentNotFoundError(invoiceId);
    if (!resp.ok) throw new PayGateError(`HTTP ${resp.status}`, resp.status);
    return resp.json() as Promise<Invoice>;
  }

  async pollUntilPaid(
    invoiceId: number,
    options?: { pollIntervalMs?: number; timeoutMs?: number; includePartial?: boolean }
  ): Promise<Invoice> {
    const pollMs = options?.pollIntervalMs ?? 5_000;
    const timeoutMs = options?.timeoutMs ?? 3_600_000;
    const includePartial = options?.includePartial ?? false;

    const paidStatuses = new Set(['PAID', 'OVERPAID']);
    if (includePartial) paidStatuses.add('PARTIAL');

    const deadline = Date.now() + timeoutMs;
    while (true) {
      const invoice = await this.getPayment(invoiceId);
      if (paidStatuses.has(invoice.payment_status)) return invoice;
      if (invoice.payment_status === 'EXPIRED') {
        throw new PayGateError(`Invoice ${invoiceId} expired before payment was received`);
      }
      if (invoice.payment_status === 'CANCELLED') {
        throw new PayGateError(`Invoice ${invoiceId} was cancelled`);
      }
      if (Date.now() >= deadline) {
        throw new PayGateError(
          `pollUntilPaid timed out after ${timeoutMs}ms (invoice ${invoiceId} still ${invoice.payment_status})`
        );
      }
      await new Promise(resolve => setTimeout(resolve, pollMs));
    }
  }

  /**
   * Resume an EXPIRED invoice with partial payment by creating a continuation
   * invoice for the shortfall. Reuses the SAME deposit address — the customer
   * can pay via the old QR/URL or the new payment_url. Both work.
   *
   * When the continuation is paid, the original invoice is automatically marked
   * PAID via cascade and the webhook fires on the ORIGINAL invoice_id. Your
   * webhook handler does NOT need any changes.
   *
   * Idempotent: calling twice returns the existing continuation with
   * `resumed_existing: true`.
   *
   * Throws PayGateError if the invoice is not EXPIRED, has no partial payment,
   * or doesn't belong to your account.
   */
  async resumePayment(invoiceId: number): Promise<ResumePaymentResponse> {
    return this.request<ResumePaymentResponse>('POST', `/api/v1/payment/${invoiceId}/resume`);
  }

  // ── Refund API ──────────────────────────────────────────────────────────

  /**
   * List refunds for the authenticated merchant with optional filters.
   * For multi-tenant platforms — automate refund approval/decline end-to-end
   * without touching the dashboard.
   */
  async listRefunds(options?: ListRefundsOptions): Promise<ListRefundsResponse> {
    const qs = new URLSearchParams();
    qs.set('page',  String(options?.page  ?? 1));
    qs.set('limit', String(options?.limit ?? 50));
    if (options?.status)     qs.set('status', options.status);
    if (options?.type)       qs.set('type', options.type);
    if (options?.invoice_id) qs.set('invoice_id', String(options.invoice_id));
    if (options?.from_date)  qs.set('from_date', options.from_date);
    if (options?.to_date)    qs.set('to_date', options.to_date);
    return this.request<ListRefundsResponse>('GET', `/api/v1/refunds?${qs.toString()}`);
  }

  /** Retrieve a single refund with full detail. */
  async getRefund(refundId: number): Promise<Refund> {
    const body = await this.request<{ status: string; refund: Refund }>(
      'GET', `/api/v1/refunds/${refundId}`,
    );
    return body.refund;
  }

  /** Approve a pending or failed refund — queues for tonight's batch. */
  async approveRefund(refundId: number): Promise<Refund> {
    const body = await this.request<{ status: string; refund: Refund }>(
      'POST', `/api/v1/refunds/${refundId}/approve`,
    );
    return body.refund;
  }

  /** Decline a pending refund — moves to blacklist. Accepts optional reason. */
  async declineRefund(refundId: number, reason?: string): Promise<Refund> {
    const body = await this.request<{ status: string; refund: Refund }>(
      'POST', `/api/v1/refunds/${refundId}/decline`, reason ? { reason } : {},
    );
    return body.refund;
  }

  /** Restore a blacklisted refund — re-queues for next midnight batch. */
  async restoreRefund(refundId: number): Promise<Refund> {
    const body = await this.request<{ status: string; refund: Refund }>(
      'POST', `/api/v1/refunds/${refundId}/restore`,
    );
    return body.refund;
  }

  /** Read current per-type refund mode (underpaid + overpaid). */
  async getRefundSettings(): Promise<RefundSettings> {
    return this.request<RefundSettings>('GET', '/api/v1/settings/refunds');
  }

  /** Update per-type refund mode. Each accepts 'auto' or 'manual'. */
  async updateRefundSettings(opts: { underpaid_mode?: RefundMode; overpaid_mode?: RefundMode }): Promise<RefundSettings> {
    if (!opts.underpaid_mode && !opts.overpaid_mode) {
      throw new Error('At least one of underpaid_mode or overpaid_mode is required');
    }
    return this.request<RefundSettings>('POST', '/api/v1/settings/refunds', opts);
  }
}
