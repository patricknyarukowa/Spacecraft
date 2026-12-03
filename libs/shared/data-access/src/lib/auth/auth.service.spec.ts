import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { AccountResponse, AuthSession } from '@spacecraft/shared/models';
import { firstValueFrom } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { provideApiConfig } from '../api-config';
import { ApiError } from '../api-error';
import { AccountService } from './account.service';
import { AuthService } from './auth.service';
import { authInterceptors } from './interceptors';
import { PRIVACY_NOTICE_VERSION, needsPrivacyNotice } from './privacy';
import { provideMobileAuth } from './provide-auth';
import { TokenStore, type SecureStorage } from './token-store';
import { TwoFactorService } from './two-factor.service';

const user: AccountResponse = {
  id: '0193a4f0-0000-7000-8000-000000000001',
  email: 'ada@example.com',
  displayName: 'Ada',
  roles: ['User'],
  photoConsentVersion: null,
  privacyNoticeVersion: PRIVACY_NOTICE_VERSION,
  twoFactorEnabled: false,
};

function session(
  accessToken: string,
  refreshToken: string | null = 'rt-next',
  roles = ['User'],
): AuthSession {
  return { accessToken, expiresIn: 600, user: { ...user, roles }, refreshToken };
}

class MemoryStorage implements SecureStorage {
  readonly values = new Map<string, string>();
  get(key: string) {
    return Promise.resolve(this.values.get(key) ?? null);
  }
  set(key: string, value: string) {
    this.values.set(key, value);
    return Promise.resolve();
  }
  remove(key: string) {
    this.values.delete(key);
    return Promise.resolve();
  }
}

/** Lets pending promise chains (secure storage, single-flight) settle before asserting on HTTP. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('AuthService (mobile token store)', () => {
  let http: HttpTestingController;
  let auth: AuthService;
  let storage: MemoryStorage;

  function setup(initialRefreshToken?: string) {
    storage = new MemoryStorage();
    if (initialRefreshToken) {
      storage.values.set('refresh-token', initialRefreshToken);
    }
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors(authInterceptors)),
        provideHttpClientTesting(),
        provideApiConfig({ baseUrl: 'https://api.example.com' }),
        provideMobileAuth(() => storage),
      ],
    });
    http = TestBed.inject(HttpTestingController);
    auth = TestBed.inject(AuthService);
  }

  afterEach(() => {
    http.verify();
    vi.useRealTimers();
  });

  it('is anonymous after restore when nothing is stored, without calling the API', async () => {
    setup();
    await auth.restore();
    expect(auth.status()).toBe('anonymous');
  });

  it('restores a stored session by refreshing with the token in the body', async () => {
    setup('rt-stored');
    const restoring = auth.restore();
    await settle();

    const request = http.expectOne('https://api.example.com/api/v1/auth/refresh');
    expect(request.request.body).toEqual({ refreshToken: 'rt-stored' });
    expect(request.request.headers.has('Authorization')).toBe(false);
    request.flush(session('at-1', 'rt-rotated'));
    await restoring;

    expect(auth.isAuthenticated()).toBe(true);
    expect(auth.user()?.email).toBe('ada@example.com');
    expect(storage.values.get('refresh-token')).toBe('rt-rotated');
  });

  it('signs in as a mobile client and keeps the access token in memory only', async () => {
    setup();
    const result = auth.login('ada@example.com', 'correct horse battery staple');
    const request = http.expectOne('https://api.example.com/api/v1/auth/login');
    expect(request.request.body.client).toBe('mobile');
    request.flush({ session: session('at-1', 'rt-1'), passwordChange: null });

    expect(await result).toBe('signed-in');
    expect(auth.accessToken()).toBe('at-1');
    expect([...storage.values.values()]).toEqual(['rt-1']);
  });

  it('turns API failures into ApiError with the problem code', async () => {
    setup();
    const result = auth.login('ada@example.com', 'wrong');
    http
      .expectOne('https://api.example.com/api/v1/auth/login')
      .flush(
        { title: 'Unauthorized', detail: 'Email or password is incorrect.', code: 'invalid_credentials' },
        { status: 401, statusText: 'Unauthorized' },
      );

    const error = await result.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('invalid_credentials');
    expect(auth.status()).not.toBe('authenticated');
  });

  it('handles a forced password change with the scoped token, then holds a full session', async () => {
    setup();
    const result = auth.login('admin@example.com', 'temporary password');
    http
      .expectOne('https://api.example.com/api/v1/auth/login')
      .flush({ session: null, passwordChange: { changeToken: 'pwd-token', expiresIn: 300 } });
    expect(await result).toBe('password-change');
    expect(auth.passwordChangePending()).toBe(true);
    expect(auth.isAuthenticated()).toBe(false);

    const change = auth.changePassword('ignored', 'a brand new passphrase');
    const request = http.expectOne('https://api.example.com/api/v1/auth/change-password');
    expect(request.request.headers.get('Authorization')).toBe('Bearer pwd-token');
    expect(request.request.body.currentPassword).toBeNull();
    request.flush(session('at-full', 'rt-full', ['User', 'Admin']));
    await change;

    expect(auth.passwordChangePending()).toBe(false);
    expect(auth.isAdmin()).toBe(true);
  });

  it('refuses an expired change challenge locally', async () => {
    setup();
    vi.useFakeTimers({ toFake: ['Date'] });
    const result = auth.login('admin@example.com', 'temporary password');
    http
      .expectOne('https://api.example.com/api/v1/auth/login')
      .flush({ session: null, passwordChange: { changeToken: 'pwd-token', expiresIn: 300 } });
    await result;
    vi.setSystemTime(Date.now() + 301_000);

    await expect(auth.changePassword(null, 'a brand new passphrase')).rejects.toMatchObject({
      code: 'change_expired',
    });
    expect(auth.passwordChangePending()).toBe(false);
  });

  describe('two-step verification', () => {
    async function passwordStep(expiresIn = 300) {
      const result = auth.login('admin@example.com', 'correct horse battery staple');
      http.expectOne('https://api.example.com/api/v1/auth/login').flush({
        session: null,
        passwordChange: null,
        twoFactor: { challengeToken: '2fa-token', expiresIn },
      });
      expect(await result).toBe('two-factor');
    }

    it('sends the code with the challenge token, then holds a session', async () => {
      setup();
      await passwordStep();
      expect(auth.twoFactorPending()).toBe(true);
      expect(auth.isAuthenticated()).toBe(false);

      const second = auth.completeTwoFactor('123456');
      const request = http.expectOne('https://api.example.com/api/v1/auth/login/two-factor');
      expect(request.request.headers.get('Authorization')).toBe('Bearer 2fa-token');
      expect(request.request.body).toEqual({ code: '123456', client: 'mobile' });
      request.flush({ session: session('at-mfa', 'rt-mfa', ['User', 'Admin']), passwordChange: null });

      expect(await second).toBe('signed-in');
      expect(auth.twoFactorPending()).toBe(false);
      expect(auth.accessToken()).toBe('at-mfa');
      expect(storage.values.get('refresh-token')).toBe('rt-mfa');
    });

    it('keeps the challenge after a wrong code and drops it when the server says it is dead', async () => {
      setup();
      await passwordStep();

      const wrong = auth.completeTwoFactor('000000');
      http
        .expectOne('https://api.example.com/api/v1/auth/login/two-factor')
        .flush({ errors: { code: ['That code did not work.'] } }, { status: 400, statusText: 'Bad Request' });
      await expect(wrong).rejects.toBeInstanceOf(ApiError);
      expect(auth.twoFactorPending()).toBe(true);

      const stale = auth.completeTwoFactor('123456');
      http
        .expectOne('https://api.example.com/api/v1/auth/login/two-factor')
        .flush(null, { status: 401, statusText: 'Unauthorized' });
      await expect(stale).rejects.toMatchObject({ status: 401 });
      expect(auth.twoFactorPending()).toBe(false);
    });

    it('moves on to a forced password change after the code', async () => {
      setup();
      await passwordStep();

      const second = auth.completeTwoFactor('ABCD-EFGH-IJKL-MNOP');
      http
        .expectOne('https://api.example.com/api/v1/auth/login/two-factor')
        .flush({ session: null, passwordChange: { changeToken: 'pwd-token', expiresIn: 300 } });

      expect(await second).toBe('password-change');
      expect(auth.passwordChangePending()).toBe(true);
    });

    it('refuses an expired challenge locally', async () => {
      setup();
      vi.useFakeTimers({ toFake: ['Date'] });
      await passwordStep(300);
      vi.setSystemTime(Date.now() + 301_000);

      await expect(auth.completeTwoFactor('123456')).rejects.toMatchObject({ code: 'challenge_expired' });
      expect(auth.twoFactorPending()).toBe(false);
    });

    it('turning it on replaces the session with the verified one the server returns', async () => {
      setup();
      const login = auth.login('admin@example.com', 'pw');
      http
        .expectOne('https://api.example.com/api/v1/auth/login')
        .flush({ session: session('at-1', 'rt-1', ['User', 'Admin']), passwordChange: null });
      await login;
      const twoFactor = TestBed.inject(TwoFactorService);

      const enable = twoFactor.enable('123456');
      const request = http.expectOne('https://api.example.com/api/v1/account/two-factor/enable');
      expect(request.request.headers.get('Authorization')).toBe('Bearer at-1');
      expect(request.request.body).toEqual({ code: '123456', client: 'mobile' });
      const verified = session('at-mfa', 'rt-mfa', ['User', 'Admin']);
      request.flush({
        recoveryCodes: ['AAAA-BBBB-CCCC-DDDD'],
        session: { ...verified, user: { ...verified.user, twoFactorEnabled: true } },
      });

      expect(await enable).toEqual(['AAAA-BBBB-CCCC-DDDD']);
      expect(auth.accessToken()).toBe('at-mfa');
      expect(auth.user()?.twoFactorEnabled).toBe(true);
      expect(storage.values.get('refresh-token')).toBe('rt-mfa');

      const disable = twoFactor.disable('pw', '654321');
      const off = http.expectOne('https://api.example.com/api/v1/account/two-factor/disable');
      expect(off.request.body).toEqual({ password: 'pw', code: '654321' });
      off.flush(null, { status: 204, statusText: 'No Content' });
      await disable;
      expect(auth.user()?.twoFactorEnabled).toBe(false);
    });
  });

  it('refreshes once for concurrent callers', async () => {
    setup('rt-stored');
    const first = auth.refresh();
    const second = auth.refresh();
    await settle();

    http.expectOne('https://api.example.com/api/v1/auth/refresh').flush(session('at-2'));
    expect(await first).toBe(true);
    expect(await second).toBe(true);
  });

  it('ends the session and clears storage when refresh is refused', async () => {
    setup('rt-stored');
    const restoring = auth.restore();
    await settle();
    http.expectOne('https://api.example.com/api/v1/auth/refresh').flush(session('at-1', 'rt-2'));
    await restoring;
    const ended = vi.fn();
    auth.sessionEnded.subscribe(ended);

    const refreshing = auth.refresh();
    await settle();
    http
      .expectOne('https://api.example.com/api/v1/auth/refresh')
      .flush({ title: 'Unauthorized' }, { status: 401, statusText: 'Unauthorized' });

    expect(await refreshing).toBe(false);
    expect(auth.status()).toBe('anonymous');
    expect(storage.values.size).toBe(0);
    expect(ended).toHaveBeenCalledWith('expired');
  });

  it('keeps the stored token when the API is unreachable at start-up', async () => {
    setup('rt-stored');
    const restoring = auth.restore();
    await settle();
    http
      .expectOne('https://api.example.com/api/v1/auth/refresh')
      .error(new ProgressEvent('error'), { status: 0 });
    await restoring;

    expect(auth.status()).toBe('anonymous');
    expect(storage.values.get('refresh-token')).toBe('rt-stored');
  });

  it('refreshes shortly before the access token expires', async () => {
    vi.useFakeTimers();
    setup();
    const login = auth.login('ada@example.com', 'pw');
    http
      .expectOne('https://api.example.com/api/v1/auth/login')
      .flush({ session: session('at-1', 'rt-1'), passwordChange: null });
    await login;

    await vi.advanceTimersByTimeAsync(540_000);
    http.expectOne('https://api.example.com/api/v1/auth/refresh').flush(session('at-2', 'rt-2'));
    await vi.advanceTimersByTimeAsync(0);
    expect(auth.accessToken()).toBe('at-2');
  });

  it('signs out locally even when the server cannot be reached', async () => {
    setup();
    const login = auth.login('ada@example.com', 'pw');
    http
      .expectOne('https://api.example.com/api/v1/auth/login')
      .flush({ session: session('at-1', 'rt-1'), passwordChange: null });
    await login;

    const logout = auth.logout();
    await settle();
    const request = http.expectOne('https://api.example.com/api/v1/auth/logout');
    expect(request.request.body).toEqual({ refreshToken: 'rt-1' });
    request.error(new ProgressEvent('error'), { status: 0 });
    await logout;

    expect(auth.status()).toBe('anonymous');
    expect(storage.values.size).toBe(0);
  });

  describe('interceptors', () => {
    async function signIn() {
      const login = auth.login('ada@example.com', 'pw');
      http
        .expectOne('https://api.example.com/api/v1/auth/login')
        .flush({ session: session('at-1', 'rt-1'), passwordChange: null });
      await login;
    }

    it('attaches the bearer token to API calls but never to other origins', async () => {
      setup();
      await signIn();
      const client = TestBed.inject(HttpClient);

      void firstValueFrom(client.get('https://api.example.com/api/v1/projects'));
      void firstValueFrom(client.get('https://cdn.example.com/api/v1/thing'));

      expect(
        http.expectOne('https://api.example.com/api/v1/projects').request.headers.get('Authorization'),
      ).toBe('Bearer at-1');
      expect(
        http.expectOne('https://cdn.example.com/api/v1/thing').request.headers.has('Authorization'),
      ).toBe(false);
    });

    it('refreshes and retries once on 401', async () => {
      setup();
      await signIn();
      const result = firstValueFrom(
        TestBed.inject(HttpClient).get<{ ok: boolean }>('https://api.example.com/api/v1/projects'),
      );

      http
        .expectOne('https://api.example.com/api/v1/projects')
        .flush(null, { status: 401, statusText: 'Unauthorized' });
      await settle();
      http.expectOne('https://api.example.com/api/v1/auth/refresh').flush(session('at-2', 'rt-2'));
      await settle();
      const retry = http.expectOne('https://api.example.com/api/v1/projects');
      expect(retry.request.headers.get('Authorization')).toBe('Bearer at-2');
      retry.flush({ ok: true });

      expect(await result).toEqual({ ok: true });
    });

    it('gives up after a failed refresh and surfaces the original 401', async () => {
      setup();
      await signIn();
      const result = firstValueFrom(
        TestBed.inject(HttpClient).get('https://api.example.com/api/v1/projects'),
      ).catch((e: { status: number }) => e.status);

      http
        .expectOne('https://api.example.com/api/v1/projects')
        .flush(null, { status: 401, statusText: 'Unauthorized' });
      await settle();
      http
        .expectOne('https://api.example.com/api/v1/auth/refresh')
        .flush(null, { status: 401, statusText: 'Unauthorized' });

      expect(await result).toBe(401);
      expect(auth.status()).toBe('anonymous');
    });

    it('does not refresh for anonymous callers', async () => {
      setup();
      await auth.restore();
      const result = firstValueFrom(
        TestBed.inject(HttpClient).get('https://api.example.com/api/v1/projects'),
      ).catch((e: { status: number }) => e.status);
      http
        .expectOne('https://api.example.com/api/v1/projects')
        .flush(null, { status: 401, statusText: 'Unauthorized' });

      expect(await result).toBe(401);
    });
  });

  describe('AccountService', () => {
    it('deleting the account ends the local session', async () => {
      setup();
      const login = auth.login('ada@example.com', 'pw');
      http
        .expectOne('https://api.example.com/api/v1/auth/login')
        .flush({ session: session('at-1', 'rt-1'), passwordChange: null });
      await login;

      const deletion = TestBed.inject(AccountService).deleteAccount('pw');
      const request = http.expectOne('https://api.example.com/api/v1/account');
      expect(request.request.method).toBe('DELETE');
      expect(request.request.body).toEqual({ password: 'pw' });
      request.flush({ message: 'Deleted' }, { status: 202, statusText: 'Accepted' });
      await deletion;

      expect(auth.status()).toBe('anonymous');
      expect(storage.values.size).toBe(0);
    });

    it('profile updates refresh the signed-in user', async () => {
      setup();
      const login = auth.login('ada@example.com', 'pw');
      http
        .expectOne('https://api.example.com/api/v1/auth/login')
        .flush({ session: session('at-1', 'rt-1'), passwordChange: null });
      await login;

      const update = TestBed.inject(AccountService).updateProfile('Ada L.');
      http.expectOne('https://api.example.com/api/v1/account').flush({ ...user, displayName: 'Ada L.' });
      await update;

      expect(auth.user()?.displayName).toBe('Ada L.');
    });

    it('withdraws photo consent and acknowledges the current privacy notice', async () => {
      setup();
      const login = auth.login('ada@example.com', 'pw');
      http.expectOne('https://api.example.com/api/v1/auth/login').flush({
        session: {
          ...session('at-1', 'rt-1'),
          user: { ...user, photoConsentVersion: 1, privacyNoticeVersion: 1 },
        },
        passwordChange: null,
      });
      await login;
      expect(needsPrivacyNotice(auth.user())).toBe(true);
      const accounts = TestBed.inject(AccountService);

      const withdraw = accounts.withdrawPhotoConsent();
      const withdrawal = http.expectOne('https://api.example.com/api/v1/account/photo-consent');
      expect(withdrawal.request.method).toBe('DELETE');
      withdrawal.flush({ ...user, photoConsentVersion: null, privacyNoticeVersion: 1 });
      await withdraw;
      expect(auth.user()?.photoConsentVersion).toBeNull();

      const accept = accounts.acceptPrivacyNotice();
      const acknowledgement = http.expectOne('https://api.example.com/api/v1/account/privacy-notice');
      expect(acknowledgement.request.body).toEqual({ version: PRIVACY_NOTICE_VERSION });
      acknowledgement.flush(user);
      await accept;
      expect(needsPrivacyNotice(auth.user())).toBe(false);
    });
  });

  it('registers with the privacy notice version the person has read', async () => {
    setup();
    const register = auth.register('ada@example.com', 'a long password', 'Ada');
    const request = http.expectOne('https://api.example.com/api/v1/auth/register');
    expect(request.request.body).toEqual({
      email: 'ada@example.com',
      password: 'a long password',
      displayName: 'Ada',
      privacyNoticeVersion: PRIVACY_NOTICE_VERSION,
    });
    request.flush({ message: 'ok' }, { status: 202, statusText: 'Accepted' });
    await register;
  });

  it('uses the mobile token store', () => {
    setup();
    expect(TestBed.inject(TokenStore).client).toBe('mobile');
  });
});
