import { HttpErrorResponse } from '@angular/common/http';

/**
 * A normalised API failure. The server answers with RFC 9457 problem details, plus a machine-readable `code`
 * extension for errors the UI must tell apart (for example `email_not_confirmed`) and an `errors` map for
 * field validation. Network failures become status 0.
 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    readonly title: string,
    readonly detail: string | null,
    readonly fieldErrors: Readonly<Record<string, readonly string[]>>,
    /** What changed since it was read, for a 412 on a save of several parts (the house save: `room:{id}` and so on). */
    readonly stale: readonly string[] = [],
  ) {
    super(detail ?? title);
    this.name = 'ApiError';
  }

  get isNetworkError(): boolean {
    return this.status === 0;
  }

  /** The first message for a field, matching either camelCase or PascalCase keys. */
  fieldError(field: string): string | null {
    const pascal = field.charAt(0).toUpperCase() + field.slice(1);
    return this.fieldErrors[field]?.[0] ?? this.fieldErrors[pascal]?.[0] ?? null;
  }

  /** A sentence suitable for a form-level alert. (Not `message`: Error's own field would shadow a getter.) */
  get userMessage(): string {
    if (this.isNetworkError) {
      return 'We could not reach Spacecraft. Check your connection and try again.';
    }
    return this.detail ?? this.title;
  }

  static from(error: unknown): ApiError {
    if (error instanceof ApiError) {
      return error;
    }
    if (error instanceof HttpErrorResponse) {
      const body = isRecord(error.error) ? error.error : {};
      const fieldErrors = isRecord(body['errors']) ? toFieldErrors(body['errors']) : {};
      return new ApiError(
        error.status,
        typeof body['code'] === 'string' ? body['code'] : null,
        typeof body['title'] === 'string' ? body['title'] : defaultTitle(error.status),
        typeof body['detail'] === 'string' ? body['detail'] : null,
        fieldErrors,
        Array.isArray(body['stale']) ? body['stale'].filter((s): s is string => typeof s === 'string') : [],
      );
    }
    return new ApiError(0, null, defaultTitle(0), null, {});
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toFieldErrors(errors: Record<string, unknown>): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  for (const [key, value] of Object.entries(errors)) {
    if (Array.isArray(value)) {
      result[key] = value.filter((v): v is string => typeof v === 'string');
    }
  }
  return result;
}

function defaultTitle(status: number): string {
  if (status === 0) return 'Network error';
  if (status === 429) return 'Too many attempts. Please wait a moment and try again.';
  if (status >= 500) return 'Something went wrong on our side. Please try again.';
  return 'The request could not be completed.';
}
