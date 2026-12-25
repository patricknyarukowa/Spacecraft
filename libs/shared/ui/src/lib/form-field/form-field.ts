import {
  ChangeDetectionStrategy,
  Component,
  Directive,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import type { AbstractControl } from '@angular/forms';

let nextId = 0;

/**
 * Label, hint and error around one native control (WCAG 1.3.1, 3.3.1, 3.3.2). The projected `scInput` control
 * gets the matching `id`, `aria-describedby` and `aria-invalid`, so screen readers announce the hint and the
 * error with the field. Errors are text, never colour alone.
 *
 * ```html
 * <sc-form-field label="Email" [error]="emailError()">
 *   <input scInput type="email" formControlName="email" autocomplete="email" />
 * </sc-form-field>
 * ```
 */
@Component({
  selector: 'sc-form-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'sc-field', '[class.sc-field--invalid]': '!!error()' },
  template: `
    <label class="sc-field__label" [attr.for]="controlId">
      {{ label() }}
      @if (optional()) {
        <span class="sc-field__optional">(optional)</span>
      }
    </label>
    @if (hint()) {
      <p class="sc-field__hint" [class.sc-visually-hidden]="hintHidden()" [id]="hintId">{{ hint() }}</p>
    }
    <div class="sc-field__control"><ng-content /></div>
    @if (error()) {
      <p class="sc-field__error" [id]="errorId">
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.5" />
          <path d="M12 7.5v5.5M12 16.2v.3" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" />
        </svg>
        <span>{{ error() }}</span>
      </p>
    }
  `,
})
export class FormField {
  readonly label = input.required<string>();
  readonly hint = input<string | null>(null);
  /** Keep the hint for screen readers only, where the field itself shows enough (a unit, say). */
  readonly hintHidden = input(false);
  readonly error = input<string | null>(null);
  readonly optional = input(false);
  /** Ids of more descriptions for the control, such as password guidance's rules (space-separated). */
  readonly describedBy = input<string | null>(null);

  private readonly id = `sc-field-${nextId++}`;
  readonly controlId = `${this.id}-control`;
  readonly hintId = `${this.id}-hint`;
  readonly errorId = `${this.id}-error`;

  readonly descriptionIds = computed(
    () =>
      [this.hint() ? this.hintId : null, this.describedBy(), this.error() ? this.errorId : null]
        .filter(Boolean)
        .join(' ') || null,
  );
}

/** Styles a native input/select/textarea and wires it to the enclosing {@link FormField}. */
@Directive({
  selector: 'input[scInput], select[scInput], textarea[scInput]',
  host: {
    class: 'sc-input',
    // An attribute binding, so a control outside a form field gets no id rather than id="null".
    '[attr.id]': 'field?.controlId ?? null',
    '[attr.aria-describedby]': 'field?.descriptionIds() ?? null',
    '[attr.aria-invalid]': 'field?.error() ? "true" : null',
  },
})
export class Input {
  protected readonly field = inject(FormField, { optional: true });
}

/**
 * Show/hide toggle for a password input. Keeps `type="password"` by default so password managers work, and
 * reports its state with `aria-pressed`.
 *
 * ```html
 * <input scInput #pw type="password" ... /><sc-reveal-password [for]="pw" />
 * ```
 */
@Component({
  selector: 'sc-reveal-password',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // Not a host style attribute: inline style attributes are blocked by the CSP (no 'unsafe-inline').
  styles: ':host { display: contents; }',
  template: `
    <button
      type="button"
      class="sc-reveal"
      [attr.aria-pressed]="shown()"
      [attr.aria-label]="shown() ? 'Hide password' : 'Show password'"
      (click)="toggle()"
    >
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path
          d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
        />
        <circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="1.5" />
        @if (shown()) {
          <path d="M4 4l16 16" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
        }
      </svg>
    </button>
  `,
})
export class RevealPassword {
  readonly for = input.required<HTMLInputElement>();
  protected readonly shown = signal(false);

  protected toggle(): void {
    const next = !this.shown();
    this.shown.set(next);
    this.for().type = next ? 'text' : 'password';
  }
}

/** Default messages for the validators the auth forms use. */
export const DEFAULT_ERROR_MESSAGES: Readonly<Record<string, (error: unknown) => string>> = {
  required: () => 'This field is required.',
  email: () => 'Enter a valid email address.',
  minlength: (e) => `Use at least ${(e as { requiredLength: number }).requiredLength} characters.`,
  maxlength: (e) => `Use at most ${(e as { requiredLength: number }).requiredLength} characters.`,
  mismatch: () => 'The passwords do not match.',
  server: (e) => String(e),
};

/**
 * The message to show for a control: only once the user has left the field or tried to submit, so people are
 * not scolded while still typing. A `server` error (set from the API's field errors) always wins.
 */
export function controlError(
  control: AbstractControl | null,
  submitted: boolean,
  messages: Readonly<Record<string, (error: unknown) => string>> = DEFAULT_ERROR_MESSAGES,
): string | null {
  if (!control?.errors || (!submitted && !control.touched)) {
    return null;
  }
  const errors = control.errors;
  const key = 'server' in errors ? 'server' : Object.keys(errors)[0];
  const format = messages[key] ?? DEFAULT_ERROR_MESSAGES[key];
  return format ? format(errors[key]) : 'Check this field.';
}
