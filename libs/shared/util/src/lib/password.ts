/**
 * Password guidance (ADR-117). Mirrors the server's `PasswordRules`: 12 to 128 characters and not the user's email
 * address or name. The breach check happens only on the server. Capitals, numbers and symbols are suggested in
 * {@link PASSWORD_TIPS}, never required (NIST SP 800-63B). Both sides run `fixtures/password-checks/cases.json`.
 */

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

/** Suggestions shown under every new-password field. They are advice, never errors. */
export const PASSWORD_TIPS: readonly string[] = [
  'Three or four unrelated words make a strong password you can remember.',
  'Adding a capital letter, a number or a symbol makes it stronger.',
  "Don't reuse a password from another site.",
];

export interface PasswordContext {
  readonly email?: string | null;
  readonly displayName?: string | null;
}

export interface PasswordChecks {
  /** Characters typed so far. */
  readonly length: number;
  /** How many more characters are needed (0 when long enough). */
  readonly more: number;
  readonly longEnough: boolean;
  readonly tooLong: boolean;
  /** The password is the user's email address or name, ignoring case and surrounding spaces. */
  readonly personal: boolean;
  /** Every rule the apps can check is met (the server still checks for breaches). */
  readonly ok: boolean;
}

function matches(password: string, word: string | null | undefined): boolean {
  return !!word && word.trim() !== '' && password.trim().toLowerCase() === word.trim().toLowerCase();
}

export function passwordChecks(password: string, context: PasswordContext = {}): PasswordChecks {
  const length = password.length;
  const longEnough = length >= PASSWORD_MIN_LENGTH;
  const tooLong = length > PASSWORD_MAX_LENGTH;
  const personal = matches(password, context.email) || matches(password, context.displayName);
  return {
    length,
    more: Math.max(0, PASSWORD_MIN_LENGTH - length),
    longEnough,
    tooLong,
    personal,
    ok: longEnough && !tooLong && !personal,
  };
}
