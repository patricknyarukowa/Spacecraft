import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnInit,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { AccountService, ApiError, AuthService } from '@spacecraft/shared/data-access';
import { Alert, Button, FormField, Input, RevealPassword, controlError } from '@spacecraft/shared/ui';
import { hasPhotoConsent } from '@spacecraft/projects/state';
import { readNotice } from './projects';
import { TwoFactorSettings } from './two-factor-settings';

/** Profile, security and account deletion (POPIA right to erasure). */
@Component({
  selector: 'sc-account',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    Alert,
    Button,
    FormField,
    Input,
    RevealPassword,
    TwoFactorSettings,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './workspace-page.scss',
  template: `
    <div class="sc-container workspace">
      <header class="workspace__header">
        <p class="sc-eyebrow">Settings</p>
        <h1>Your account</h1>
      </header>

      @if (problem()) {
        <sc-alert tone="danger">{{ problem() }}</sc-alert>
      } @else if (notice()) {
        <sc-alert tone="success">{{ notice() }}</sc-alert>
      }

      <section class="section" aria-labelledby="profile-title">
        <h2 id="profile-title">Profile</h2>
        <dl class="readonly">
          <dt>Email</dt>
          <dd>{{ auth.user()?.email }}</dd>
        </dl>
        <form class="sc-form" [formGroup]="profileForm" (ngSubmit)="saveProfile()" novalidate>
          <sc-form-field label="Your name" [error]="nameError()">
            <input scInput type="text" formControlName="displayName" autocomplete="name" maxlength="100" />
          </sc-form-field>
          <div class="section__actions">
            <button scButton="secondary" type="submit" [disabled]="busy() === 'profile'">
              {{ busy() === 'profile' ? 'Saving…' : 'Save name' }}
            </button>
          </div>
        </form>
      </section>

      <section class="section" aria-labelledby="security-title">
        <h2 id="security-title">Security</h2>
        <p class="sc-muted">
          Changing your password, or signing out everywhere, ends your sessions on every other device.
        </p>
        <div class="section__actions">
          <a scButton="secondary" routerLink="/auth/change-password">Change password</a>
          <button
            scButton="ghost"
            type="button"
            (click)="signOutEverywhere()"
            [disabled]="busy() === 'sessions'"
          >
            Sign out everywhere
          </button>
        </div>
      </section>

      @if (auth.isAdmin()) {
        <sc-two-factor-settings />
      }

      <section class="section" aria-labelledby="photos-title">
        <h2 id="photos-title">Room photos</h2>
        @if (photoConsent()) {
          <p class="sc-muted">
            You have agreed to the <a routerLink="/privacy" fragment="photos">photo privacy notice</a>. If you
            withdraw, you won't be able to upload photos until you agree again. Photos you have already
            uploaded stay until you delete them.
          </p>
          <div class="section__actions">
            <button scButton="secondary" type="button" (click)="openWithdraw()">
              Withdraw photo consent…
            </button>
          </div>
        } @else {
          <p class="sc-muted">
            You haven't agreed to the photo privacy notice. We'll ask you before you upload a photo.
          </p>
        }
      </section>

      <section class="section section--danger" aria-labelledby="delete-title">
        <h2 id="delete-title">Delete account</h2>
        <p class="sc-muted">
          Permanently deletes your account, projects, rooms, photos and designs. This cannot be undone.
        </p>
        <div class="section__actions">
          <button scButton="danger" type="button" (click)="openDelete()">Delete my account…</button>
        </div>
      </section>
    </div>

    <dialog #withdrawDialog aria-labelledby="withdraw-dialog-title">
      <div class="dialog__body sc-form">
        <h2 id="withdraw-dialog-title">Withdraw photo consent?</h2>
        <p>
          You won't be able to upload room photos until you agree again. Photos you have already uploaded are
          kept; delete them from their rooms if you want them gone.
        </p>
        <div class="section__actions">
          <button scButton type="button" (click)="confirmWithdraw()" [disabled]="busy() === 'consent'">
            {{ busy() === 'consent' ? 'Withdrawing…' : 'Withdraw consent' }}
          </button>
          <button scButton="ghost" type="button" (click)="withdrawDialog.close()">Cancel</button>
        </div>
      </div>
    </dialog>

    <dialog #deleteDialog aria-labelledby="delete-dialog-title" (close)="resetDelete()">
      <form class="dialog__body sc-form" [formGroup]="deleteForm" (ngSubmit)="confirmDelete()" novalidate>
        <h2 id="delete-dialog-title">Delete your account?</h2>
        <p>Everything you have created in Spacecraft will be erased. Enter your password to confirm.</p>
        @if (deleteError()) {
          <sc-alert tone="danger">{{ deleteError() }}</sc-alert>
        }
        <sc-form-field label="Password" [error]="passwordError()">
          <input scInput #pw type="password" formControlName="password" autocomplete="current-password" />
          <sc-reveal-password [for]="pw" />
        </sc-form-field>
        <div class="section__actions">
          <button scButton="danger" type="submit" [disabled]="busy() === 'delete'">
            {{ busy() === 'delete' ? 'Deleting…' : 'Delete permanently' }}
          </button>
          <button scButton="ghost" type="button" (click)="deleteDialog.close()">Cancel</button>
        </div>
      </form>
    </dialog>
  `,
})
export class Account implements OnInit {
  protected readonly auth = inject(AuthService);
  private readonly accounts = inject(AccountService);
  private readonly router = inject(Router);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('deleteDialog');
  private readonly withdrawDialog = viewChild.required<ElementRef<HTMLDialogElement>>('withdrawDialog');
  protected readonly photoConsent = computed(() => hasPhotoConsent(this.auth.user()));

  protected readonly notice = signal<string | null>(readNotice(this.router));
  protected readonly problem = signal<string | null>(null);
  protected readonly busy = signal<'profile' | 'sessions' | 'consent' | 'delete' | null>(null);
  // Each form has a FormGroup: ngSubmit only fires on forms with a [formGroup] (or NgForm) directive.
  protected readonly profileForm = new FormGroup({
    displayName: new FormControl(this.auth.user()?.displayName ?? '', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(100)],
    }),
  });
  protected readonly deleteForm = new FormGroup({
    password: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
  });
  protected readonly displayName = this.profileForm.controls.displayName;
  protected readonly password = this.deleteForm.controls.password;
  protected readonly profileSubmitted = signal(false);
  protected readonly deleteSubmitted = signal(false);
  protected readonly deleteError = signal<string | null>(null);

  async ngOnInit(): Promise<void> {
    try {
      const account = await this.accounts.get();
      if (!this.displayName.dirty) {
        this.displayName.setValue(account.displayName);
      }
    } catch {
      // The cached profile from sign-in is still shown; a failed refresh of it is not worth an alert.
    }
  }

  protected nameError(): string | null {
    return controlError(this.displayName, this.profileSubmitted());
  }

  protected passwordError(): string | null {
    return controlError(this.password, this.deleteSubmitted());
  }

  protected async saveProfile(): Promise<void> {
    this.profileSubmitted.set(true);
    if (this.displayName.invalid) {
      return;
    }
    this.busy.set('profile');
    this.problem.set(null);
    try {
      const account = await this.accounts.updateProfile(this.displayName.value.trim());
      this.displayName.reset(account.displayName);
      this.profileSubmitted.set(false);
      this.notice.set('Your name has been updated.');
    } catch (e) {
      const error = ApiError.from(e);
      this.displayName.setErrors({ server: error.fieldError('displayName') ?? error.userMessage });
    } finally {
      this.busy.set(null);
    }
  }

  /** Not destructive (the user can simply sign in again), so no confirmation step. */
  protected async signOutEverywhere(): Promise<void> {
    this.busy.set('sessions');
    this.problem.set(null);
    try {
      await this.accounts.logoutEverywhere();
      await this.router.navigateByUrl('/auth/login');
    } catch (e) {
      this.problem.set(ApiError.from(e).userMessage);
    } finally {
      this.busy.set(null);
    }
  }

  protected openWithdraw(): void {
    this.withdrawDialog().nativeElement.showModal();
  }

  protected async confirmWithdraw(): Promise<void> {
    this.busy.set('consent');
    this.problem.set(null);
    try {
      await this.accounts.withdrawPhotoConsent();
      this.notice.set('Photo consent withdrawn. Your photos are kept until you delete them.');
    } catch (e) {
      this.problem.set(ApiError.from(e).userMessage);
    } finally {
      this.withdrawDialog().nativeElement.close();
      this.busy.set(null);
    }
  }

  protected openDelete(): void {
    this.dialog().nativeElement.showModal();
  }

  protected resetDelete(): void {
    this.password.reset();
    this.deleteSubmitted.set(false);
    this.deleteError.set(null);
  }

  protected async confirmDelete(): Promise<void> {
    this.deleteSubmitted.set(true);
    this.deleteError.set(null);
    if (this.password.invalid) {
      return;
    }
    this.busy.set('delete');
    try {
      await this.accounts.deleteAccount(this.password.value);
      this.dialog().nativeElement.close();
      await this.router.navigate(['/auth/login'], { queryParams: { reason: 'deleted' } });
    } catch (e) {
      const error = ApiError.from(e);
      if (error.fieldError('password')) {
        this.password.setErrors({ server: error.fieldError('password') });
      } else {
        this.deleteError.set(error.userMessage);
      }
    } finally {
      this.busy.set(null);
    }
  }
}
