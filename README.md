# @openbcp/paygate — Node.js SDK

Official Node.js / TypeScript SDK for the **openbcp** USDT BEP-20 payment gateway.

> **Requirements: Node.js >= 18** (uses native `fetch` — no polyfills needed)

---

## Install

```bash
npm install @openbcp/paygate
```

Or via JSR:

```bash
npx jsr add @openbcp/paygate
```

---

## Quick Start

```typescript
import { PayGateClient, isPaid } from '@openbcp/paygate';

const client = new PayGateClient({
  baseUrl: 'https://openbcp.com',
  apiKey: process.env.PAYGATE_API_KEY!,
});

// 1. Create a payment invoice for 25 USDT
const invoice = await client.createPayment('25.00', {
  external_id: 'order-9001',
  callback_url: 'https://yoursite.com/webhooks/paygate',
  success_url: 'https://yoursite.com/orders/9001/success',
  metadata: { userId: 'usr_abc123', plan: 'pro' },
});

console.log('Invoice ID:', invoice.invoice_id);
console.log('Deposit address:', invoice.deposit_address);

// 2. Redirect the customer to the hosted payment page
if (invoice.payment_url) {
  // res.redirect(invoice.payment_url);  // Express example
  console.log('Redirect to:', invoice.payment_url);
}

// 3. (Optional) Poll server-side until payment is confirmed
//    Useful for backend flows that don't use webhooks.
const paid = await client.pollUntilPaid(invoice.invoice_id, {
  pollIntervalMs: 5_000,   // check every 5 s (default)
  timeoutMs: 3_600_000,    // give up after 1 h (default)
});

if (isPaid(paid)) {
  console.log('Payment confirmed:', paid.merchant_amount_usdt, 'USDT net');
}
```

---

## Partial & Overpaid Payment Fields

Every status response and webhook now includes amount fields so you can detect underpayment, overpayment, and partial-then-expired scenarios:

```typescript
const invoice = await client.getPaymentStatus(42);

console.log(invoice.amount_usdt);       // '5.000000'   ← expected
console.log(invoice.amount_received);   // '4.000000'   ← actually received
console.log(invoice.shortfall);         // '1.000000'   ← still needed
console.log(invoice.overpaid_by);       // '0.000000'   ← excess (0 when PARTIAL)

import { isPaid, isPartial, isExpired, isCancelled, needsRefund } from '@openbcp/paygate';

isPaid(invoice);       // true for PAID or OVERPAID — safe to fulfil
isPartial(invoice);    // true for PARTIAL — payment incomplete, do NOT fulfil
isExpired(invoice);    // true for EXPIRED
isCancelled(invoice);  // true for CANCELLED
needsRefund(invoice);  // true when EXPIRED/CANCELLED with funds received
```

---

## Resume Payment

When an invoice expires with a partial payment, the merchant can resume it instead of refunding — creating a continuation invoice for the shortfall that reuses the **same deposit address**:

```typescript
try {
  await client.pollUntilPaid(42, { timeoutMs: 900_000 });
} catch (err) {
  // Expired — offer customer a chance to complete payment
  const resumed = await client.resumePayment(42);
  console.log(resumed.amount_usdt);              // '1.000000'  (just the shortfall)
  console.log(resumed.amount_already_received);  // '4.000000'
  console.log(resumed.payment_url);              // share with customer
  console.log(resumed.deposit_address);          // SAME as original

  await sendEmail(customer.email, {
    subject: 'Finish your order',
    body: `Pay the remaining ${resumed.amount_usdt} USDT here: ${resumed.payment_url}`,
  });
}
```

**Cascade behaviour:** when the customer pays the continuation invoice, the original invoice is automatically marked PAID and the webhook fires on the **original `invoice_id`** — your webhook handler does not need any changes.

The method is idempotent: calling it twice returns the same continuation with `resumed_existing: true`.

---

## Webhook Verification (Express)

```typescript
import express from 'express';
import {
  verifyWebhook,
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  WebhookVerificationError,
  type Invoice,
} from '@openbcp/paygate';

const app = express();

// IMPORTANT: parse the body as raw Buffer so the HMAC is computed
// over the exact bytes the gateway signed.
app.post(
  '/webhooks/paygate',
  express.raw({ type: 'application/json' }),
  (req, res) => {
    try {
      verifyWebhook(
        req.body as Buffer,                  // raw body bytes
        req.headers[SIGNATURE_HEADER] as string,
        req.headers[TIMESTAMP_HEADER] as string,
        process.env.PAYGATE_API_KEY!,
        { maxAgeSec: 300 }                   // default replay window
      );
    } catch (err) {
      if (err instanceof WebhookVerificationError) {
        return res.status(400).json({ error: err.message });
      }
      throw err;
    }

    const invoice = JSON.parse((req.body as Buffer).toString('utf8')) as Invoice;

    switch (invoice.payment_status) {
      case 'PAID':
      case 'OVERPAID':
        console.log('Order fulfilled — net:', invoice.merchant_amount_usdt, 'USDT');
        // fulfil order here
        break;
      case 'PARTIAL':
        console.log('Partial payment received');
        break;
      case 'EXPIRED':
        console.log('Invoice expired');
        break;
      case 'CANCELLED':
        console.log('Invoice cancelled');
        break;
    }

    res.sendStatus(200);
  }
);
```

---

## API Reference

### `new PayGateClient(options)`

| Option | Type | Default | Description |
|---|---|---|---|
| `baseUrl` | `string` | — | Gateway base URL, e.g. `https://openbcp.com` |
| `apiKey` | `string` | — | Your merchant API key (`X-openbcp-Api-Key`) |
| `timeout` | `number` | `20000` | Per-request timeout in milliseconds |

### Methods

| Method | Signature | Auth | Description |
|---|---|---|---|
| `createPayment` | `(amountUsdt, options?) => Promise<Invoice>` | Yes | Create a new USDT invoice |
| `getPayment` | `(invoiceId) => Promise<Invoice>` | Yes | Fetch full invoice by ID |
| `getPaymentStatus` | `(invoiceId) => Promise<Invoice>` | No | Public status endpoint (CORS-safe) |
| `pollUntilPaid` | `(invoiceId, options?) => Promise<Invoice>` | Yes | Polls until PAID/OVERPAID or throws |
| `resumePayment` | `(invoiceId) => Promise<ResumePaymentResponse>` | Yes | Resume EXPIRED-with-partial invoice — returns continuation |

#### `createPayment` options (`CreatePaymentOptions`)

| Field | Type | Description |
|---|---|---|
| `external_id` | `string` | Your internal order/reference ID |
| `callback_url` | `string` | URL the gateway POSTs webhook events to |
| `success_url` | `string` | URL customer is redirected to after payment |
| `metadata` | `Record<string, unknown>` | Arbitrary key/value data stored on the invoice. Use this for any custom merchant data including original fiat reference price (e.g. `{ price_eur: 30 }`). |

#### `pollUntilPaid` options

| Field | Type | Default | Description |
|---|---|---|---|
| `pollIntervalMs` | `number` | `5000` | How often to poll (ms) |
| `timeoutMs` | `number` | `3600000` | Stop polling after this many ms |
| `includePartial` | `boolean` | `false` | Resolve on `PARTIAL` as well as `PAID`/`OVERPAID` |

---

## Webhook Payload

The gateway sends a `POST` request with `Content-Type: application/json` and an `Invoice` object as the body. Example payloads for each status:

```json
// PAID
{
  "invoice_id": 1042,
  "deposit_address": "0xAbCd...1234",
  "amount_usdt": "25.00",
  "payment_status": "PAID",
  "network": "BSC",
  "token": "USDT",
  "expires_at": "2026-06-11T15:00:00Z",
  "created_at": "2026-06-11T14:00:00Z",
  "external_id": "order-9001",
  "payment_url": "https://openbcp.com/pay/1042",
  "merchant_amount_usdt": "24.50",
  "platform_fee_usdt": "0.50",
  "transactions": [
    {
      "txid": "0xdeadbeef...",
      "amount_usdt": "25.00",
      "confirmations": 15,
      "required_confirmations": 12,
      "status": "CONFIRMED"
    }
  ]
}

// OVERPAID  — payment_status: "OVERPAID"
// PARTIAL   — payment_status: "PARTIAL"  (transactions present but amount < required)
// EXPIRED   — payment_status: "EXPIRED"  (no transactions)
// CANCELLED — payment_status: "CANCELLED"
```

### Signature verification algorithm

```
key  = Buffer.from(api_key, 'utf8')
msg  = Buffer.concat([Buffer.from(`${timestamp}.`, 'ascii'), rawBodyBytes])
sig  = HMAC-SHA256(key, msg).hexdigest()   // 64 lowercase hex chars
```

Headers sent by the gateway:

| Header | Value |
|---|---|
| `X-openbcp-Signature` | 64-char lowercase hex HMAC-SHA256 |
| `X-openbcp-Timestamp` | Unix timestamp (seconds, integer) |

The SDK's `verifyWebhook()` rejects replays older than `maxAgeSec` (default 300 s).

---

## Error Types

| Class | Extends | When thrown |
|---|---|---|
| `PayGateError` | `Error` | Any API or network error; has `.statusCode` and `.responseBody` |
| `PaymentNotFoundError` | `PayGateError` | Gateway returned 404 for that invoice ID |
| `WebhookVerificationError` | `PayGateError` | Bad signature, expired timestamp, or malformed headers |

---

## Helper Functions

```typescript
import {
  isPaid, isPartial, isPending, isExpired, isCancelled,
  needsRefund, totalConfirmed,
} from '@openbcp/paygate';

isPaid(invoice)         // true for PAID or OVERPAID — safe to fulfil
isPartial(invoice)      // true for PARTIAL — payment incomplete
isPending(invoice)      // true for UNPAID or PARTIAL
isExpired(invoice)      // true for EXPIRED
isCancelled(invoice)    // true for CANCELLED
needsRefund(invoice)    // true when EXPIRED/CANCELLED with funds received
totalConfirmed(invoice) // sum of confirmed tx amounts (prefers amount_received)
```

## Multi-Wallet Payments

A single invoice can receive payments from unlimited wallets. Each transaction's `from_address` is tracked separately. For refund routing:

- **Underpaid + expired:** each unique sender gets their own refund record back to their wallet.
- **Overpaid:** FIFO routing — the wallet that tipped the total past 100% gets the excess portion refunded; any later senders get refunded in full.

---

## License

MIT — see [LICENSE](LICENSE) for details.

## Refund API (Multi-Tenant Platforms)

For SaaS/platform merchants managing payments on behalf of many tenants, the Refund API lets you automate refund approval/decline/notification end-to-end without touching the dashboard.

```typescript
// List pending underpaid refunds
const { count, results } = await client.listRefunds({ status: 'pending', type: 'underpaid' });
console.log(count, 'pending');

// Auto-approve every pending refund programmatically
for (const r of results) {
  await client.approveRefund(r.refund_id);
}

// Configure per-type mode (recommended for platforms):
//   underpaid → auto  (no debate, just refund)
//   overpaid  → manual (may want to offer credit instead)
await client.updateRefundSettings({
  underpaid_mode: 'auto',
  overpaid_mode: 'manual',
});

// Decline with reason
await client.declineRefund(123, 'Customer requested credit instead');
```

### Refund Webhook Events

In addition to invoice webhooks, openbcp fires `refund.approved`, `refund.sent`, `refund.declined`, and `refund.failed` events using the same HMAC signature scheme. Discriminate by the `event` field in the payload:

```typescript
import type { RefundWebhookPayload, Invoice } from '@openbcp/paygate';

const data = JSON.parse(req.body.toString('utf8')) as RefundWebhookPayload | Invoice;

if ('event' in data && data.event?.startsWith('refund.')) {
  switch (data.event) {
    case 'refund.sent':
      await markRefunded(data.invoice_id, data.txid!);
      await notifyTenant(data.external_id, data.amount_usdt!);
      break;
    case 'refund.failed':
      await alertOps(data.refund_id, data.reason!);
      break;
  }
} else {
  // Invoice webhook — existing handler
  await handleInvoiceStatus(data as Invoice);
}

res.sendStatus(202);
```

### Refund API methods

| Method | Description |
|---|---|
| `listRefunds(options?)` | List refunds with filters: `status`, `type`, `invoice_id`, `from_date`, `to_date`, `page`, `limit` |
| `getRefund(refundId)` | Single refund detail incl. on-chain txid |
| `approveRefund(refundId)` | Approve a pending/failed refund |
| `declineRefund(refundId, reason?)` | Decline (move to blacklist) with optional reason |
| `restoreRefund(refundId)` | Restore a blacklisted refund |
| `getRefundSettings()` | Read per-type refund mode |
| `updateRefundSettings({ underpaid_mode?, overpaid_mode? })` | Update per-type refund mode |
