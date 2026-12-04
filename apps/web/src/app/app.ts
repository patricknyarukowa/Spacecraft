import { DOCUMENT } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { AuthService, HealthService, type ApiHealth } from '@spacecraft/shared/data-access';
import { Button, StatusBadge, type StatusTone } from '@spacecraft/shared/ui';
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

@Component({
  selector: 'sc-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, Button, StatusBadge, PrivacyUpdate],
  templateUrl: './app.html',
  styleUrl: './app.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class App implements OnInit {
  protected readonly health = inject(HealthService);
  protected readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly document = inject(DOCUMENT);
  protected readonly year = new Date().getFullYear();
  protected readonly healthLabel = HEALTH_LABEL;
  protected readonly healthTone = HEALTH_TONE;

  ngOnInit(): void {
    this.health.start(60_000);
    void this.auth.restore();

    // A session that ends while the user is inside the app (expiry, revocation, sign-out in another tab after a
    // failed refresh) sends them to sign-in with an explanation. Explicit sign-outs navigate themselves.
    this.auth.sessionEnded.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((reason) => {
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

  protected async signOut(): Promise<void> {
    await this.auth.logout();
    await this.router.navigate(['/auth/login'], { queryParams: { reason: 'signed-out' } });
  }
}
