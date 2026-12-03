import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { ApiError, AuthService, TwoFactorService } from '@spacecraft/shared/data-access';
import type { TwoFactorStatusResponse } from '@spacecraft/shared/models';
import { AdminShell } from './admin/admin-shell';
import { Login } from './auth/login';
import { TwoFactor } from './auth/two-factor';
import { QrCode } from './workspace/qr-code';
import { TwoFactorSettings } from './workspace/two-factor-settings';

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
  await fixture.whenStable();
  await new Promise((resolve) => setTimeout(resolve));
  await fixture.whenStable();
  fixture.detectChanges();
};

function type(root: HTMLElement, selector: string, value: string) {
  const input = root.querySelector(selector) as HTMLInputElement;
  input.value = value;
  input.dispatchEvent(new Event('input'));
  input.dispatchEvent(new Event('blur'));
}

const submit = (root: HTMLElement, selector = 'form') =>
  (root.querySelector(selector) as HTMLFormElement).dispatchEvent(new Event('submit'));

const button = (root: HTMLElement, text: string) =>
  [...root.querySelectorAll('button, a')].find((b) => b.textContent?.includes(text)) as HTMLElement;

function setup(providers: unknown[]) {
  TestBed.configureTestingModule({
    providers: [provideRouter([{ path: '**', children: [] }]), ...(providers as never[])],
  });
  const router = TestBed.inject(Router);
  return {
    navigate: vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true),
    navigateTo: vi.spyOn(router, 'navigate').mockResolvedValue(true),
  };
}

describe('Two-step sign-in', () => {
  it('sends the password step on to the code page with the return URL', async () => {
    const { navigateTo } = setup([
      { provide: AuthService, useValue: { login: vi.fn().mockResolvedValue('two-factor') } },
    ]);
    const fixture = TestBed.createComponent(Login);
    fixture.componentRef.setInput('returnUrl', '/admin/users');
    await fixture.whenStable();
    type(fixture.nativeElement, 'input[type=email]', 'admin@example.com');
    type(fixture.nativeElement, 'input[type=password]', 'correct horse battery staple');

    submit(fixture.nativeElement);
    await settle(fixture);

    expect(navigateTo).toHaveBeenCalledWith(['/auth/two-factor'], {
      queryParams: { returnUrl: '/admin/users' },
    });
  });

  it('signs in with a code and follows a safe return URL', async () => {
    const completeTwoFactor = vi.fn().mockResolvedValue('signed-in');
    const { navigate } = setup([{ provide: AuthService, useValue: { completeTwoFactor } }]);
    const fixture = TestBed.createComponent(TwoFactor);
    fixture.componentRef.setInput('returnUrl', '/admin/users');
    await fixture.whenStable();
    const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;
    expect(input.getAttribute('autocomplete')).toBe('one-time-code');
    expect(input.getAttribute('inputmode')).toBe('numeric');

    type(fixture.nativeElement, 'input', ' 123 456 ');
    submit(fixture.nativeElement);
    await settle(fixture);

    expect(completeTwoFactor).toHaveBeenCalledWith('123 456');
    expect(navigate).toHaveBeenCalledWith('/admin/users');
  });

  it('shows the server message on the field for a wrong code and offers recovery codes', async () => {
    const completeTwoFactor = vi
      .fn()
      .mockRejectedValue(new ApiError(400, null, 'Invalid', null, { code: ["That code didn't work."] }));
    setup([{ provide: AuthService, useValue: { completeTwoFactor } }]);
    const fixture = TestBed.createComponent(TwoFactor);
    await fixture.whenStable();

    type(fixture.nativeElement, 'input', '000000');
    submit(fixture.nativeElement);
    await settle(fixture);
    expect(fixture.nativeElement.textContent).toContain("That code didn't work.");

    button(fixture.nativeElement, 'Use a recovery code').click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('label')?.textContent).toContain('Recovery code');
    expect(fixture.nativeElement.querySelector('input').getAttribute('autocomplete')).toBe('off');
  });

  it('goes back to sign in when the challenge has expired', async () => {
    const completeTwoFactor = vi
      .fn()
      .mockRejectedValue(new ApiError(401, 'challenge_expired', 'Expired', null, {}));
    const { navigateTo } = setup([{ provide: AuthService, useValue: { completeTwoFactor } }]);
    const fixture = TestBed.createComponent(TwoFactor);
    await fixture.whenStable();

    type(fixture.nativeElement, 'input', '123456');
    submit(fixture.nativeElement);
    await settle(fixture);

    expect(navigateTo).toHaveBeenCalledWith(['/auth/login'], { queryParams: { reason: 'expired' } });
  });
});

describe('QrCode', () => {
  it('draws the modules inside a four-module quiet zone, without innerHTML', async () => {
    TestBed.configureTestingModule({});
    const fixture = TestBed.createComponent(QrCode);
    fixture.componentRef.setInput('value', 'otpauth://totp/Spacecraft%3Aada%40example.com?secret=ABC');
    fixture.componentRef.setInput('label', 'Scan me');
    fixture.detectChanges();
    const svg = fixture.nativeElement.querySelector('svg') as SVGElement;

    const size = Number(svg.getAttribute('viewBox')?.split(' ')[2]);
    expect((size - 8 - 17) % 4).toBe(0); // QR versions are 17 + 4n modules wide
    expect(svg.getAttribute('aria-label')).toBe('Scan me');
    expect(svg.querySelector('path')?.getAttribute('d')).toMatch(/^M4 4h1v1h-1z/); // finder pattern corner
  });
});

describe('TwoFactorSettings', () => {
  const off: TwoFactorStatusResponse = {
    enabled: false,
    recoveryCodesLeft: 0,
    required: true,
    sessionVerified: false,
  };
  const on: TwoFactorStatusResponse = {
    enabled: true,
    recoveryCodesLeft: 10,
    required: true,
    sessionVerified: true,
  };

  function render(service: Partial<Record<keyof TwoFactorService, unknown>>) {
    setup([{ provide: TwoFactorService, useValue: service }]);
    const fixture = TestBed.createComponent(TwoFactorSettings);
    fixture.detectChanges();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }

  it('sets up with a QR code and key, then shows the recovery codes once', async () => {
    const status = vi
      .fn()
      .mockResolvedValueOnce(off)
      .mockResolvedValue({ ...on, recoveryCodesLeft: 2 });
    const service = {
      status,
      setup: vi
        .fn()
        .mockResolvedValue({ sharedKey: 'ABCD EFGH', authenticatorUri: 'otpauth://totp/x?secret=ABCDEFGH' }),
      enable: vi.fn().mockResolvedValue(['AAAA-BBBB-CCCC-DDDD', 'EEEE-FFFF-GGGG-HHHH']),
    };
    const { fixture, el } = render(service);
    await settle(fixture);
    expect(el.textContent).toContain('The admin console needs two-step verification.');

    button(el, 'Set up two-step verification').click();
    await settle(fixture);
    expect(el.querySelector('sc-qr-code svg path')).not.toBeNull();
    expect(el.querySelector('[data-testid="two-factor-key"]')?.textContent).toBe('ABCD EFGH');

    type(el, 'section input', '123456');
    submit(el, 'section form');
    await settle(fixture);

    expect(service.enable).toHaveBeenCalledWith('123456');
    expect(
      [...el.querySelectorAll('ol[aria-label="Recovery codes"] code')].map((c) => c.textContent),
    ).toEqual(['AAAA-BBBB-CCCC-DDDD', 'EEEE-FFFF-GGGG-HHHH']);
    button(el, "I've saved them").click();
    fixture.detectChanges();
    expect(el.querySelector('ol[aria-label="Recovery codes"]')).toBeNull();
    expect(el.textContent).toContain('You have 2 recovery codes left.');
  });

  it('turns off with the password and a code, and keeps the dialog open on a wrong code', async () => {
    const disable = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(400, null, 'Invalid', null, { code: ["That code didn't work."] }))
      .mockResolvedValue(undefined);
    const service = { status: vi.fn().mockResolvedValueOnce(on).mockResolvedValue(off), disable };
    const { fixture, el } = render(service);
    await settle(fixture);
    const dialog = el.querySelector('dialog[aria-labelledby="disable-2fa-title"]') as HTMLDialogElement;
    dialog.showModal = vi.fn(() => dialog.setAttribute('open', ''));
    dialog.close = vi.fn(() => dialog.removeAttribute('open'));

    button(el, 'Turn off…').click();
    type(dialog, 'input[type=password]', 'my password');
    type(dialog, 'input[type=text]', '999999');
    submit(dialog);
    await settle(fixture);
    expect(dialog.textContent).toContain("That code didn't work.");
    expect(dialog.close).not.toHaveBeenCalled();

    type(dialog, 'input[type=text]', '123456');
    submit(dialog);
    await settle(fixture);

    expect(disable).toHaveBeenLastCalledWith('my password', '123456');
    expect(dialog.close).toHaveBeenCalled();
    expect(el.textContent).toContain('Two-step verification is off.');
  });
});

describe('AdminShell', () => {
  async function render(status: TwoFactorStatusResponse | Error) {
    setup([
      {
        provide: TwoFactorService,
        useValue: {
          status: () => (status instanceof Error ? Promise.reject(status) : Promise.resolve(status)),
        },
      },
      { provide: AuthService, useValue: { user: signal(null) } },
    ]);
    const fixture = TestBed.createComponent(AdminShell);
    fixture.detectChanges();
    await settle(fixture);
    return fixture.nativeElement as HTMLElement;
  }

  it('points to the setup when two-step verification is required and this session has not passed it', async () => {
    const el = await render({ enabled: false, recoveryCodesLeft: 0, required: true, sessionVerified: false });
    expect(el.querySelector('h1')?.textContent).toContain('Two-step verification needed');
    expect(el.querySelector('a[href="/app/account#two-factor"]')).not.toBeNull();
    expect(el.querySelector('router-outlet')).toBeNull();
  });

  it('shows the console otherwise, and when the status cannot be loaded', async () => {
    expect(
      (
        await render({ enabled: true, recoveryCodesLeft: 9, required: true, sessionVerified: true })
      ).querySelector('router-outlet'),
    ).not.toBeNull();
    TestBed.resetTestingModule();
    expect((await render(new Error('offline'))).querySelector('router-outlet')).not.toBeNull();
  });
});
