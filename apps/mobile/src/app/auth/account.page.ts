import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import {
  IonBackButton,
  IonButton,
  IonButtons,
  IonContent,
  IonHeader,
  IonInput,
  IonInputPasswordToggle,
  IonItem,
  IonLabel,
  IonList,
  IonTitle,
  IonToolbar,
} from '@ionic/angular';
import { hasPhotoConsent } from '@spacecraft/projects/state';
import { AccountService, ApiError, AuthService } from '@spacecraft/shared/data-access';
import { Alert, applyServerErrors, controlError } from '@spacecraft/shared/ui';

/** Profile, password, sign-out and account deletion (POPIA right to erasure). */
@Component({
  selector: 'sc-account-page',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    IonHeader,
    IonToolbar,
    IonButtons,
    IonBackButton,
    IonTitle,
    IonContent,
    IonList,
    IonItem,
    IonLabel,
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
        <ion-buttons slot="start"><ion-back-button defaultHref="/" /></ion-buttons>
        <ion-title>Account</ion-title>
      </ion-toolbar>
    </ion-header>
    <ion-content class="ion-padding">
      <div class="auth">
        <h1>Your account</h1>
        <p>{{ auth.user()?.email }}</p>
        @if (message()) {
          <sc-alert [tone]="failed() ? 'danger' : 'success'">{{ message() }}</sc-alert>
        }

        <form [formGroup]="profile" (ngSubmit)="saveProfile()" novalidate>
          <ion-input
            label="Your name"
            labelPlacement="stacked"
            fill="outline"
            autocomplete="name"
            [maxlength]="100"
            formControlName="displayName"
            [errorText]="nameError()"
          />
          <ion-button expand="block" fill="outline" type="submit" [disabled]="busy()">Save name</ion-button>
        </form>

        <ion-list lines="full">
          <ion-item routerLink="/change-password" [detail]="true">
            <ion-label>Change password</ion-label>
          </ion-item>
          <ion-item button [detail]="false" (click)="signOut()">
            <ion-label>Sign out</ion-label>
          </ion-item>
          <ion-item button [detail]="false" (click)="signOutEverywhere()">
            <ion-label>Sign out on every device</ion-label>
          </ion-item>
        </ion-list>

        <section class="group" aria-labelledby="photos-heading">
          <h2 id="photos-heading">Room photos</h2>
          @if (photoConsent()) {
            <p>
              You have agreed to the photo privacy notice. If you withdraw, you can't upload photos until you
              agree again. Photos you have already uploaded stay until you delete them.
            </p>
            @if (withdrawing()) {
              <ion-button expand="block" (click)="confirmWithdraw()" [disabled]="busy()">
                Withdraw consent
              </ion-button>
              <ion-button expand="block" fill="clear" (click)="withdrawing.set(false)">Cancel</ion-button>
            } @else {
              <ion-button expand="block" fill="outline" (click)="withdrawing.set(true)">
                Withdraw photo consent…
              </ion-button>
            }
          } @else {
            <p>You haven't agreed to the photo privacy notice. We'll ask you before you add a photo.</p>
          }
        </section>

        <section class="danger" aria-labelledby="delete-heading">
          <h2 id="delete-heading">Delete account</h2>
          <p>This permanently removes your account, projects and photos. It cannot be undone.</p>
          @if (deleting()) {
            <form [formGroup]="deleteForm" (ngSubmit)="confirmDelete()" novalidate>
              <ion-input
                label="Password"
                labelPlacement="stacked"
                fill="outline"
                type="password"
                autocomplete="current-password"
                formControlName="password"
                [errorText]="passwordError()"
              >
                <ion-input-password-toggle slot="end" />
              </ion-input>
              <ion-button expand="block" color="danger" type="submit" [disabled]="busy()">
                Delete permanently
              </ion-button>
              <ion-button expand="block" fill="clear" type="button" (click)="deleting.set(false)"
                >Cancel</ion-button
              >
            </form>
          } @else {
            <ion-button expand="block" fill="outline" color="danger" (click)="deleting.set(true)">
              Delete my account…
            </ion-button>
          }
        </section>
      </div>
    </ion-content>
  `,
})
export class AccountPage {
  protected readonly auth = inject(AuthService);
  private readonly account = inject(AccountService);
  private readonly router = inject(Router);

  protected readonly profile = new FormGroup({
    displayName: new FormControl(this.auth.user()?.displayName ?? '', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(100)],
    }),
  });
  protected readonly deleteForm = new FormGroup({
    password: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
  });
  protected readonly busy = signal(false);
  protected readonly deleting = signal(false);
  protected readonly withdrawing = signal(false);
  protected readonly photoConsent = computed(() => hasPhotoConsent(this.auth.user()));
  protected readonly message = signal<string | null>(null);
  protected readonly failed = signal(false);

  protected nameError(): string {
    return controlError(this.profile.controls.displayName, true) ?? '';
  }

  protected passwordError(): string {
    return controlError(this.deleteForm.controls.password, true) ?? '';
  }

  protected async saveProfile(): Promise<void> {
    this.profile.markAllAsTouched();
    if (this.profile.invalid) {
      return;
    }
    await this.run(async () => {
      await this.account.updateProfile(this.profile.controls.displayName.value.trim());
      this.show('Your name has been saved.');
    }, this.profile);
  }

  protected async signOut(): Promise<void> {
    await this.auth.logout();
    await this.router.navigate(['/login'], { queryParams: { reason: 'signed-out' }, replaceUrl: true });
  }

  protected async signOutEverywhere(): Promise<void> {
    await this.run(async () => {
      await this.account.logoutEverywhere();
      await this.router.navigate(['/login'], { queryParams: { reason: 'signed-out' }, replaceUrl: true });
    });
  }

  protected async confirmWithdraw(): Promise<void> {
    await this.run(async () => {
      await this.account.withdrawPhotoConsent();
      this.withdrawing.set(false);
      this.show('Photo consent withdrawn. Your photos are kept until you delete them.');
    });
  }

  protected async confirmDelete(): Promise<void> {
    this.deleteForm.markAllAsTouched();
    if (this.deleteForm.invalid) {
      return;
    }
    await this.run(async () => {
      await this.account.deleteAccount(this.deleteForm.controls.password.value);
      await this.router.navigate(['/login'], { queryParams: { reason: 'deleted' }, replaceUrl: true });
    }, this.deleteForm);
    this.deleteForm.controls.password.reset();
  }

  private async run(action: () => Promise<void>, form?: FormGroup): Promise<void> {
    this.busy.set(true);
    this.message.set(null);
    try {
      await action();
    } catch (e) {
      const error = ApiError.from(e);
      if (!form || !applyServerErrors(form, error.fieldErrors)) {
        this.show(error.userMessage, true);
      }
    } finally {
      this.busy.set(false);
    }
  }

  private show(text: string, failed = false): void {
    this.failed.set(failed);
    this.message.set(text);
  }
}
