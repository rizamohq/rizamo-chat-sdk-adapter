import {
  AdapterError,
  AdapterRateLimitError,
  AuthenticationError,
  NetworkError,
  parseRetryAfter,
  PermissionError,
  ResourceNotFoundError,
  ValidationError,
} from "@chat-adapter/shared";
import { RizamoError, RizamoTimeoutError } from "rizamo";
import { ADAPTER_NAME } from "./thread-id.js";

/**
 * Rizamo refused the call for a reason that is not a bad request: a conflict (`conflict`, such as a message past its
 * 24 hours, an account that needs a new login, or a network that refused) or a missing capability
 * (`capability_missing`). `message` says what to change; `code` is Rizamo's error code.
 */
export class RizamoApiError extends AdapterError {
  readonly status: number | undefined;
  readonly requestId: string | undefined;

  constructor(message: string, code: string | undefined, status: number | undefined, requestId: string | undefined) {
    super(message, ADAPTER_NAME, code);
    this.name = "RizamoApiError";
    this.status = status;
    this.requestId = requestId;
  }
}

type ErrorBody = { error?: { code?: string; message?: string }; requestId?: string };

/** Rizamo's error, as the matching Chat SDK error: `ValidationError` for a 400, `AdapterRateLimitError` for a 429, and so on. */
export function toAdapterError(error: unknown, resource: { type: string; id?: string }): Error {
  if (error instanceof AdapterError) return error;
  if (error instanceof RizamoTimeoutError) return new NetworkError(ADAPTER_NAME, "Rizamo did not answer in time.", error);
  if (!(error instanceof RizamoError) || error.statusCode === undefined) {
    return new NetworkError(ADAPTER_NAME, error instanceof Error ? error.message : "Rizamo could not be reached.", error instanceof Error ? error : undefined);
  }
  const body = (error.body ?? {}) as ErrorBody;
  const message = body.error?.message ?? error.message;
  const code = body.error?.code;
  const requestId = body.requestId ?? error.requestId;
  switch (error.statusCode) {
    case 400:
      return new ValidationError(ADAPTER_NAME, message);
    case 401:
      return new AuthenticationError(ADAPTER_NAME, message);
    case 403:
      return new PermissionError(ADAPTER_NAME, message);
    case 404:
      return new ResourceNotFoundError(ADAPTER_NAME, resource.type, resource.id);
    case 429:
      return new AdapterRateLimitError(ADAPTER_NAME, parseRetryAfter(error.rawResponse?.headers.get("retry-after") ?? null));
    default:
      if (error.statusCode >= 500) return new NetworkError(ADAPTER_NAME, message, error);
      return new RizamoApiError(message, code, error.statusCode, requestId);
  }
}
