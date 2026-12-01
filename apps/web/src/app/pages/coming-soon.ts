import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Button } from '@spacecraft/shared/ui';

/** Temporary target for sign-in / sign-up links until Phase 2 delivers authentication. */
@Component({
  selector: 'sc-coming-soon',
  imports: [RouterLink, Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './page.scss',
  template: `
    <div class="sc-container page">
      <p class="sc-eyebrow">{{ heading() }}</p>
      <h1>Accounts are on their way.</h1>
      <p>Sign-up and sign-in are being built now. Check back soon.</p>
      <div><a scButton="secondary" routerLink="/">Back to home</a></div>
    </div>
  `,
})
export class ComingSoon {
  /** Bound from the `:mode` route parameter. */
  readonly mode = input<string>('');
  protected readonly heading = computed(() => (this.mode() === 'register' ? 'Create an account' : 'Sign in'));
}
