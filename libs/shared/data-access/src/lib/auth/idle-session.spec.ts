import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { AuthSession } from '@spacecraft/shared/models';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { provideApiConfig } from '../api-config';
import { AuthService } from './auth.service';
import { IDLE_LIMIT_MS, IdleSession, PEER_REPLY_MS, SAVE_LIMIT_MS, UPLOAD_HOLD_MS } from './idle-session';
import { provideWebAuth } from './provide-auth';
import { UploadsInProgress } from './uploads-in-progress';

const MINUTE = 60_000;
const REFRESH = '/api/v1/auth/refresh';
const LOGOUT = '/api/v1/auth/logout';

const session = (accessToken: string): AuthSession => ({
  accessToken,
  expiresIn: 600,
  refreshToken: null,
  user: {
    id: '1',
    email: 'a@b.co',
    displayName: 'A',
    roles: ['User'],
    photoConsentVersion: null,
    privacyNoticeVersion: 1,
    twoFactorEnabled: false,
  },
});

/** Delivers synchronously to the other channels of the same name, like the browser does between tabs. */
class FakeChannel {
  static open: FakeChannel[] = [];
  static sent: unknown[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  constructor(readonly name: string) {
    FakeChannel.open.push(this);
  }
  postMessage(data: unknown) {
    FakeChannel.sent.push(data);
    for (const other of [...FakeChannel.open]) {
      if (other !== this && other.name === this.name) other.onmessage?.({ data });
    }
  }
  close() {
    FakeChannel.open = FakeChannel.open.filter((c) => c !== this);
  }
}

describe('IdleSession', () => {
  let http: HttpTestingController;
  let auth: AuthService;
  let idle: IdleSession;
  let save: ReturnType<typeof vi.fn<() => Promise<boolean>>>;
  let leave: ReturnType<typeof vi.fn<(outcome: string, unsaved: boolean) => Promise<void>>>;

  const run = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const act = (type = 'keydown') => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    document.body.dispatchEvent(event);
    return event;
  };
  /** The clock moves on but nothing runs, as when the computer sleeps. */
  const sleep = (ms: number) => vi.setSystemTime(Date.now() + ms);
  const otherTab = () => {
    const tab = new FakeChannel('sc-idle');
    const received: { type: string }[] = [];
    tab.onmessage = (event) => received.push(event.data as { type: string });
    return { tab, received };
  };

  async function signIn() {
    const login = auth.login('a@b.co', 'pw');
    http.expectOne('/api/v1/auth/login').flush({ session: session('at-1'), passwordChange: null });
    await login;
    TestBed.tick();
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('BroadcastChannel', FakeChannel);
    vi.spyOn(document, 'cookie', 'get').mockReturnValue('XSRF-TOKEN=abc; __Secure-sc_session=1');
    FakeChannel.open = [];
    FakeChannel.sent = [];
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideApiConfig({ baseUrl: '' }),
        provideWebAuth(),
      ],
    });
    http = TestBed.inject(HttpTestingController);
    auth = TestBed.inject(AuthService);
    idle = TestBed.inject(IdleSession);
    save = vi.fn(() => Promise.resolve(true));
    leave = vi.fn(() => Promise.resolve());
    idle.start({ save, leave });
    TestBed.tick();
  });

  afterEach(() => {
    http.verify();
    TestBed.resetTestingModule();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** Answers the sign-out call and lets it finish. */
  async function revoked() {
    http.expectOne(LOGOUT).flush(null, { status: 204, statusText: 'No Content' });
    await run(0);
  }

  it('runs nothing while signed out', async () => {
    const add = vi.spyOn(window, 'addEventListener');
    expect(vi.getTimerCount()).toBe(0);
    expect(FakeChannel.open).toHaveLength(0);
    act();
    await run(20 * MINUTE);
    expect(idle.phase()).toBe('off');
    expect(add).not.toHaveBeenCalled();
    expect(leave).not.toHaveBeenCalled();
  });

  it('warns for the last minute, then saves, revokes the session and leaves', async () => {
    await signIn();
    await run(9 * MINUTE - 1);
    expect(idle.phase()).toBe('active');
    await run(1);
    expect(idle.phase()).toBe('warning');
    expect(idle.secondsLeft()).toBe(60);
    await run(15_000);
    expect(idle.secondsLeft()).toBe(45);

    await run(45_000);
    expect(idle.phase()).toBe('ending');
    expect(auth.isAuthenticated()).toBe(true);
    await run(PEER_REPLY_MS);
    expect(save).toHaveBeenCalledTimes(2); // with the warning, and at the end
    await revoked();

    expect(auth.status()).toBe('anonymous');
    expect(leave).toHaveBeenCalledExactlyOnceWith('idle', false);
    expect(idle.phase()).toBe('off');
    expect(vi.getTimerCount()).toBe(0);
    expect(FakeChannel.open).toHaveLength(0);
  });

  it.each(['pointerdown', 'keydown', 'wheel', 'touchmove', 'click', 'input'])(
    '%s is activity',
    async (type) => {
      await signIn();
      await run(3 * MINUTE);
      act(type);
      await run(8 * MINUTE);
      expect(idle.phase()).toBe('active');
      await run(MINUTE);
      expect(idle.phase()).toBe('warning');
    },
  );

  it('counts pointer moves only when the pointer moved', async () => {
    await signIn();
    const move = (screenX: number) =>
      document.body.dispatchEvent(
        Object.assign(new Event('pointermove', { bubbles: true }), { screenX, screenY: 5 }),
      );
    move(1);
    await run(3 * MINUTE);
    move(1);
    await run(6 * MINUTE);
    expect(idle.phase()).toBe('warning');
    idle.stay();
    await run(3 * MINUTE);
    move(2);
    await run(6 * MINUTE);
    expect(idle.phase()).toBe('active');
    http.expectOne(REFRESH).flush(session('at-2')); // from staying signed in
  });

  it('does not count refreshes, API calls or scrolling by code as activity', async () => {
    await signIn();
    await run(8 * MINUTE);
    const refreshing = auth.refresh();
    await run(0);
    http.expectOne(REFRESH).flush(session('at-2'));
    await refreshing;
    act('scroll');
    await run(MINUTE);
    expect(idle.phase()).toBe('warning');
  });

  it('stays only when asked to while the warning shows', async () => {
    await signIn();
    await run(9 * MINUTE + 5_000);
    act('pointermove');
    act('pointerdown');
    act('keydown');
    expect(idle.phase()).toBe('warning');

    idle.stay();
    expect(idle.phase()).toBe('active');
    await run(0);
    http.expectOne(REFRESH).flush(session('at-2'));
    await run(9 * MINUTE - 1);
    expect(idle.phase()).toBe('active');
    await run(1);
    expect(idle.phase()).toBe('warning');
  });

  it('signs out at once when asked to', async () => {
    await signIn();
    await run(9 * MINUTE);
    void idle.signOutNow();
    await run(0);
    await revoked();
    expect(leave).toHaveBeenCalledExactlyOnceWith('signed-out', false);
  });

  it('refreshes on activity once the session is 4 minutes old, and never while idle', async () => {
    await signIn();
    await run(4 * MINUTE - 1_001);
    act();
    http.expectNone(REFRESH);
    await run(1_001);
    act();
    await run(0);
    http.expectOne(REFRESH).flush(null, { status: 503, statusText: 'Unavailable' });
    await run(10_000);
    act();
    await run(0);
    http.expectNone(REFRESH); // not hammering a server in trouble
    await run(20_000);
    act();
    await run(0);
    http.expectOne(REFRESH).flush(session('at-2'));
    await run(8 * MINUTE);
    http.expectNone(REFRESH);
  });

  describe('while something uploads', () => {
    const answerRefresh = () => {
      for (const r of http.match(REFRESH)) r.flush(session('at-n'));
    };

    it('neither warns nor signs out, keeps the server session, and counts 10 minutes again once it is done', async () => {
      await signIn();
      const done = TestBed.inject(UploadsInProgress).begin();
      await run(9 * MINUTE);
      expect(idle.phase()).toBe('active');
      http.expectOne(REFRESH).flush(session('at-2'));
      await run(3 * MINUTE);
      expect(idle.phase()).toBe('active');
      done();
      done();
      await run(6 * MINUTE);
      expect(idle.phase()).toBe('warning');
      await run(MINUTE + PEER_REPLY_MS);
      await revoked();
      expect(leave).toHaveBeenCalledWith('idle', false);
    });

    it('holds for so long at most, also with uploads in two tabs', async () => {
      await signIn();
      TestBed.inject(UploadsInProgress).begin();
      const { tab } = otherTab();
      for (let at = 0; at < UPLOAD_HOLD_MS + 10 * MINUTE; at += MINUTE) {
        await run(MINUTE);
        answerRefresh();
        // The other tab's own upload: it must not count as the person being here.
        if (at < UPLOAD_HOLD_MS) tab.postMessage({ type: 'activity', at: Date.now(), held: true });
      }
      await run(PEER_REPLY_MS);
      await revoked();
      expect(leave).toHaveBeenCalledWith('idle', false);
    });

    it('does not hold a computer that slept past the deadline', async () => {
      await signIn();
      TestBed.inject(UploadsInProgress).begin();
      sleep(11 * MINUTE);
      act();
      await run(PEER_REPLY_MS);
      await revoked();
      expect(leave).toHaveBeenCalledWith('idle', false);
    });
  });

  describe('after sleeping', () => {
    it('signs out on the first event, which goes no further, and refuses to refresh', async () => {
      await signIn();
      const pressed = vi.fn();
      document.body.addEventListener('click', pressed);
      sleep(IDLE_LIMIT_MS);

      const event = act('click');
      expect(idle.phase()).toBe('ending');
      expect(pressed).not.toHaveBeenCalled();
      expect(event.defaultPrevented).toBe(true);
      expect(await auth.refresh()).toBe(false);
      http.expectNone(REFRESH);

      await run(PEER_REPLY_MS);
      await revoked();
      expect(leave).toHaveBeenCalledWith('idle', false);
      document.body.removeEventListener('click', pressed);
    });

    it('signs out when a refresh is what wakes first', async () => {
      await signIn();
      sleep(IDLE_LIMIT_MS + 1);
      expect(await auth.refresh()).toBe(false);
      http.expectNone(REFRESH);
      expect(idle.phase()).toBe('ending');
      await run(PEER_REPLY_MS);
      await revoked();
    });

    it.each(['visibilitychange', 'resume'])('signs out on %s', async (type) => {
      await signIn();
      sleep(IDLE_LIMIT_MS);
      document.dispatchEvent(new Event(type));
      expect(idle.phase()).toBe('ending');
      await run(PEER_REPLY_MS);
      await revoked();
    });

    it('carries on, without counting the return as activity, before the deadline', async () => {
      await signIn();
      sleep(9 * MINUTE + 30_000);
      document.dispatchEvent(new Event('visibilitychange'));
      expect(idle.phase()).toBe('warning');
      expect(idle.secondsLeft()).toBe(30);
    });
  });

  describe('saving and revoking take limited time', () => {
    it('gives up on a save that hangs and says so', async () => {
      await signIn();
      save.mockReturnValue(new Promise(() => undefined));
      await run(10 * MINUTE + PEER_REPLY_MS);
      http.expectNone(LOGOUT);
      await run(SAVE_LIMIT_MS);
      await revoked();
      expect(leave).toHaveBeenCalledWith('idle', true);
    });

    it('tells the warning when the page could not be saved', async () => {
      await signIn();
      save.mockRejectedValue(new Error('offline'));
      await run(9 * MINUTE);
      expect(idle.phase()).toBe('warning');
      expect(idle.unsaved()).toBe(true);
    });

    it('ends the session here when the server never answers', async () => {
      await signIn();
      await run(10 * MINUTE + PEER_REPLY_MS);
      const pending = http.expectOne(LOGOUT);
      await run(3_000);
      expect(auth.status()).toBe('anonymous');
      expect(leave).toHaveBeenCalled();
      pending.flush(null, { status: 204, statusText: 'No Content' });
    });

    it('a refresh answered after the sign-out does not bring the session back', async () => {
      await signIn();
      await run(9 * MINUTE + 59_000);
      void auth.refresh();
      await run(0);
      const late = http.expectOne(REFRESH);
      await run(1_000 + PEER_REPLY_MS);
      await run(3_000);
      http.match(LOGOUT);
      expect(auth.status()).toBe('anonymous');
      late.flush(session('at-late'));
      await run(0);
      // The answer set a live cookie in the browser: it is revoked, not left for whoever comes next.
      http.expectOne(LOGOUT).flush(null, { status: 204, statusText: 'No Content' });
      await run(0);
      expect(auth.status()).toBe('anonymous');
      expect(auth.accessToken()).toBeNull();
    });
  });

  describe('across tabs', () => {
    it("another tab's activity keeps this one signed in and closes its warning", async () => {
      await signIn();
      const { tab } = otherTab();
      await run(9 * MINUTE);
      expect(idle.phase()).toBe('warning');
      tab.postMessage({ type: 'activity', at: Date.now() });
      expect(idle.phase()).toBe('active');
      await run(9 * MINUTE - 1);
      expect(idle.phase()).toBe('active');
    });

    it('sends times and outcomes only, at most once a second', async () => {
      await signIn();
      FakeChannel.sent = [];
      await run(1_000);
      act();
      act();
      act('wheel');
      expect(FakeChannel.sent).toEqual([{ type: 'activity', at: Date.now() }]);
    });

    it('ends with the tab that signed out, saving first and leaving the revoking to it', async () => {
      await signIn();
      const { tab } = otherTab();
      tab.postMessage({ type: 'ended', outcome: 'signed-out' });
      await run(0);
      expect(save).toHaveBeenCalled();
      http.expectNone(LOGOUT);
      expect(auth.status()).toBe('anonymous');
      expect(leave).toHaveBeenCalledWith('signed-out', false);
    });

    it('tells the other tabs when the person signs out here in any other way', async () => {
      await signIn();
      const { received } = otherTab();
      await auth.endSession('signed-out');
      TestBed.tick();
      expect(received.filter((m) => m.type === 'ended')).toEqual([{ type: 'ended', outcome: 'signed-out' }]);
      expect(idle.phase()).toBe('off');
    });

    it('leaves when the session ended while it was asking the other tabs', async () => {
      await signIn();
      const { tab } = otherTab();
      sleep(IDLE_LIMIT_MS);
      document.dispatchEvent(new Event('visibilitychange'));
      tab.postMessage({ type: 'activity', at: Date.now() });
      await auth.endSession('expired');
      await run(PEER_REPLY_MS);
      http.match(LOGOUT).forEach((r) => r.flush(null, { status: 204, statusText: 'No Content' }));
      await run(0);
      expect(leave).toHaveBeenCalledTimes(1);
      expect(idle.phase()).toBe('off');
    });

    it('a tab that slept through the others being used asks before signing everyone out', async () => {
      await signIn();
      const { tab, received } = otherTab();
      tab.onmessage = (event) => {
        received.push(event.data as { type: string });
        if (received.at(-1)?.type === 'still-active?') tab.postMessage({ type: 'activity', at: Date.now() });
      };
      sleep(IDLE_LIMIT_MS);
      document.dispatchEvent(new Event('visibilitychange'));
      expect(idle.phase()).toBe('ending');
      await run(PEER_REPLY_MS);
      expect(idle.phase()).toBe('active');
      expect(auth.isAuthenticated()).toBe(true);
      expect(received.some((m) => m.type === 'ended')).toBe(false);
    });

    it('ignores malformed messages and times in the future', async () => {
      await signIn();
      const { tab } = otherTab();
      await run(5 * MINUTE);
      for (const bad of [null, 'x', { type: 'activity' }, { type: 'activity', at: Infinity }, { type: '?' }])
        tab.postMessage(bad);
      await run(4 * MINUTE);
      expect(idle.phase()).toBe('warning');
      tab.postMessage({ type: 'activity', at: Date.now() + 60 * MINUTE });
      await run(9 * MINUTE);
      expect(idle.phase()).toBe('warning');
    });
  });

  it('stops when the person signs out, and starts afresh with the next session', async () => {
    await signIn();
    await run(8 * MINUTE);
    const logout = auth.logout();
    await run(0);
    await revoked();
    await logout;
    TestBed.tick();
    expect(idle.phase()).toBe('off');
    expect(vi.getTimerCount()).toBe(0);

    await signIn();
    await run(9 * MINUTE - 1);
    expect(idle.phase()).toBe('active');
  });
});
