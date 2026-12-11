import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { ApiError, AuthService } from '@spacecraft/shared/data-access';
import { ChangePassword } from './change-password';
import { ConfirmEmail } from './confirm-email';
import { ForgotPassword } from './forgot-password';
import { takeLinkFragment } from './link-fragment';
import { Login } from './login';
import { Register } from './register';

type AuthStub = Partial<Record<keyof AuthService, unknown>>;

function setup(auth: AuthStub) {
  TestBed.configureTestingModule({
    providers: [
      provideRouter([{ path: '**', children: [] }]),
      { provide: AuthService, useValue: { user: () => null, ...auth } },
    ],
  });
  const router = TestBed.inject(Router);
  const navigate = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);
  const navigateTo = vi.spyOn(router, 'navigate').mockResolvedValue(true);
  return { navigate, navigateTo };
}

function type(root: HTMLElement, selector: string, value: string) {
  const input = root.querySelector(selector) as HTMLInputElement;
  input.value = value;
  input.dispatchEvent(new Event('input'));
  input.dispatchEvent(new Event('blur'));
}

async function submit(fixture: { nativeElement: HTMLElement; whenStable: () => Promise<unknown> }) {
  (fixture.nativeElement.querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit'));
  await fixture.whenStable();
  await new Promise((resolve) => setTimeout(resolve));
  await fixture.whenStable();
}

describe('Login', () => {
  it('shows field errors on an empty submit and does not call the API', async () => {
    const login = vi.fn();
    setup({ login });
    const fixture = TestBed.createComponent(Login);
    await fixture.whenStable();

    await submit(fixture);

    const errors = [...fixture.nativeElement.querySelectorAll('.sc-field__error')].map((e) =>
      e.textContent?.trim(),
    );
    expect(errors).toEqual(['This field is required.', 'This field is required.']);
    expect(login).not.toHaveBeenCalled();
  });

  it('signs in and follows a safe return URL only', async () => {
    const login = vi.fn().mockResolvedValue('signed-in');
    const { navigate } = setup({ login });
    const fixture = TestBed.createComponent(Login);
    fixture.componentRef.setInput('returnUrl', '//evil.example');
    await fixture.whenStable();

    type(fixture.nativeElement, 'input[type=email]', ' ada@example.com ');
    type(fixture.nativeElement, 'input[type=password]', 'correct horse battery staple');
    await submit(fixture);

    expect(login).toHaveBeenCalledWith('ada@example.com', 'correct horse battery staple');
    expect(navigate).toHaveBeenCalledWith('/app');
  });

  it('routes a forced password change to the change-password page', async () => {
    const { navigate } = setup({ login: vi.fn().mockResolvedValue('password-change') });
    const fixture = TestBed.createComponent(Login);
    await fixture.whenStable();
    type(fixture.nativeElement, 'input[type=email]', 'admin@example.com');
    type(fixture.nativeElement, 'input[type=password]', 'temporary password');
    await submit(fixture);

    expect(navigate).toHaveBeenCalledWith('/auth/change-password');
  });

  it('shows the generic error and clears the password', async () => {
    setup({
      login: vi
        .fn()
        .mockRejectedValue(
          new ApiError(401, 'invalid_credentials', 'Unauthorized', 'The email or password is incorrect.', {}),
        ),
    });
    const fixture = TestBed.createComponent(Login);
    await fixture.whenStable();
    type(fixture.nativeElement, 'input[type=email]', 'ada@example.com');
    type(fixture.nativeElement, 'input[type=password]', 'wrong password');
    await submit(fixture);

    const alert = fixture.nativeElement.querySelector('sc-alert[role=alert]') as HTMLElement;
    expect(alert.textContent).toContain('The email or password is incorrect.');
    expect((fixture.nativeElement.querySelector('input[type=password]') as HTMLInputElement).value).toBe('');
  });

  it('offers a new confirmation link for unconfirmed addresses', async () => {
    setup({
      login: vi.fn().mockRejectedValue(new ApiError(403, 'email_not_confirmed', 'Forbidden', null, {})),
    });
    const fixture = TestBed.createComponent(Login);
    await fixture.whenStable();
    type(fixture.nativeElement, 'input[type=email]', 'ada@example.com');
    type(fixture.nativeElement, 'input[type=password]', 'correct horse battery staple');
    await submit(fixture);

    expect(fixture.nativeElement.querySelector('a[href="/auth/check-email"]')).not.toBeNull();
  });

  it('explains why the user was sent here', async () => {
    setup({});
    const fixture = TestBed.createComponent(Login);
    fixture.componentRef.setInput('reason', 'expired');
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toContain('Your session has ended');
  });
});

describe('Register', () => {
  it('puts server field errors on the matching field', async () => {
    setup({
      register: vi.fn().mockRejectedValue(
        new ApiError(400, null, 'Invalid', null, {
          password: ['This password has appeared in a data breach.'],
        }),
      ),
    });
    const fixture = TestBed.createComponent(Register);
    await fixture.whenStable();
    type(fixture.nativeElement, 'input[autocomplete=name]', 'Ada');
    type(fixture.nativeElement, 'input[type=email]', 'ada@example.com');
    type(fixture.nativeElement, 'input[type=password]', 'password1234567');
    const box = fixture.nativeElement.querySelector('input[type=checkbox]') as HTMLInputElement;
    box.click();
    await submit(fixture);

    expect(fixture.nativeElement.textContent).toContain('This password has appeared in a data breach.');
  });

  it('requires accepting the privacy notice', async () => {
    const register = vi.fn();
    setup({ register });
    const fixture = TestBed.createComponent(Register);
    await fixture.whenStable();
    type(fixture.nativeElement, 'input[autocomplete=name]', 'Ada');
    type(fixture.nativeElement, 'input[type=email]', 'ada@example.com');
    type(fixture.nativeElement, 'input[type=password]', 'correct horse battery staple');
    await submit(fixture);

    expect(register).not.toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).toContain('privacy notice');
  });
  it('guides the password as it is typed and links the rules to the field (ADR-117)', async () => {
    setup({ register: vi.fn() });
    const fixture = TestBed.createComponent(Register);
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const rules = () => root.querySelector('.rules')?.textContent?.replace(/\s+/g, ' ') ?? '';

    expect(root.textContent).toContain('a capital letter, a number or a symbol makes it stronger');
    const field = root.querySelector('input[type=password]') as HTMLInputElement;
    const rulesId = root.querySelector('.rules')?.id ?? 'missing';
    expect(field.getAttribute('aria-describedby')).toContain(rulesId);

    type(root, 'input[type=password]', 'short');
    await fixture.whenStable();
    expect(rules()).toContain('At least 12 characters: 7 more needed');

    type(root, 'input[type=email]', 'ada@example.com');
    type(root, 'input[type=password]', 'ADA@example.com');
    await fixture.whenStable();
    expect(rules()).toContain('Not your email address or name: it matches, so choose something else');

    type(root, 'input[type=password]', 'copper lantern rainy toast');
    await fixture.whenStable();
    expect(rules()).toContain('At least 12 characters: done');
    expect(root.querySelector('[aria-live=polite]')?.textContent).toContain('Your password meets the rules.');
  });
});

describe('ChangePassword', () => {
  it('needs no current password during a forced change', async () => {
    const changePassword = vi.fn().mockResolvedValue(undefined);
    const { navigateTo } = setup({ changePassword, passwordChangePending: () => true });
    const fixture = TestBed.createComponent(ChangePassword);
    await fixture.whenStable();

    expect(fixture.nativeElement.querySelector('input[autocomplete=current-password]')).toBeNull();
    const [pw, confirm] = fixture.nativeElement.querySelectorAll('input[autocomplete=new-password]');
    for (const input of [pw, confirm] as HTMLInputElement[]) {
      input.value = 'a brand new passphrase';
      input.dispatchEvent(new Event('input'));
    }
    await submit(fixture);

    expect(changePassword).toHaveBeenCalledWith(null, 'a brand new passphrase');
    expect(navigateTo).toHaveBeenCalledWith(['/app'], expect.anything());
  });

  it('rejects a confirmation that does not match', async () => {
    const changePassword = vi.fn();
    setup({ changePassword, passwordChangePending: () => false });
    const fixture = TestBed.createComponent(ChangePassword);
    await fixture.whenStable();
    type(fixture.nativeElement, 'input[autocomplete=current-password]', 'old password here');
    const [pw, confirm] = fixture.nativeElement.querySelectorAll(
      'input[autocomplete=new-password]',
    ) as NodeListOf<HTMLInputElement>;
    pw.value = 'a brand new passphrase';
    pw.dispatchEvent(new Event('input'));
    confirm.value = 'something else entirely';
    confirm.dispatchEvent(new Event('input'));
    await submit(fixture);

    expect(changePassword).not.toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).toContain('The passwords do not match.');
  });
});

describe('ForgotPassword', () => {
  it('submits and shows the same answer for any address', async () => {
    const forgotPassword = vi
      .fn()
      .mockResolvedValue({ message: 'If the address belongs to an account, we sent a link.' });
    setup({ forgotPassword });
    const fixture = TestBed.createComponent(ForgotPassword);
    await fixture.whenStable();

    await submit(fixture);
    expect(forgotPassword).not.toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).toContain('This field is required.');

    type(fixture.nativeElement, 'input[type=email]', 'ada@example.com');
    await submit(fixture);
    expect(forgotPassword).toHaveBeenCalledWith('ada@example.com');
    expect(fixture.nativeElement.textContent).toContain('we sent a link');
  });
});

describe('ConfirmEmail', () => {
  afterEach(() => history.replaceState(null, '', '/'));

  it('confirms with the fragment parameters and removes them from the address bar', async () => {
    history.replaceState(null, '', '/auth/confirm#uid=abc&token=t%2Bk%3D');
    const confirmEmail = vi.fn().mockResolvedValue(undefined);
    setup({ confirmEmail });
    const fixture = TestBed.createComponent(ConfirmEmail);
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    await fixture.whenStable();

    expect(confirmEmail).toHaveBeenCalledWith('abc', 't+k=');
    expect(location.hash).toBe('');
    expect(fixture.nativeElement.textContent).toContain('Your email address is confirmed.');
  });

  it('reports an incomplete link without calling the API', async () => {
    history.replaceState(null, '', '/auth/confirm');
    const confirmEmail = vi.fn();
    setup({ confirmEmail });
    const fixture = TestBed.createComponent(ConfirmEmail);
    await fixture.whenStable();

    expect(confirmEmail).not.toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).toContain('This link is incomplete');
  });
});

describe('takeLinkFragment', () => {
  it('ignores malformed pairs', () => {
    history.replaceState(null, '', '/auth/reset#email=a%40b.co&token=%E0%A4%A&=x&novalue');
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
    const params = takeLinkFragment(TestBed.inject(Router));
    expect(params.get('email')).toBe('a@b.co');
    expect(params.has('token')).toBe(false);
    expect(location.hash).toBe('');
  });
});
