import { ChangeDetectionStrategy, Component, ElementRef, inject, input, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { ApiError, AuthService, safeReturnUrl } from '@spacecraft/shared/data-access';
import { Alert, Button, FormField, Input, controlError, focusFirstInvalid } from '@spacecraft/shared/ui';

/** The second sign-in step for accounts with two-step verification (ADR-105). */
@Component({
  selector: 'sc-two-factor',
  imports: [ReactiveFormsModule, RouterLink, Alert, Button, FormField, Input],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './auth-page.scss',
  template: `
    <div class="auth">
      <header class="auth__header">
        <p class="sc-eyebrow">Two-step verification</p>
        <h1>Enter your code</h1>
        <p>
          @if (recovery()) {
            Enter one of the recovery codes you saved when you turned on two-step verification. Each code
            works once.
          } @else {
            Open your authenticator app and enter the six-digit code for Spacecraft.
          }
        </p>
      </header>

      <form class="auth__card sc-form" [formGroup]="form" (ngSubmit)="submit()" novalidate>
        @if (error()) {
          <sc-alert tone="danger">{{ error() }}</sc-alert>
        }

        @if (recovery()) {
          <sc-form-field label="Recovery code" [error]="err()">
            <input
              scInput
              type="text"
              formControlName="code"
              autocomplete="off"
              autocapitalize="characters"
              spellcheck="false"
              maxlength="40"
            />
          </sc-form-field>
        } @else {
          <sc-form-field label="Six-digit code" [error]="err()">
            <input
              scInput
              type="text"
              formControlName="code"
              autocomplete="one-time-code"
              inputmode="numeric"
              maxlength="12"
            />
          </sc-form-field>
        }

        <button scButton type="submit" [block]="true" [disabled]="busy()">
          {{ busy() ? 'Checking…' : 'Continue' }}
        </button>

        <div class="auth__row">
          <button scButton="ghost" type="button" (click)="toggleRecovery()">
            {{ recovery() ? 'Use the authenticator app instead' : 'Use a recovery code' }}
          </button>
        </div>
      </form>

      <p class="auth__footer"><a routerLink="/auth/login" (click)="cancel()">Back to sign in</a></p>
    </div>
  `,
})
export class TwoFactor {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** Query parameter carried over from the sign-in page (component input binding). */
  readonly returnUrl = input<string>();

  protected readonly form = new FormGroup({
    code: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
  });
  protected readonly recovery = signal(false);
  protected readonly submitted = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  protected err(): string | null {
    return controlError(this.form.controls.code, this.submitted());
  }

  protected toggleRecovery(): void {
    this.recovery.update((value) => !value);
    this.form.reset();
    this.submitted.set(false);
    this.error.set(null);
  }

  protected cancel(): void {
    this.auth.cancelTwoFactor();
  }

  protected async submit(): Promise<void> {
    this.submitted.set(true);
    this.error.set(null);
    if (this.form.invalid) {
      focusFirstInvalid(this.host.nativeElement);
      return;
    }

    this.busy.set(true);
    try {
      const result = await this.auth.completeTwoFactor(this.form.controls.code.value.trim());
      await this.router.navigateByUrl(
        result === 'password-change' ? '/auth/change-password' : safeReturnUrl(this.returnUrl(), '/app'),
      );
    } catch (e) {
      const error = ApiError.from(e);
      if (error.status === 401) {
        await this.router.navigate(['/auth/login'], { queryParams: { reason: 'expired' } });
        return;
      }
      // One field, cleared for the next try, so the message goes in the alert (announced) rather than on it.
      this.error.set(error.fieldError('code') ?? error.userMessage);
      this.form.controls.code.reset();
      this.submitted.set(false);
      this.host.nativeElement.querySelector('input')?.focus();
    } finally {
      this.busy.set(false);
    }
  }
}
