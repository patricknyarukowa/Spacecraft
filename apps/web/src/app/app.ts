import { DOCUMENT } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, inject, viewChild } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import {
  AuthService,
  HealthService,
  IdleSession,
  type ApiHealth,
  type IdleOutcome,
} from '@spacecraft/shared/data-access';
import { Button, StatusBadge, type StatusTone } from '@spacecraft/shared/ui';
import { filter, map } from 'rxjs';
import { SIGNED_OUT, savePage } from './shared/forced-leave';
import { IdleWarning } from './shared/idle-warning';
import { PrivacyUpdate } from './shared/privacy-update';

const HEALTH_LABEL: Record<ApiHealth, string> = {
  unknown: 'Checking service…',
  online: 'All systems normal',
  degraded: 'Service degraded',
  offline: 'Service unreachable',
};

const HEALTH_TONE: Record<ApiHealth, StatusTone> = {
  unknown: 'neutral',
  online: 'success',
  degraded: 'warning',
  offline: 'danger',
};

/** `aria-current` for the header's Projects link: the list is the page itself, everything inside a project is within it. */
function projectsLinkState(url: string): 'page' | 'true' | null {
  const path = url.split(/[?#]/, 1)[0];
  if (path === '/app/projects') return 'page';
  return path.startsWith('/app/') && path !== '/app/account' ? 'true' : null;
}

@Component({
  selector: 'sc-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, Button, StatusBadge, PrivacyUpdate, IdleWarning],
  templateUrl: './app.html',
  styleUrl: './app.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class App implements OnInit {
  protected readonly health = inject(HealthService);
  protected readonly auth = inject(AuthService);
  private readonly idle = inject(IdleSession);
  private readonly outlet = viewChild(RouterOutlet);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly document = inject(DOCUMENT);
  /** Rooms, designs, wizards and comparisons all belong to Projects; only the list itself is the current page. */
  protected readonly projectsLink = toSignal(
    this.router.events.pipe(
      filter((event) => event instanceof NavigationEnd),
      map(({ urlAfterRedirects }) => projectsLinkState(urlAfterRedirects)),
    ),
    { initialValue: null },
  );
  protected readonly year = new Date().getFullYear();
  protected readonly healthLabel = HEALTH_LABEL;
  protected readonly healthTone = HEALTH_TONE;

  ngOnInit(): void {
    this.health.start(60_000);
    void this.auth.restore();
    this.idle.start({
      save: () => savePage(this.activePage()),
      leave: (outcome, unsaved) => this.leaveSignedOut(outcome, unsaved),
    });

    // A session that ends while the user is inside the app (expiry, revocation, sign-out in another tab after a
    // failed refresh) sends them to sign-in with an explanation. Explicit sign-outs navigate themselves.
    this.auth.sessionEnded.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((reason) => {
      if (this.idle.phase() === 'ending') return; // It leaves by itself, past the leave guards.
      if (reason === 'expired' && /^\/(app|admin)(\/|$|\?)/.test(this.router.url)) {
        void this.router.navigate(['/auth/login'], {
          queryParams: { reason: 'expired', returnUrl: this.router.url },
        });
      }
    });
  }

  /**
   * With `<base href="/">` a plain `#main` link resolves to `/#main` and navigates to the landing page, so the skip
   * link moves focus itself and stays on the current page.
   */
  protected skipToContent(event: Event): void {
    event.preventDefault();
    this.document.getElementById('main')?.focus();
  }

  private activePage(): object | null {
    const outlet = this.outlet();
    return outlet?.isActivated ? outlet.component : null;
  }

  /** To sign-in after an idle sign-out. The leave guards stand aside, and `returnUrl` is this app's own current URL. */
  private async leaveSignedOut(outcome: IdleOutcome, unsaved: boolean): Promise<void> {
    const url = this.router.url;
    const reason = outcome === 'idle' && unsaved ? 'idle-unsaved' : outcome;
    try {
      const left = await this.router.navigate(['/auth/login'], {
        queryParams: { reason, returnUrl: url.startsWith('/auth') ? null : url },
        info: SIGNED_OUT,
      });
      if (left === false) throw new Error('Navigation cancelled'); // The browser's Back button, for one.
    } catch {
      // Offline, the sign-in page may not load. The landing page is part of the app shell, and shows nothing private.
      await this.router.navigateByUrl('/', { info: SIGNED_OUT });
    }
  }

  protected async signOut(): Promise<void> {
    await this.auth.logout();
    await this.router.navigate(['/auth/login'], { queryParams: { reason: 'signed-out' } });
  }
}
