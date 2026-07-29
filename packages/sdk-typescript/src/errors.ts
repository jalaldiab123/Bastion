export type BastionErrorOptions = Readonly<{
  cause?: unknown;
  requestId?: string | undefined;
  retryAfterSeconds?: number | undefined;
  status?: number | undefined;
}>;

export class BastionError extends Error {
  readonly requestId: string | undefined;
  readonly retryAfterSeconds: number | undefined;
  readonly status: number | undefined;

  constructor(message: string, options: BastionErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = new.target.name;
    this.requestId = options.requestId;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.status = options.status;
  }
}

export class AuthenticationError extends BastionError {}
export class ValidationError extends BastionError {}
export class NotFoundError extends BastionError {}
export class ConflictError extends BastionError {}
export class RateLimitError extends BastionError {}
export class ServiceUnavailableError extends BastionError {}
export class TimeoutError extends BastionError {}
export class TransportError extends BastionError {}
export class UnexpectedResponseError extends BastionError {}
export class UnsupportedSchemaVersionError extends UnexpectedResponseError {}
