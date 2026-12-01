import { ChangeDetectionStrategy, Component } from '@angular/core';

/**
 * Privacy notice (POPIA). Phase 1 placeholder describing current behaviour; the full notice, including photo
 * processing and consent, is published in Phase 4 before photo uploads are enabled.
 */
@Component({
  selector: 'sc-privacy',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './page.scss',
  template: `
    <article class="sc-container page">
      <p class="sc-eyebrow">Privacy</p>
      <h1>Privacy notice</h1>
      <p>
        Spacecraft collects only what it needs to run the service. Right now this site sets no cookies and
        stores nothing in your browser.
      </p>
      <p>
        Before accounts and photo uploads are switched on, this page will set out what we collect, why, where
        it is stored, how long we keep it, and how to delete your account and all of your data, as required by
        the Protection of Personal Information Act (POPIA).
      </p>
    </article>
  `,
})
export class Privacy {}
