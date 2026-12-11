import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import {
  IonBackButton,
  IonButton,
  IonButtons,
  IonContent,
  IonHeader,
  IonInput,
  IonInputPasswordToggle,
  IonTitle,
  IonToolbar,
} from '@ionic/angular';
import { ApiError, AuthService } from '@spacecraft/shared/data-access';
import {
  Alert,
  PasswordGuidance,
  applyServerErrors,
  controlError,
  matchingValidator,
} from '@spacecraft/shared/ui';

@Component({
  selector: 'sc-change-password-page',
  imports: [
    ReactiveFormsModule,
    PasswordGuidance,
    IonHeader,
    IonToolbar,
    IonButtons,
    IonBackButton,
    IonTitle,
    IonContent,
    IonInput,
    IonInputPasswordToggle,
    IonButton,
    Alert,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './auth.page.scss',
  template: `
    <ion-header class="ion-no-border">
      <ion-toolbar>
        @if (!forced) {
          <ion-buttons slot="start"><ion-back-button defaultHref="/account" /></ion-buttons>
        }
        <ion-title>Password</ion-title>
      </ion-toolbar>
    </ion-header>
    <ion-content class="ion-padding">
      <div class="auth">
        <h1>{{ forced ? 'Choose your own password' : 'Change your password' }}</h1>
        <p>
          {{
            forced
              ? 'You signed in with a temporary password. Choose a new one to continue.'
              : 'You will stay signed in here and be signed out everywhere else.'
          }}
        </p>
        @if (error()) {
          <sc-alert tone="danger">{{ error() }}</sc-alert>
        }
        <form [formGroup]="form" (ngSubmit)="submit()" novalidate>
          @if (!forced) {
            <ion-input
              label="Current password"
              labelPlacement="stacked"
              fill="outline"
              type="password"
              autocomplete="current-password"
              formControlName="currentPassword"
              [errorText]="err('currentPassword')"
            >
              <ion-input-password-toggle slot="end" />
            </ion-input>
          }
          <ion-input
            label="New password"
            labelPlacement="stacked"
            fill="outline"
            type="password"
            autocomplete="new-password"
            formControlName="newPassword"
            [errorText]="err('newPassword')"
            [attr.aria-describedby]="guide.rulesId"
          >
            <ion-input-password-toggle slot="end" />
          </ion-input>
          <sc-password-guidance
            #guide
            [password]="newPassword()"
            [email]="auth.user()?.email ?? null"
            [displayName]="auth.user()?.displayName ?? null"
          />
          <ion-input
            label="Confirm new password"
            labelPlacement="stacked"
            fill="outline"
            type="password"
            autocomplete="new-password"
            formControlName="confirm"
            [errorText]="err('confirm')"
          >
            <ion-input-password-toggle slot="end" />
          </ion-input>
          <ion-button expand="block" type="submit" [disabled]="busy()">
            {{ busy() ? 'Saving…' : 'Save new password' }}
          </ion-button>
        </form>
      </div>
    </ion-content>
  `,
})
export class ChangePasswordPage {
  protected readonly auth = inject(AuthService);
  private readonly router = inject(Router);

  protected readonly forced = this.auth.passwordChangePending();
  protected readonly form = new FormGroup(
    {
      currentPassword: new FormControl('', {
        nonNullable: true,
        validators: this.forced ? [] : [Validators.required],
      }),
      newPassword: new FormControl('', {
        nonNullable: true,
        validators: [Validators.required, Validators.minLength(12), Validators.maxLength(128)],
      }),
      confirm: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
    },
    { validators: matchingValidator('newPassword', 'confirm') },
  );
  protected readonly newPassword = toSignal(this.form.controls.newPassword.valueChanges, {
    initialValue: '',
  });
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  protected err(name: keyof typeof this.form.controls): string {
    return controlError(this.form.controls[name], true) ?? '';
  }

  protected async submit(): Promise<void> {
    this.form.markAllAsTouched();
    this.error.set(null);
    if (this.form.invalid) {
      return;
    }
    this.busy.set(true);
    try {
      const { currentPassword, newPassword } = this.form.getRawValue();
      await this.auth.changePassword(this.forced ? null : currentPassword, newPassword);
      await this.router.navigateByUrl(this.forced ? '/' : '/account', { replaceUrl: true });
    } catch (e) {
      const error = ApiError.from(e);
      if (error.code === 'change_expired' || error.status === 401) {
        await this.router.navigate(['/login'], { queryParams: { reason: 'expired' }, replaceUrl: true });
      } else if (!applyServerErrors(this.form, error.fieldErrors)) {
        this.error.set(error.userMessage);
      }
    } finally {
      this.busy.set(false);
    }
  }
}
