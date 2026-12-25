import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, Injector, effect, inject, signal, untracked } from '@angular/core';
import { AuthService, withTimeLimit } from './auth.service';
import { UploadsInProgress } from './uploads-in-progress';

/** Signed out after this long without activity (ADR-160). Auth:WebRefreshSlidingMinutes on the server depends on it. */
export const IDLE_LIMIT_MS = 10 * 60_000;
/** The warning shows for this last part of it. */
export const IDLE_WARNING_MS = 60_000;
/** Activity refreshes a session once it is this old. The server's window must exceed this plus the idle limit. */
export const KEEP_ALIVE_MS = 4 * 60_000;
/** Uploads put the sign-out off for at most this long after the person last did something: one that hangs can't hold it. */
export const UPLOAD_HOLD_MS = 30 * 60_000;
const KEEP_ALIVE_RETRY_MS = 30_000;
/** Activity is noted, and told to other tabs, at most this often. */
const ACTIVITY_THROTTLE_MS = 1_000;
/** A failing save or an unreachable server can't hold up the sign-out for longer than these. */
export const SAVE_LIMIT_MS = 5_000;
export const REVOKE_LIMIT_MS = 3_000;
/** How long a tab that thinks time is up waits for another tab to say otherwise. */
export const PEER_REPLY_MS = 250;
const CHANNEL = 'sc-idle';

export type IdlePhase = 'off' | 'active' | 'warning' | 'ending';
export type IdleOutcome = 'idle' | 'signed-out';

export interface IdleHooks {
  /** Saves the open page's work; false when something is left unsaved. */
  save(): Promise<boolean>;
  /** Leaves for the sign-in page, once the session has ended. */
  leave(outcome: IdleOutcome, unsaved: boolean): Promise<unknown>;
}

/** Between tabs of the same origin: times and outcomes only, never tokens or personal data. */
type TabMessage =
  /** `held`: an upload kept the session going, not the person. */
  | { readonly type: 'activity'; readonly at: number; readonly held?: true }
  | { readonly type: 'still-active?' }
  | { readonly type: 'ended'; readonly outcome: IdleOutcome };

/**
 * Pointer moves count only when the pointer really moved. `scroll` is left out because code scrolls too: wheel, touch,
 * keys and pressing a scrollbar are the person's side of it.
 */
const ACTIVITY_EVENTS: readonly (readonly [name: string, passive: boolean])[] = [
  ['pointerdown', false],
  ['pointermove', true],
  ['click', false],
  ['keydown', false],
  ['input', true],
  ['wheel', true],
  ['touchstart', true],
  ['touchmove', true],
];

/**
 * Web only: ends the session after {@link IDLE_LIMIT_MS} without activity in any tab, with a warning first.
 * Everything is measured against the wall clock, so a page that slept past its deadline signs out as soon as anything
 * runs in it. API calls, polling, autosave and refreshes are not activity. Uploads aren't either, but the sign-out
 * waits for them, up to {@link UPLOAD_HOLD_MS}.
 */
@Injectable({ providedIn: 'root' })
export class IdleSession {
  private readonly auth = inject(AuthService);
  private readonly uploads = inject(UploadsInProgress);
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(Injector);

  private readonly currentPhase = signal<IdlePhase>('off');
  private readonly left = signal(0);
  private readonly unsavedWork = signal(false);

  readonly phase = this.currentPhase.asReadonly();
  readonly secondsLeft = this.left.asReadonly();
  /** The open page has work that could not be saved when the warning came up. */
  readonly unsaved = this.unsavedWork.asReadonly();

  private hooks: IdleHooks | null = null;
  /** What the deadline counts from: the person's last activity in any tab, or an upload that was still running. */
  private lastActivity = 0;
  /** The person's last activity in any tab. */
  private lastByPerson = 0;
  private lastLocalActivity = 0;
  private lastPointer = '';
  private lastKeepAlive = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private listeners: AbortController | null = null;
  private channel: BroadcastChannel | null = null;
  private endedElsewhere: IdleOutcome | null = null;

  private readonly destroyRef = inject(DestroyRef);

  constructor() {
    this.destroyRef.onDestroy(() => this.stop());
  }

  /** Watches every signed-in session from now on. Nothing runs while signed out. */
  start(hooks: IdleHooks): void {
    if (this.hooks) return;
    this.hooks = hooks;
    this.auth.guardRefresh(() => this.withinLimit());
    effect(
      () => {
        const signedIn = this.auth.isAuthenticated();
        untracked(() => {
          if (signedIn && this.currentPhase() === 'off') this.begin();
          // While ending, the page stays covered until the sign-in page is there.
          else if (!signedIn && this.currentPhase() !== 'ending') this.stop();
        });
      },
      { injector: this.injector },
    );
    // Signing out anywhere in this tab (the header, everywhere, a deleted account) ends the other tabs too: they share
    // the session. This runs before the effect above closes the channel.
    const ended = this.auth.sessionEnded.subscribe((reason) => {
      const phase = this.currentPhase();
      if (reason === 'signed-out' && (phase === 'active' || phase === 'warning'))
        this.post({ type: 'ended', outcome: 'signed-out' });
    });
    this.destroyRef.onDestroy(() => ended.unsubscribe());
  }

  /** The warning's "Stay signed in": the one thing that counts as activity while it shows. */
  stay(): void {
    if (this.currentPhase() === 'warning' && this.withinLimit()) {
      this.noteActivity(Date.now());
      this.withinLimit();
    }
  }

  signOutNow(): Promise<void> {
    return this.finish('signed-out');
  }

  private begin(): void {
    this.currentPhase.set('active');
    this.unsavedWork.set(false);
    this.endedElsewhere = null;
    const window = this.document.defaultView;
    if (!window) return;

    this.listeners = new AbortController();
    const { signal } = this.listeners;
    for (const [name, passive] of ACTIVITY_EVENTS) {
      window.addEventListener(name, (event) => this.onActivity(event), { capture: true, passive, signal });
    }
    // Coming back to the page isn't activity, but it is the moment to notice that time is up.
    const wake = () => void this.withinLimit();
    this.document.addEventListener('visibilitychange', wake, { signal });
    this.document.addEventListener('resume', wake, { signal });
    window.addEventListener('pageshow', wake, { signal });
    window.addEventListener('focus', wake, { signal });

    if (typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel(CHANNEL);
      this.channel.onmessage = (event: MessageEvent<unknown>) => this.onMessage(event.data);
    }
    // Signing in or opening a page is something the person did.
    this.lastActivity = 0;
    this.lastByPerson = 0;
    this.lastKeepAlive = 0;
    this.noteActivity(Date.now());
    this.withinLimit();
  }

  private stop(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.listeners?.abort();
    this.listeners = null;
    this.channel?.close();
    this.channel = null;
    this.currentPhase.set('off');
  }

  private onActivity(event: Event): void {
    const now = Date.now();
    if (event.type === 'pointermove' && !this.pointerMoved(event as PointerEvent)) return;
    const sinceLast = now - this.lastLocalActivity;
    if (this.currentPhase() === 'active' && sinceLast >= 0 && sinceLast < ACTIVITY_THROTTLE_MS) return;

    if (!this.withinLimit()) {
      // The event that woke the page must not press a button or follow a link in it. The warning's own dialog has
      // nothing to press by now.
      event.stopImmediatePropagation();
      if (event.cancelable) event.preventDefault();
      return;
    }
    if (this.currentPhase() !== 'active') return;
    this.noteActivity(now);
  }

  /** Browsers may repeat a pointer event when the page changes under a pointer that is lying still. */
  private pointerMoved(event: PointerEvent): boolean {
    const at = `${event.screenX},${event.screenY}`;
    const moved = at !== this.lastPointer || !!event.movementX || !!event.movementY;
    this.lastPointer = at;
    return moved;
  }

  private noteActivity(now: number): void {
    this.lastActivity = Math.max(this.lastActivity, now);
    this.lastByPerson = Math.max(this.lastByPerson, now);
    this.lastLocalActivity = now;
    this.post({ type: 'activity', at: now });
    this.keepAlive(now);
  }

  /** An upload is still running as the warning is due: the deadline moves on, here and in the other tabs. */
  private holdForUpload(now: number): boolean {
    if (!this.uploads.running() || now - this.lastByPerson >= UPLOAD_HOLD_MS) return false;
    this.lastActivity = now;
    this.post({ type: 'activity', at: now, held: true });
    this.keepAlive(now);
    return true;
  }

  private keepAlive(now: number): void {
    // Someone orbiting a 3D room makes no API calls, so their activity has to keep the server's session going.
    const age = this.auth.sessionAgeMs();
    if (age !== null && Math.abs(age) >= KEEP_ALIVE_MS && now - this.lastKeepAlive >= KEEP_ALIVE_RETRY_MS) {
      this.lastKeepAlive = now;
      void this.auth.refresh();
    }
  }

  /** Compares the clock with the deadline and acts on it: warns, counts down, or signs out. */
  private withinLimit(): boolean {
    if (this.currentPhase() === 'off') return true;
    if (this.currentPhase() === 'ending') return false;
    const now = Date.now();
    this.lastActivity = Math.min(this.lastActivity, now); // the clock was set back
    this.lastByPerson = Math.min(this.lastByPerson, now);
    let left = this.lastActivity + IDLE_LIMIT_MS - now;
    if (left <= 0) {
      void this.finish('idle');
      return false;
    }
    // Only before the deadline: a computer that slept past it signs out, upload or not.
    if (left <= IDLE_WARNING_MS && this.holdForUpload(now)) left = IDLE_LIMIT_MS;

    clearTimeout(this.timer);
    if (left > IDLE_WARNING_MS) {
      this.currentPhase.set('active');
      this.timer = setTimeout(() => this.withinLimit(), left - IDLE_WARNING_MS);
      return true;
    }
    this.left.set(Math.ceil(left / 1000));
    this.timer = setTimeout(() => this.withinLimit(), left % 1000 || 1000);
    if (this.currentPhase() !== 'warning') {
      this.currentPhase.set('warning');
      // Save now, while a refresh is still allowed, and so the warning can say if something can't be saved.
      this.unsavedWork.set(false);
      void this.save().then((saved) => this.unsavedWork.set(!saved));
    }
    return true;
  }

  private onMessage(data: unknown): void {
    if (typeof data !== 'object' || data === null) return;
    const message = data as TabMessage;
    if (message.type === 'activity') {
      if (typeof message.at !== 'number' || !Number.isFinite(message.at)) return;
      const at = Math.min(message.at, Date.now());
      this.lastActivity = Math.max(this.lastActivity, at);
      if (!message.held) this.lastByPerson = Math.max(this.lastByPerson, at);
      if (this.currentPhase() === 'warning') this.withinLimit();
    } else if (message.type === 'still-active?') {
      if (this.withinLimit()) this.post({ type: 'activity', at: this.lastActivity });
    } else if (message.type === 'ended') {
      const outcome = message.outcome === 'signed-out' ? 'signed-out' : 'idle';
      this.endedElsewhere = outcome;
      void this.finish(outcome);
    }
  }

  private async finish(outcome: IdleOutcome): Promise<void> {
    const phase = this.currentPhase();
    if (phase === 'off' || phase === 'ending') return;
    clearTimeout(this.timer);
    // From here no refresh is allowed and the page is covered.
    this.currentPhase.set('ending');

    // The session may also have ended by itself while asking (a refused refresh): then this page has to go as well.
    const carryOn = outcome === 'idle' && !this.endedElsewhere && (await this.activeElsewhere());
    if (carryOn && this.auth.isAuthenticated()) {
      this.currentPhase.set('active');
      this.withinLimit();
      return;
    }
    const elsewhere = this.endedElsewhere;
    // Told before saving, so the tabs save side by side.
    if (!elsewhere) this.post({ type: 'ended', outcome });
    const saved = await this.save();
    // The tab that ended the session revokes it. Doing it again here could hit a session started since.
    await (elsewhere ? this.auth.endSession('signed-out') : this.auth.logoutWithin(REVOKE_LIMIT_MS));
    try {
      await this.hooks?.leave(elsewhere ?? outcome, !saved);
    } finally {
      this.stop();
    }
  }

  /** A tab that was frozen in the background may have missed what happened in the others. */
  private async activeElsewhere(): Promise<boolean> {
    if (!this.channel) return false;
    this.post({ type: 'still-active?' });
    await new Promise((resolve) => setTimeout(resolve, PEER_REPLY_MS));
    return !this.endedElsewhere && this.lastActivity + IDLE_LIMIT_MS > Date.now();
  }

  private async save(): Promise<boolean> {
    try {
      return await withTimeLimit(this.hooks?.save() ?? Promise.resolve(true), SAVE_LIMIT_MS, false);
    } catch {
      return false;
    }
  }

  private post(message: TabMessage): void {
    this.channel?.postMessage(message);
  }
}
