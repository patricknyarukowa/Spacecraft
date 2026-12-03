import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { IonButton, IonContent, IonHeader, IonInput, IonTitle, IonToolbar } from '@ionic/angular';
import { ApiError, AuthService, safeReturnUrl } from '@spacecraft/shared/data-access';
import { Alert, controlError } from '@spacecraft/shared/ui';

/** The second sign-in step for accounts with two-step verification (ADR-105). */
@Component({
  selector: 'sc-two-factor-page',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    IonHeader,
    IonToolbar,
    IonTitle,
    IonContent,
    IonInput,
    IonButton,
    Alert,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './auth.page.scss',
  template: `
    <ion-header class="ion-no-border">
      <ion-toolbar><ion-title>Spacecraft</ion-title></ion-toolbar>
    </ion-header>
    <ion-content class="ion-padding">
      <div class="auth">
        <h1>Enter your code</h1>
        <p class="hint">
          @if (recovery()) {
            Enter one of the recovery codes you saved. Each code works once.
          } @else {
            Open your authenticator app and enter the six-digit code for Spacecraft.
          }
        </p>
        @if (error()) {
          <sc-alert tone="danger">{{ error() }}</sc-alert>
        }

        <form [formGroup]="form" (ngSubmit)="submit()" novalidate>
          @if (recovery()) {
            <ion-input
              label="Recovery code"
              labelPlacement="stacked"
              fill="outline"
              type="text"
              autocomplete="off"
              autocapitalize="characters"
              [maxlength]="40"
              formControlName="code"
              [errorText]="err()"
            />
          } @else {
            <ion-input
              label="Six-digit code"
              labelPlacement="stacked"
              fill="outline"
              type="text"
              inputmode="numeric"
              autocomplete="one-time-code"
              [maxlength]="12"
              formControlName="code"
              [errorText]="err()"
            />
          }
          <ion-button expand="block" type="submit" [disabled]="busy()">
            {{ busy() ? 'Checking…' : 'Continue' }}
          </ion-button>
          <ion-button expand="block" fill="clear" type="button" (click)="toggleRecovery()">
            {{ recovery() ? 'Use the authenticator app instead' : 'Use a recovery code' }}
          </ion-button>
        </form>

        <div class="links">
          <a routerLink="/login" (click)="auth.cancelTwoFactor()">Back to sign in</a>
        </div>
      </div>
    </ion-content>
  `,
})
export class TwoFactorPage {
  protected readonly auth = inject(AuthService);
  private readonly router = inject(Router);

  readonly returnUrl = input<string>();

  protected readonly form = new FormGroup({
    code: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
  });
  protected readonly recovery = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  protected err(): string {
    return controlError(this.form.controls.code, true) ?? '';
  }

  protected toggleRecovery(): void {
    this.recovery.update((value) => !value);
    this.form.reset();
    this.error.set(null);
  }

  protected async submit(): Promise<void> {
    this.form.markAllAsTouched();
    this.error.set(null);
    if (this.form.invalid) {
      return;
    }
    this.busy.set(true);
    try {
      const result = await this.auth.completeTwoFactor(this.form.controls.code.value.trim());
      await this.router.navigateByUrl(
        result === 'password-change' ? '/change-password' : safeReturnUrl(this.returnUrl(), '/'),
        { replaceUrl: true },
      );
    } catch (e) {
      const error = ApiError.from(e);
      if (error.status === 401) {
        await this.router.navigate(['/login'], { queryParams: { reason: 'expired' }, replaceUrl: true });
        return;
      }
      // One field, cleared for the next try, so the message goes in the alert rather than on it.
      this.error.set(error.fieldError('code') ?? error.userMessage);
      this.form.controls.code.reset();
    } finally {
      this.busy.set(false);
    }
  }
}
