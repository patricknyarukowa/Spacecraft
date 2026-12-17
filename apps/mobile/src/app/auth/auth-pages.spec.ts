import { signal, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { provideIonicAngular } from '@ionic/angular';
import {
  AccountService,
  ApiError,
  AuthService,
  PRIVACY_NOTICE_VERSION,
} from '@spacecraft/shared/data-access';
import { PHOTO_NOTICE_VERSION } from '@spacecraft/projects/state';
import { AccountPage } from './account.page';
import { ChangePasswordPage } from './change-password.page';
import { ForgotPage } from './forgot.page';
import { LoginPage } from './login.page';
import { PrivacyUpdate } from './privacy-update';
import { RegisterPage } from './register.page';
import { createSecureStorage, memoryStorage } from './secure-storage';
import { TwoFactorPage } from './two-factor.page';

type Stub = Record<string, unknown>;

function setup(auth: Stub, account: Stub = {}) {
  TestBed.configureTestingModule({
    providers: [
      provideIonicAngular({ mode: 'md' }),
      provideRouter([{ path: '**', children: [] }]),
      { provide: AuthService, useValue: { user: signal(null), passwordChangePending: () => false, ...auth } },
      { provide: AccountService, useValue: account },
    ],
  });
  const router = TestBed.inject(Router);
  return {
    navigateByUrl: vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true),
    navigate: vi.spyOn(router, 'navigate').mockResolvedValue(true),
  };
}

/** Ionic inputs are web components that jsdom does not upgrade, so tests drive the reactive form directly. */
function page<T>(type: Type<T>): {
  fixture: ReturnType<typeof TestBed.createComponent<T>>;
  // Protected members (forms, handlers) are reached through an untyped handle in tests only.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  c: any;
} {
  const fixture = TestBed.createComponent(type);
  fixture.detectChanges();
  return { fixture, c: fixture.componentInstance };
}

function apiError(status: number, code: string, fieldErrors: Record<string, string[]> = {}): ApiError {
  return new ApiError(status, code, 'Request failed', 'Something went wrong.', fieldErrors);
}

describe('mobile TwoFactorPage', () => {
  it('goes from the password step to the code page, then signs in with a code', async () => {
    const login = vi.fn().mockResolvedValue('two-factor');
    const completeTwoFactor = vi.fn().mockResolvedValue('signed-in');
    const { navigate, navigateByUrl } = setup({ login, completeTwoFactor });
    const { fixture: loginFixture, c: loginPage } = page(LoginPage);
    loginFixture.componentRef.setInput('returnUrl', '/projects/1');
    loginPage.form.setValue({ email: 'admin@example.com', password: 'quiet maple lantern' });
    await loginPage.submit();
    expect(navigate).toHaveBeenCalledWith(['/two-factor'], { queryParams: { returnUrl: '/projects/1' } });

    const { fixture, c } = page(TwoFactorPage);
    fixture.componentRef.setInput('returnUrl', '/projects/1');
    await c.submit();
    expect(completeTwoFactor).not.toHaveBeenCalled();
    c.form.setValue({ code: ' 123456 ' });
    await c.submit();

    expect(completeTwoFactor).toHaveBeenCalledWith('123456');
    expect(navigateByUrl).toHaveBeenCalledWith('/projects/1', { replaceUrl: true });
  });

  it('shows a wrong code in the alert and returns to sign in when the challenge expired', async () => {
    const completeTwoFactor = vi
      .fn()
      .mockRejectedValueOnce(apiError(400, 'validation', { code: ["That code didn't work."] }))
      .mockRejectedValueOnce(apiError(401, 'challenge_expired'));
    const { navigate } = setup({ completeTwoFactor });
    const { fixture, c } = page(TwoFactorPage);

    c.form.setValue({ code: '000000' });
    await c.submit();
    expect(c.error()).toBe("That code didn't work.");
    expect(c.form.controls.code.value).toBe('');

    c.toggleRecovery();
    fixture.detectChanges(); // swaps in the recovery-code input (and its longer maxlength validator)
    expect(c.recovery()).toBe(true);
    c.form.setValue({ code: 'abcd-efgh-ijkl-mnop' });
    await c.submit();
    expect(navigate).toHaveBeenCalledWith(['/login'], {
      queryParams: { reason: 'expired' },
      replaceUrl: true,
    });
  });
});

describe('mobile LoginPage', () => {
  it('does not call the API with an invalid form', async () => {
    const login = vi.fn();
    setup({ login });
    const { c } = page(LoginPage);

    await c.submit();

    expect(login).not.toHaveBeenCalled();
    expect(c.err('email')).toBe('This field is required.');
  });

  it('signs in and ignores an unsafe return URL', async () => {
    const login = vi.fn().mockResolvedValue('signed-in');
    const { navigateByUrl } = setup({ login });
    const { fixture, c } = page(LoginPage);
    fixture.componentRef.setInput('returnUrl', 'https://evil.example');
    c.form.setValue({ email: 'ada@example.com', password: 'quiet maple lantern' });

    await c.submit();

    expect(login).toHaveBeenCalledWith('ada@example.com', 'quiet maple lantern');
    expect(navigateByUrl).toHaveBeenCalledWith('/', { replaceUrl: true });
  });

  it('sends a forced change to the change-password page', async () => {
    const { navigateByUrl } = setup({ login: vi.fn().mockResolvedValue('password-change') });
    const { c } = page(LoginPage);
    c.form.setValue({ email: 'admin@example.com', password: 'temporary passphrase' });

    await c.submit();

    expect(navigateByUrl).toHaveBeenCalledWith('/change-password', { replaceUrl: true });
  });

  it('shows the generic error and clears the password', async () => {
    setup({ login: vi.fn().mockRejectedValue(apiError(401, 'invalid_credentials')) });
    const { fixture, c } = page(LoginPage);
    c.form.setValue({ email: 'ada@example.com', password: 'wrong password!' });

    await c.submit();
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('sc-alert').textContent).toContain('Something went wrong.');
    expect(c.form.controls.password.value).toBe('');
  });

  it('explains an unconfirmed address', async () => {
    setup({ login: vi.fn().mockRejectedValue(apiError(403, 'email_not_confirmed')) });
    const { fixture, c } = page(LoginPage);
    c.form.setValue({ email: 'ada@example.com', password: 'quiet maple lantern' });

    await c.submit();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('Please confirm your email address first.');
  });
});

describe('mobile RegisterPage', () => {
  const valid = {
    displayName: 'Ada',
    email: 'ada@example.com',
    password: 'quiet maple lantern',
    privacy: true,
  };

  it('guides the password as it is typed (ADR-117)', async () => {
    setup({ register: vi.fn() });
    const { fixture, c } = page(RegisterPage);
    const root = fixture.nativeElement as HTMLElement;
    const rules = () => root.querySelector('.rules')?.textContent?.replace(/\s+/g, ' ') ?? '';
    expect(root.textContent).toContain('Three or four unrelated words');

    c.form.patchValue({ email: 'ada@example.com', password: 'short' });
    fixture.detectChanges();
    expect(rules()).toContain('At least 12 characters: 7 more needed');

    c.form.patchValue({ password: 'ada@example.com' });
    fixture.detectChanges();
    expect(rules()).toContain('it matches, so choose something else');
  });

  it('requires the privacy acknowledgement', async () => {
    const register = vi.fn();
    setup({ register });
    const { c } = page(RegisterPage);
    c.form.setValue({ ...valid, privacy: false });

    await c.submit();

    expect(register).not.toHaveBeenCalled();
  });

  it('registers, shows the check-email step and can resend', async () => {
    const register = vi.fn().mockResolvedValue({ message: 'ok' });
    const resendConfirmation = vi.fn().mockResolvedValue({ message: 'A new link is on its way.' });
    setup({ register, resendConfirmation });
    const { fixture, c } = page(RegisterPage);
    expect(fixture.nativeElement.querySelector('a[href$="/privacy"]')).not.toBeNull();
    c.form.setValue(valid);

    await c.submit();
    fixture.detectChanges();
    expect(register).toHaveBeenCalledWith('ada@example.com', 'quiet maple lantern', 'Ada');

    expect(fixture.nativeElement.textContent).toContain('Check your email');

    await c.resend();
    expect(resendConfirmation).toHaveBeenCalledWith('ada@example.com');
    expect(c.message()).toBe('A new link is on its way.');
  });

  it('maps server field errors onto the form', async () => {
    setup({
      register: vi
        .fn()
        .mockRejectedValue(
          apiError(400, 'validation_failed', { password: ['This password appeared in a breach.'] }),
        ),
    });
    const { c } = page(RegisterPage);
    c.form.setValue(valid);

    await c.submit();

    expect(c.err('password')).toBe('This password appeared in a breach.');
  });
});

describe('mobile ForgotPage', () => {
  it('shows the same answer for any address', async () => {
    const forgotPassword = vi
      .fn()
      .mockResolvedValue({ message: 'If the address has an account, we sent a link.' });
    setup({ forgotPassword });
    const { c } = page(ForgotPage);
    c.form.setValue({ email: 'ada@example.com' });

    await c.submit();

    expect(forgotPassword).toHaveBeenCalledWith('ada@example.com');
    expect(c.sent()).toContain('we sent a link');
  });
});

describe('mobile ChangePasswordPage', () => {
  it('a forced change needs no current password and goes home', async () => {
    const changePassword = vi.fn().mockResolvedValue(undefined);
    const { navigateByUrl } = setup({ changePassword, passwordChangePending: () => true });
    const { fixture, c } = page(ChangePasswordPage);
    expect(fixture.nativeElement.textContent).toContain('Choose your own password');
    c.form.patchValue({ newPassword: 'a brand new passphrase', confirm: 'a brand new passphrase' });

    await c.submit();

    expect(changePassword).toHaveBeenCalledWith(null, 'a brand new passphrase');
    expect(navigateByUrl).toHaveBeenCalledWith('/', { replaceUrl: true });
  });

  it('rejects a mismatched confirmation', async () => {
    const changePassword = vi.fn();
    setup({ changePassword });
    const { c } = page(ChangePasswordPage);
    c.form.setValue({
      currentPassword: 'old passphrase!',
      newPassword: 'a brand new passphrase',
      confirm: 'nope',
    });

    await c.submit();

    expect(changePassword).not.toHaveBeenCalled();
  });

  it('an expired challenge returns to sign-in', async () => {
    const { navigate } = setup({
      changePassword: vi.fn().mockRejectedValue(apiError(401, 'change_expired')),
      passwordChangePending: () => true,
    });
    const { c } = page(ChangePasswordPage);
    c.form.patchValue({ newPassword: 'a brand new passphrase', confirm: 'a brand new passphrase' });

    await c.submit();

    expect(navigate).toHaveBeenCalledWith(['/login'], {
      queryParams: { reason: 'expired' },
      replaceUrl: true,
    });
  });
});

describe('mobile AccountPage', () => {
  const user = signal({ id: 'u1', email: 'ada@example.com', displayName: 'Ada Lovelace', roles: ['User'] });

  it('deletes the account with the password and returns to sign-in', async () => {
    const deleteAccount = vi.fn().mockResolvedValue({ message: 'deleted' });
    const { navigate } = setup({ user }, { deleteAccount });
    const { fixture, c } = page(AccountPage);
    expect(fixture.nativeElement.textContent).toContain('ada@example.com');

    c.deleting.set(true);
    await c.confirmDelete();
    expect(deleteAccount).not.toHaveBeenCalled();

    c.deleteForm.setValue({ password: 'quiet maple lantern' });
    await c.confirmDelete();

    expect(deleteAccount).toHaveBeenCalledWith('quiet maple lantern');
    expect(navigate).toHaveBeenCalledWith(['/login'], {
      queryParams: { reason: 'deleted' },
      replaceUrl: true,
    });
    expect(c.deleteForm.controls.password.value).toBe('');
  });

  it('withdraws photo consent after a second tap and keeps the photos', async () => {
    const consenting = signal<Record<string, unknown>>({
      ...user(),
      photoConsentVersion: PHOTO_NOTICE_VERSION,
    });
    const withdrawPhotoConsent = vi.fn(() => {
      consenting.set({ ...consenting(), photoConsentVersion: null });
      return Promise.resolve(consenting());
    });
    setup({ user: consenting }, { withdrawPhotoConsent });
    const { fixture, c } = page(AccountPage);
    expect(fixture.nativeElement.textContent).toContain('Withdraw photo consent');

    c.withdrawing.set(true);
    await c.confirmWithdraw();
    fixture.detectChanges();

    expect(withdrawPhotoConsent).toHaveBeenCalledOnce();
    expect(c.message()).toContain('Your photos are kept until you delete them.');
    expect(fixture.nativeElement.textContent).toContain("You haven't agreed to the photo privacy notice.");
  });

  it('a wrong password shows as a field error and stays on the page', async () => {
    const { navigate } = setup(
      { user },
      {
        deleteAccount: vi
          .fn()
          .mockRejectedValue(apiError(400, 'validation_failed', { password: ['Incorrect.'] })),
      },
    );
    const { c } = page(AccountPage);
    c.deleteForm.setValue({ password: 'wrong password!' });

    await c.confirmDelete();

    expect(navigate).not.toHaveBeenCalled();
  });

  it('signs out', async () => {
    const logout = vi.fn().mockResolvedValue(undefined);
    const { navigate } = setup({ user, logout });
    const { c } = page(AccountPage);

    await c.signOut();

    expect(logout).toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith(['/login'], {
      queryParams: { reason: 'signed-out' },
      replaceUrl: true,
    });
  });
});

describe('secure storage', () => {
  it('keeps tokens in memory off-device (the plugin web fallback would use localStorage)', async () => {
    const storage = createSecureStorage(false);
    await storage.set('rt', 'secret');

    expect(await storage.get('rt')).toBe('secret');
    await storage.remove('rt');
    expect(await storage.get('rt')).toBeNull();
  });

  it('memory storage instances are independent', async () => {
    const a = memoryStorage();
    await a.set('k', 'v');
    expect(await memoryStorage().get('k')).toBeNull();
  });
});

describe('mobile PrivacyUpdate', () => {
  it('asks once after the notice changed and records the acknowledgement', async () => {
    const user = signal({
      id: 'u1',
      email: 'a@b.co',
      displayName: 'A',
      roles: ['User'],
      privacyNoticeVersion: 1,
    });
    const acceptPrivacyNotice = vi.fn(() => {
      user.set({ ...user(), privacyNoticeVersion: PRIVACY_NOTICE_VERSION });
      return Promise.resolve(user());
    });
    setup({ user, status: () => 'authenticated' }, { acceptPrivacyNotice });
    const { fixture, c } = page(PrivacyUpdate);
    expect(fixture.nativeElement.textContent).toContain("We've updated our privacy notice");

    await c.acknowledge();
    fixture.detectChanges();

    expect(acceptPrivacyNotice).toHaveBeenCalledOnce();
    expect(fixture.nativeElement.querySelector('section')).toBeNull();
  });
});
