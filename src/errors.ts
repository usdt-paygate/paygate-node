export class PayGateError extends Error {
  constructor(
    message: string,
    public readonly statusCode?: number,
    public readonly responseBody?: unknown
  ) {
    super(message);
    this.name = 'PayGateError';
    // Restore prototype chain (needed when targeting ES5 or older transpilation)
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class PaymentNotFoundError extends PayGateError {
  constructor(invoiceId: number | string) {
    super(`Invoice ${invoiceId} not found`, 404);
    this.name = 'PaymentNotFoundError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class WebhookVerificationError extends PayGateError {
  constructor(message: string) {
    super(message);
    this.name = 'WebhookVerificationError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}
