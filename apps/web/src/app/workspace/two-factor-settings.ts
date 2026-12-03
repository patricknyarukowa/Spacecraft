import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnInit,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { ApiError, TwoFactorService } from '@spacecraft/shared/data-access';
import type { TwoFactorSetupResponse, TwoFactorStatusResponse } from '@spacecraft/shared/models';
import {
  Alert,
  Button,
  FormField,
  Input,
  RevealPassword,
  applyServerErrors,
  controlError,
} from '@spacecraft/shared/ui';
import { QrCode } from './qr-code';

type Busy = 'setup' | 'enable' | 'disable' | 'codes' | null;

/**
 * An admin's two-step verification (ADR-105): set up with an authenticator app, save the recovery codes, turn
 * it off, or replace the codes. Shown on the account page for admins only; the server refuses everyone else.
 */
@Component({
  selector: 'sc-two-factor-settings',
  imports: [ReactiveFormsModule, Alert, Button, FormField, Input, RevealPassword, QrCode],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './workspace-page.scss',
  template: `
    <section class="section" id="two-factor" aria-labelledby="two-factor-title">
      <h2 id="two-factor-title">Two-step verification</h2>

      @if (problem()) {
        <sc-alert tone="danger">{{ problem() }}</sc-alert>
      } @else if (notice()) {
        <sc-alert tone="success">{{ notice() }}</sc-alert>
      }

      @if (codes(); as fresh) {
        <p>
          <strong>Save these recovery codes now.</strong> Each one signs you in once if you lose your phone.
          They won't be shown again.
        </p>
        <ol class="codes" aria-label="Recovery codes">
          @for (code of fresh; track code) {
            <li>
              <code>{{ code }}</code>
            </li>
          }
        </ol>
        <div class="section__actions">
          <button scButton="secondary" type="button" (click)="copyCodes(fresh)">Copy codes</button>
          <button scButton type="button" (click)="codes.set(null)">I've saved them</button>
        </div>
      } @else if (secret(); as pending) {
        <ol class="steps">
          <li>
            Scan this QR code with an authenticator app (such as Microsoft Authenticator, Google Authenticator
            or a password manager).
            <sc-qr-code
              [value]="pending.authenticatorUri"
              label="QR code to add Spacecraft to an authenticator app"
            />
          </li>
          <li>
            Can't scan it? Enter this key in the app instead:
            <code class="key" data-testid="two-factor-key">{{ pending.sharedKey }}</code>
          </li>
          <li>Enter the six-digit code the app shows.</li>
        </ol>
        <form class="sc-form" [formGroup]="enableForm" (ngSubmit)="enable()" novalidate>
          <sc-form-field
            label="Six-digit code"
            [error]="fieldError(enableForm.controls.code, enableSubmitted())"
          >
            <input
              scInput
              type="text"
              formControlName="code"
              autocomplete="one-time-code"
              inputmode="numeric"
              maxlength="12"
            />
          </sc-form-field>
          <div class="section__actions">
            <button scButton type="submit" [disabled]="busy() === 'enable'">
              {{ busy() === 'enable' ? 'Turning on…' : 'Turn on' }}
            </button>
            <button scButton="ghost" type="button" (click)="secret.set(null)">Cancel</button>
          </div>
        </form>
      } @else if (status(); as current) {
        @if (current.enabled) {
          <p class="sc-muted">
            On. Signing in needs a code from your authenticator app. You have
            {{ current.recoveryCodesLeft }} recovery
            {{ current.recoveryCodesLeft === 1 ? 'code' : 'codes' }} left.
          </p>
          <div class="section__actions">
            <button scButton="secondary" type="button" (click)="openCodes()">New recovery codes…</button>
            <button scButton="ghost" type="button" (click)="openDisable()">Turn off…</button>
          </div>
        } @else {
          @if (current.required) {
            <sc-alert tone="info"
              >The admin console needs two-step verification. Set it up to continue.</sc-alert
            >
          }
          <p class="sc-muted">
            Protect your admin account with a code from an authenticator app as well as your password. Turning
            it on signs you out on every other device.
          </p>
          <div class="section__actions">
            <button scButton="secondary" type="button" (click)="beginSetup()" [disabled]="busy() === 'setup'">
              {{ busy() === 'setup' ? 'Preparing…' : 'Set up two-step verification' }}
            </button>
          </div>
        }
      } @else {
        <p class="sc-muted" aria-live="polite">Loading…</p>
      }
    </section>

    <dialog
      #disableDialog
      aria-labelledby="disable-2fa-title"
      (close)="disableForm.reset(); disableSubmitted.set(false)"
    >
      <form class="dialog__body sc-form" [formGroup]="disableForm" (ngSubmit)="disable()" novalidate>
        <h2 id="disable-2fa-title">Turn off two-step verification?</h2>
        <p>Signing in will need only your password. Enter your password and a code to confirm.</p>
        @if (status()?.required) {
          <sc-alert tone="info"
            >The admin console needs two-step verification, so you won't be able to use it.</sc-alert
          >
        }
        <sc-form-field
          label="Password"
          [error]="fieldError(disableForm.controls.password, disableSubmitted())"
        >
          <input scInput #pw type="password" formControlName="password" autocomplete="current-password" />
          <sc-reveal-password [for]="pw" />
        </sc-form-field>
        <sc-form-field
          label="Code or recovery code"
          [error]="fieldError(disableForm.controls.code, disableSubmitted())"
        >
          <input scInput type="text" formControlName="code" autocomplete="one-time-code" maxlength="40" />
        </sc-form-field>
        <div class="section__actions">
          <button scButton="danger" type="submit" [disabled]="busy() === 'disable'">
            {{ busy() === 'disable' ? 'Turning off…' : 'Turn off' }}
          </button>
          <button scButton="ghost" type="button" (click)="disableDialog.close()">Cancel</button>
        </div>
      </form>
    </dialog>

    <dialog
      #codesDialog
      aria-labelledby="codes-2fa-title"
      (close)="codesForm.reset(); codesSubmitted.set(false)"
    >
      <form class="dialog__body sc-form" [formGroup]="codesForm" (ngSubmit)="regenerate()" novalidate>
        <h2 id="codes-2fa-title">Replace your recovery codes?</h2>
        <p>
          Your current recovery codes will stop working. Enter a code from your authenticator app to confirm.
        </p>
        <sc-form-field label="Six-digit code" [error]="fieldError(codesForm.controls.code, codesSubmitted())">
          <input
            scInput
            type="text"
            formControlName="code"
            autocomplete="one-time-code"
            inputmode="numeric"
            maxlength="12"
          />
        </sc-form-field>
        <div class="section__actions">
          <button scButton type="submit" [disabled]="busy() === 'codes'">
            {{ busy() === 'codes' ? 'Replacing…' : 'Replace codes' }}
          </button>
          <button scButton="ghost" type="button" (click)="codesDialog.close()">Cancel</button>
        </div>
      </form>
    </dialog>
  `,
  styles: `
    .steps {
      display: grid;
      gap: var(--sc-space-4);
      margin: 0;
      padding-left: var(--sc-space-5);

      sc-qr-code {
        margin-top: var(--sc-space-3);
      }
    }
    .key {
      display: block;
      margin-top: var(--sc-space-2);
      font-size: var(--sc-text-lg);
      letter-spacing: 0.05em;
      word-break: break-all;
    }
    .codes {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(12rem, 1fr));
      gap: var(--sc-space-2) var(--sc-space-6);
      margin: 0;
      padding-left: var(--sc-space-6);
      font-size: var(--sc-text-lg);
    }
  `,
})
export class TwoFactorSettings implements OnInit {
  private readonly twoFactor = inject(TwoFactorService);
  private readonly disableDialog = viewChild.required<ElementRef<HTMLDialogElement>>('disableDialog');
  private readonly codesDialog = viewChild.required<ElementRef<HTMLDialogElement>>('codesDialog');

  protected readonly status = signal<TwoFactorStatusResponse | null>(null);
  protected readonly secret = signal<TwoFactorSetupResponse | null>(null);
  protected readonly codes = signal<readonly string[] | null>(null);
  protected readonly busy = signal<Busy>(null);
  protected readonly problem = signal<string | null>(null);
  protected readonly notice = signal<string | null>(null);

  protected readonly enableForm = new FormGroup({ code: codeControl() });
  protected readonly disableForm = new FormGroup({
    password: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
    code: codeControl(),
  });
  protected readonly codesForm = new FormGroup({ code: codeControl() });
  protected readonly enableSubmitted = signal(false);
  protected readonly disableSubmitted = signal(false);
  protected readonly codesSubmitted = signal(false);

  async ngOnInit(): Promise<void> {
    await this.load();
  }

  protected fieldError(control: FormControl<string>, submitted: boolean): string | null {
    return controlError(control, submitted);
  }

  protected async beginSetup(): Promise<void> {
    await this.run('setup', async () => {
      this.secret.set(await this.twoFactor.setup());
      this.enableForm.reset();
      this.enableSubmitted.set(false);
    });
  }

  protected async enable(): Promise<void> {
    this.enableSubmitted.set(true);
    if (this.enableForm.invalid) {
      return;
    }
    await this.run(
      'enable',
      async () => {
        const codes = await this.twoFactor.enable(this.enableForm.controls.code.value.trim());
        this.secret.set(null);
        this.codes.set(codes);
        this.notice.set('Two-step verification is on. You have been signed out on every other device.');
        await this.load();
      },
      this.enableForm,
    );
  }

  protected openDisable(): void {
    this.disableDialog().nativeElement.showModal();
  }

  protected async disable(): Promise<void> {
    this.disableSubmitted.set(true);
    if (this.disableForm.invalid) {
      return;
    }
    const { password, code } = this.disableForm.getRawValue();
    await this.run(
      'disable',
      async () => {
        await this.twoFactor.disable(password, code.trim());
        this.disableDialog().nativeElement.close();
        this.notice.set('Two-step verification is off.');
        await this.load();
      },
      this.disableForm,
    );
  }

  protected openCodes(): void {
    this.codesDialog().nativeElement.showModal();
  }

  protected async regenerate(): Promise<void> {
    this.codesSubmitted.set(true);
    if (this.codesForm.invalid) {
      return;
    }
    await this.run(
      'codes',
      async () => {
        this.codes.set(
          await this.twoFactor.regenerateRecoveryCodes(this.codesForm.controls.code.value.trim()),
        );
        this.codesDialog().nativeElement.close();
        this.notice.set('Your old recovery codes no longer work.');
        await this.load();
      },
      this.codesForm,
    );
  }

  protected async copyCodes(codes: readonly string[]): Promise<void> {
    try {
      await navigator.clipboard.writeText(codes.join('\n'));
      this.notice.set('Recovery codes copied.');
    } catch {
      this.problem.set("Couldn't copy. Select the codes and copy them yourself.");
    }
  }

  private async load(): Promise<void> {
    try {
      this.status.set(await this.twoFactor.status());
    } catch (e) {
      this.problem.set(ApiError.from(e).userMessage);
    }
  }

  /** Runs an action; field errors from the server land on the form, anything else in the section alert. */
  private async run(busy: Busy, action: () => Promise<void>, form?: FormGroup): Promise<void> {
    this.busy.set(busy);
    this.problem.set(null);
    this.notice.set(null);
    try {
      await action();
    } catch (e) {
      const error = ApiError.from(e);
      if (!form || !applyServerErrors(form, error.fieldErrors)) {
        // Close any dialog so the message isn't hidden behind it (for example, a lockout after wrong codes).
        this.disableDialog().nativeElement.close();
        this.codesDialog().nativeElement.close();
        this.problem.set(error.userMessage);
      }
    } finally {
      this.busy.set(null);
    }
  }
}

function codeControl(): FormControl<string> {
  return new FormControl('', { nonNullable: true, validators: [Validators.required] });
}
