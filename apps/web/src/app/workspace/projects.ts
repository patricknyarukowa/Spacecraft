import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { Router } from '@angular/router';
import { AuthService } from '@spacecraft/shared/data-access';
import { Alert } from '@spacecraft/shared/ui';

/** Dashboard placeholder until Phase 4 delivers projects. */
@Component({
  selector: 'sc-projects',
  imports: [Alert],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './workspace-page.scss',
  template: `
    <div class="sc-container workspace">
      @if (notice) {
        <sc-alert tone="success">{{ notice }}</sc-alert>
      }
      <header class="workspace__header">
        <p class="sc-eyebrow">Dashboard</p>
        <h1>Hello, {{ firstName() }}</h1>
      </header>
      <section class="workspace__empty" aria-labelledby="empty-title">
        <h2 id="empty-title">Your projects will live here</h2>
        <p class="sc-muted">Creating projects, rooms and photos arrives in the next update.</p>
      </section>
    </div>
  `,
})
export class Projects {
  private readonly auth = inject(AuthService);
  protected readonly notice = readNotice(inject(Router));
  protected readonly firstName = computed(() => this.auth.user()?.displayName.split(' ')[0] ?? 'there');
}

export function readNotice(router: Router): string | null {
  const state = router.currentNavigation()?.extras.state ?? history.state;
  const notice = (state as { notice?: unknown } | null)?.notice;
  return typeof notice === 'string' ? notice : null;
}
