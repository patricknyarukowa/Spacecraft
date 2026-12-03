import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { LucideLayoutTemplate, LucideScrollText, LucideSofa, LucideUsers } from '@lucide/angular';
import { TwoFactorService } from '@spacecraft/shared/data-access';
import { Alert, Button } from '@spacecraft/shared/ui';

/**
 * Admin console frame: section navigation beside (desktop) or above (mobile) the current page. When the server
 * requires two-step verification and this session hasn't passed it, it points to the setup instead (the API
 * refuses the admin endpoints either way; this only explains why).
 */
@Component({
  selector: 'sc-admin-shell',
  imports: [
    RouterOutlet,
    RouterLink,
    RouterLinkActive,
    Alert,
    Button,
    LucideUsers,
    LucideScrollText,
    LucideSofa,
    LucideLayoutTemplate,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="sc-container admin">
      <nav class="admin__nav" aria-label="Admin console">
        <p class="sc-eyebrow admin__nav-title">Admin console</p>
        <a routerLink="users" routerLinkActive="is-active" ariaCurrentWhenActive="page">
          <svg lucideUsers aria-hidden="true"></svg><span>Users</span>
        </a>
        <a routerLink="audit-log" routerLinkActive="is-active" ariaCurrentWhenActive="page">
          <svg lucideScrollText aria-hidden="true"></svg><span>Audit log</span>
        </a>
        <a routerLink="catalogue" routerLinkActive="is-active" ariaCurrentWhenActive="page">
          <svg lucideSofa aria-hidden="true"></svg><span>Catalogue</span>
        </a>
        <a routerLink="templates" routerLinkActive="is-active" ariaCurrentWhenActive="page">
          <svg lucideLayoutTemplate aria-hidden="true"></svg><span>Room templates</span>
        </a>
      </nav>
      <div class="admin__content">
        @if (needsTwoFactor()) {
          <section class="admin__gate" aria-labelledby="gate-title">
            <h1 id="gate-title">Two-step verification needed</h1>
            <sc-alert tone="info">
              The admin console needs two-step verification. Set it up in your account, using an authenticator
              app on your phone.
            </sc-alert>
            <div>
              <a scButton routerLink="/app/account" fragment="two-factor">Set up two-step verification</a>
            </div>
          </section>
        } @else {
          <router-outlet />
        }
      </div>
    </div>
  `,
  styles: `
    @use 'breakpoints' as bp;

    :host {
      display: block;
      padding-block: var(--sc-space-8) var(--sc-space-20);
    }
    .admin {
      display: grid;
      /* An explicit shrinkable track: the implicit 'auto' one grows to a wide table's min-content width,
         so the page scrolled sideways instead of the table inside its own box. */
      grid-template-columns: minmax(0, 1fr);
      gap: var(--sc-space-8);
      max-width: var(--sc-container-wide);

      @include bp.up('lg') {
        grid-template-columns: 13rem minmax(0, 1fr);
        align-items: start;
      }
    }
    .admin__nav {
      display: flex;
      gap: var(--sc-space-1);
      overflow-x: auto;
      padding-bottom: var(--sc-space-1);

      @include bp.up('lg') {
        position: sticky;
        top: calc(var(--sc-header-height) + var(--sc-space-6));
        flex-direction: column;
        overflow: visible;
      }

      a {
        display: inline-flex;
        align-items: center;
        gap: var(--sc-space-3);
        padding: var(--sc-space-2) var(--sc-space-3);
        border-radius: var(--sc-radius-sm);
        color: var(--sc-color-text-muted);
        font-size: var(--sc-text-sm);
        text-decoration: none;
        white-space: nowrap;
        transition: background-color var(--sc-duration-fast) var(--sc-ease-out);

        &:hover {
          background: var(--sc-color-surface-sunken);
          color: var(--sc-color-text);
        }
        &:focus-visible {
          outline: none;
          box-shadow: var(--sc-focus-ring);
        }
        &.is-active {
          background: var(--sc-color-accent-soft);
          color: var(--sc-color-text);
          font-weight: var(--sc-weight-medium);
        }
        svg {
          width: 1.125rem;
          height: 1.125rem;
          flex: none;
        }
      }
    }
    .admin__gate {
      display: grid;
      gap: var(--sc-space-5);
      max-width: 40rem;

      h1 {
        margin: 0;
      }
    }
    .admin__nav-title {
      display: none;

      @include bp.up('lg') {
        display: block;
        margin: 0 0 var(--sc-space-3);
        padding-inline: var(--sc-space-3);
      }
    }
  `,
})
export class AdminShell implements OnInit {
  private readonly twoFactor = inject(TwoFactorService);

  protected readonly needsTwoFactor = signal(false);

  async ngOnInit(): Promise<void> {
    try {
      const status = await this.twoFactor.status();
      this.needsTwoFactor.set(status.required && !status.sessionVerified);
    } catch {
      // The pages report their own errors; the server enforces the requirement regardless.
    }
  }
}
