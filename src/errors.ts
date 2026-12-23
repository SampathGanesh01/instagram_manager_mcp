export type PostErrorCode =
  | "NOT_FOUND"
  | "APPROVAL_REQUIRED"
  | "NOT_PENDING"
  | "NOT_FINISHED"
  | "ACCOUNT_MISMATCH"
  | "INVALID_INPUT"
  | "PUBLISH_UNKNOWN";

export class PostError extends Error {
  constructor(readonly code: PostErrorCode, message: string) {
    super(message);
    this.name = "PostError";
  }
}

export interface MetaErrorDetails {
  httpStatus?: number;
  code?: number;
  subcode?: number;
  type?: string;
  fbtraceId?: string;
  hint?: string;
  /** true when the request may have taken effect (timeout, network failure, 5xx, unreadable body). */
  outcomeUnknown: boolean;
}

/** Messages must already be sanitized (no access token). */
export class MetaApiError extends Error {
  constructor(message: string, readonly details: MetaErrorDetails) {
    super(message);
    this.name = "MetaApiError";
  }
}
