import type { AbstractControl, FormGroup, ValidationErrors, ValidatorFn } from '@angular/forms';

/**
 * Copies the API's field errors onto matching controls as a `server` error (shown by `controlError`), matching
 * names case-insensitively. Returns whether any error was applied, so the caller can skip a generic alert.
 */
export function applyServerErrors(
  form: FormGroup,
  fieldErrors: Readonly<Record<string, readonly string[]>>,
): boolean {
  let applied = false;
  const controls = Object.entries(form.controls);
  for (const [field, messages] of Object.entries(fieldErrors)) {
    const match = controls.find(([name]) => name.toLowerCase() === field.toLowerCase());
    if (match && messages.length > 0) {
      match[1].setErrors({ ...match[1].errors, server: messages[0] });
      match[1].markAsTouched();
      applied = true;
    }
  }
  return applied;
}

/** Moves focus to the first invalid control after the view updates (WCAG 3.3.1: errors are easy to find). */
export function focusFirstInvalid(root: HTMLElement): void {
  setTimeout(() =>
    root.querySelector<HTMLElement>('[aria-invalid="true"], input.ng-invalid, select.ng-invalid')?.focus(),
  );
}

/** Group validator: `confirmName` must equal `name`; sets a `mismatch` error on the confirmation control. */
export function matchingValidator(name: string, confirmName: string): ValidatorFn {
  return (group: AbstractControl): ValidationErrors | null => {
    const confirm = group.get(confirmName);
    if (!confirm) {
      return null;
    }
    const mismatch = group.get(name)?.value !== confirm.value && confirm.value !== '';
    const { mismatch: _ignored, ...rest } = confirm.errors ?? {};
    if (mismatch) {
      confirm.setErrors({ ...rest, mismatch: true });
    } else if (_ignored) {
      confirm.setErrors(Object.keys(rest).length > 0 ? rest : null);
    }
    return null;
  };
}
