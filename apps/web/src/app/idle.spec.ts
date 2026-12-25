import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import {
  AccountService,
  AuthService,
  HealthService,
  IdleSession,
  type IdleHooks,
  type IdlePhase,
} from '@spacecraft/shared/data-access';
import { Subject } from 'rxjs';
import { App } from './app';
import { savePage, unlessSignedOut } from './shared/forced-leave';
import { IdleWarning } from './shared/idle-warning';

@Component({ selector: 'sc-test-plan', template: 'Plan' })
class PlanPage {
  hasUnsavedChanges = () => true;
}

@Component({ selector: 'sc-test-login', template: 'Login' })
class LoginPage {}

function fakeIdle() {
  return {
    phase: signal<IdlePhase>('off'),
    secondsLeft: signal(60),
    unsaved: signal(false),
    stay: vi.fn(),
    signOutNow: vi.fn(),
    hooks: null as IdleHooks | null,
    start(hooks: IdleHooks) {
      this.hooks = hooks;
    },
  };
}

describe('IdleWarning', () => {
  async function render() {
    const idle = fakeIdle();
    TestBed.configureTestingModule({ providers: [{ provide: IdleSession, useValue: idle }] });
    const fixture = TestBed.createComponent(IdleWarning);
    await fixture.whenStable();
    const dialog = (fixture.nativeElement as HTMLElement).querySelector('dialog') as HTMLDialogElement;
    return { idle, fixture, dialog };
  }

  it('opens as a described alert dialog that starts on Stay signed in', async () => {
    const { idle, fixture, dialog } = await render();
    expect(dialog.open).toBe(false);
    idle.phase.set('warning');
    await fixture.whenStable();

    expect(dialog.open).toBe(true);
    expect(dialog.getAttribute('role')).toBe('alertdialog');
    for (const attribute of ['aria-labelledby', 'aria-describedby'])
      expect(dialog.querySelector(`#${dialog.getAttribute(attribute)}`)).not.toBeNull();
    const [stay, now] = Array.from(dialog.querySelectorAll('button'));
    expect(stay.hasAttribute('autofocus')).toBe(true);
    stay.click();
    expect(idle.stay).toHaveBeenCalledTimes(1);
    now.click();
    expect(idle.signOutNow).toHaveBeenCalledTimes(1);

    idle.phase.set('active');
    await fixture.whenStable();
    expect(dialog.open).toBe(false);
  });

  it('counts down for the eye but announces only at 30 and 10 seconds', async () => {
    const { idle, fixture, dialog } = await render();
    idle.phase.set('warning');
    const heard = new Set<string>();
    for (let s = 60; s > 0; s--) {
      idle.secondsLeft.set(s);
      await fixture.whenStable();
      expect(dialog.querySelector('.count')?.textContent).toContain(String(s));
      heard.add(dialog.querySelector('[role=status]')?.textContent ?? '');
    }
    expect(dialog.querySelector('.count')?.getAttribute('aria-hidden')).toBe('true');
    expect([...heard]).toEqual(['', 'Signing out in 30 seconds.', 'Signing out in 10 seconds.']);
  });

  it('says when the page has unsaved changes', async () => {
    const { idle, fixture, dialog } = await render();
    idle.phase.set('warning');
    idle.unsaved.set(true);
    await fixture.whenStable();
    expect(dialog.textContent).toContain("changes that aren't saved");
  });

  it('Esc stays signed in; while signing out nothing uncovers the page', async () => {
    const { idle, fixture, dialog } = await render();
    idle.phase.set('warning');
    await fixture.whenStable();
    const esc = new Event('cancel', { cancelable: true });
    dialog.dispatchEvent(esc);
    expect(esc.defaultPrevented).toBe(true);
    expect(idle.stay).toHaveBeenCalledTimes(1);

    idle.phase.set('ending');
    await fixture.whenStable();
    expect(dialog.querySelectorAll('button')).toHaveLength(0);
    dialog.close();
    dialog.dispatchEvent(new Event('close'));
    expect(dialog.open).toBe(true);
  });
});

describe('savePage', () => {
  it('uses what the page offers', async () => {
    expect(await savePage(null)).toBe(true);
    expect(await savePage({ flush: () => Promise.resolve(false) })).toBe(false);
    const canLeave = vi.fn(() => Promise.resolve(true));
    expect(await savePage({ canLeave })).toBe(true);
    expect(canLeave).toHaveBeenCalled();
    expect(await savePage({ hasUnsavedChanges: () => true })).toBe(false);
    expect(await savePage({ hasUnsavedChanges: () => false })).toBe(true);
    // The tracer lets go whatever happened to its save, so what is left counts.
    expect(await savePage({ canLeave, hasUnsavedChanges: () => true })).toBe(false);
  });
});

describe('leaving after an idle sign-out', () => {
  it('goes to sign-in with the reason and the way back, past a guard that would ask', async () => {
    const idle = fakeIdle();
    const guard = vi.fn(() => false);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'app/rooms/:id/plan', component: PlanPage, canDeactivate: [unlessSignedOut(guard)] },
          { path: 'auth/login', component: LoginPage },
          { path: '', component: LoginPage },
        ]),
        { provide: IdleSession, useValue: idle },
        { provide: AccountService, useValue: {} },
        { provide: HealthService, useValue: { start: vi.fn(), status: signal('online') } },
        {
          provide: AuthService,
          useValue: {
            restore: () => Promise.resolve(),
            sessionEnded: new Subject(),
            isAuthenticated: signal(true),
            isAdmin: signal(false),
            status: signal('unknown'),
            user: signal(null),
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(App);
    const router = TestBed.inject(Router);
    await fixture.whenStable();
    await router.navigateByUrl('/app/rooms/7/plan?view=3d');
    await fixture.whenStable();

    // A page inside a project lights the header's Projects link without claiming to be that page.
    const projects = () => (fixture.nativeElement as HTMLElement).querySelector('a[href="/app/projects"]');
    expect(projects()?.getAttribute('aria-current')).toBe('true');
    expect(projects()?.classList).toContain('is-active');

    expect(await idle.hooks?.save()).toBe(false);
    await router.navigateByUrl('/auth/login');
    expect(guard).toHaveBeenCalledTimes(1);
    expect(router.url).toBe('/app/rooms/7/plan?view=3d');

    await idle.hooks?.leave('idle', true);
    expect(guard).toHaveBeenCalledTimes(1);
    expect(router.parseUrl(router.url).queryParams).toEqual({
      reason: 'idle-unsaved',
      returnUrl: '/app/rooms/7/plan?view=3d',
    });
    expect(router.url).toMatch(/^\/auth\/login\?/);
  });
});
