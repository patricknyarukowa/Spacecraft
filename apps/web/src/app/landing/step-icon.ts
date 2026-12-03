import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/**
 * The three "how it works" icons, inlined from Lucide (ISC, see ASSETS.md) so the eagerly loaded landing page does
 * not import `@lucide/angular`. That package is one module: any eager import of it makes esbuild put every icon used
 * anywhere in the app into the initial bundle (ADR-085).
 */
@Component({
  selector: 'sc-step-icon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: ':host { display: contents; }',
  template: `
    <svg
      class="lucide"
      xmlns="http://www.w3.org/2000/svg"
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      @switch (icon()) {
        @case ('camera') {
          <path
            d="M13.997 4a2 2 0 0 1 1.76 1.05l.486.9A2 2 0 0 0 18.003 7H20a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h1.997a2 2 0 0 0 1.759-1.048l.489-.904A2 2 0 0 1 10.004 4z"
          />
          <circle cx="12" cy="13" r="3" />
        }
        @case ('ruler') {
          <path
            d="M21.3 15.3a2.4 2.4 0 0 1 0 3.4l-2.6 2.6a2.4 2.4 0 0 1-3.4 0L2.7 8.7a2.41 2.41 0 0 1 0-3.4l2.6-2.6a2.41 2.41 0 0 1 3.4 0Z"
          />
          <path d="m14.5 12.5 2-2" />
          <path d="m11.5 9.5 2-2" />
          <path d="m8.5 6.5 2-2" />
          <path d="m17.5 15.5 2-2" />
        }
        @case ('roller') {
          <rect width="16" height="6" x="2" y="2" rx="2" />
          <path d="M10 16v-2a2 2 0 0 1 2-2h8a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2" />
          <rect width="4" height="6" x="8" y="16" rx="1" />
        }
      }
    </svg>
  `,
})
export class StepIcon {
  readonly icon = input.required<'camera' | 'ruler' | 'roller'>();
}
