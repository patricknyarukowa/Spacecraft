import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import {
  IonBackButton,
  IonButton,
  IonButtons,
  IonContent,
  IonHeader,
  IonInput,
  IonTitle,
  IonToolbar,
} from '@ionic/angular';
import { ApiError, AuthService } from '@spacecraft/shared/data-access';
import { Alert, controlError } from '@spacecraft/shared/ui';

/** Requests a reset email. The link opens the web app, where the new password is chosen. */
@Component({
  selector: 'sc-forgot-page',
  imports: [
    ReactiveFormsModule,
    IonHeader,
    IonToolbar,
    IonButtons,
    IonBackButton,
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
      <ion-toolbar>
        <ion-buttons slot="start"><ion-back-button defaultHref="/login" /></ion-buttons>
        <ion-title>Reset password</ion-title>
      </ion-toolbar>
    </ion-header>
    <ion-content class="ion-padding">
      <div class="auth">
        <h1>Reset your password</h1>
        <p>We'll email you a link to choose a new password.</p>
        @if (sent()) {
          <sc-alert tone="success">{{ sent() }}</sc-alert>
        } @else if (error()) {
          <sc-alert tone="danger">{{ error() }}</sc-alert>
        }
        <form [formGroup]="form" (ngSubmit)="submit()" novalidate>
          <ion-input
            label="Email"
            labelPlacement="stacked"
            fill="outline"
            type="email"
            inputmode="email"
            autocomplete="email"
            formControlName="email"
            [errorText]="emailError()"
          />
          <ion-button expand="block" type="submit" [disabled]="busy()">
            {{ busy() ? 'Sending…' : 'Send reset link' }}
          </ion-button>
        </form>
      </div>
    </ion-content>
  `,
})
export class ForgotPage {
  private readonly auth = inject(AuthService);

  protected readonly form = new FormGroup({
    email: new FormControl('', { nonNullable: true, validators: [Validators.required, Validators.email] }),
  });
  protected readonly busy = signal(false);
  protected readonly sent = signal<string | null>(null);
  protected readonly error = signal<string | null>(null);

  protected emailError(): string {
    return controlError(this.form.controls.email, true) ?? '';
  }

  protected async submit(): Promise<void> {
    this.form.markAllAsTouched();
    this.error.set(null);
    if (this.form.invalid) {
      return;
    }
    this.busy.set(true);
    try {
      this.sent.set((await this.auth.forgotPassword(this.form.controls.email.value.trim())).message);
    } catch (e) {
      this.sent.set(null);
      this.error.set(ApiError.from(e).userMessage);
    } finally {
      this.busy.set(false);
    }
  }
}
