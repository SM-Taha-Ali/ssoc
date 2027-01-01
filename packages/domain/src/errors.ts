import type { ErrorCode, ErrorEnvelope } from '@ssoc/contracts';

const RETRYABLE_CODES: ReadonlySet<ErrorCode> = new Set(['RATE_LIMIT', 'TIMEOUT']);

export class DomainError extends Error {
  readonly code: ErrorCode;
  readonly httpStatus: number;
  readonly retryable: boolean;
  readonly currentVersion?: number;
  readonly remedy?: string;

  constructor(
    code: ErrorCode,
    message: string,
    options?: {
      httpStatus?: number;
      retryable?: boolean;
      currentVersion?: number;
      remedy?: string;
    }
  ) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.httpStatus = options?.httpStatus ?? defaultHttpStatus(code);
    this.retryable = options?.retryable ?? RETRYABLE_CODES.has(code);
    this.currentVersion = options?.currentVersion;
    this.remedy = options?.remedy;
  }

  toEnvelope(traceId: string): ErrorEnvelope {
    const env: ErrorEnvelope = {
      code: this.code,
      message: this.message,
      retryable: this.retryable,
      traceId
    };
    if (typeof this.currentVersion === 'number') {
      env.currentVersion = this.currentVersion;
    }
    if (this.remedy) {
      env.remedy = this.remedy;
    }
    return env;
  }
}

export function defaultHttpStatus(code: ErrorCode): number {
  switch (code) {
    case 'UNAUTHENTICATED':
      return 401;
    case 'FORBIDDEN':
      return 403;
    case 'NOT_FOUND':
      return 404;
    case 'INVALID_INPUT':
    case 'MONEY_MISMATCH':
    case 'EVIDENCE_REQUIRED':
      return 400;
    case 'KEY_REUSE':
    case 'STALE':
    case 'COLLISION':
    case 'CONFLICT':
    case 'INVALID_TRANSITION':
      return 409;
    case 'CHANNEL_BLOCKED':
    case 'SUPPRESSED':
    case 'CAPACITY':
    case 'ON_LEAVE':
    case 'POLICY_CHANGED':
    case 'APPROVAL_REQUIRED':
    case 'EXPIRED':
      return 422;
    case 'RATE_LIMIT':
      return 429;
    case 'TIMEOUT':
    case 'UNKNOWN':
      return 504;
    case 'INTERNAL':
    default:
      return 500;
  }
}
