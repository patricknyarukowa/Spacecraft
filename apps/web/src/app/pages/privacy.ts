import { ChangeDetectionStrategy, Component } from '@angular/core';

/**
 * Privacy notice (POPIA). Describes what the service does today (accounts); the sections on room photos,
 * processing and consent are added in Phase 4, before photo uploads are enabled.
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
        Spacecraft collects only what it needs to run the service, in line with the Protection of Personal
        Information Act (POPIA).
      </p>

      <h2>What we keep about your account</h2>
      <ul>
        <li>Your email address and the name you give us.</li>
        <li>
          Your password, stored only as a salted one-way hash. We never see it, and nobody at Spacecraft can
          read it.
        </li>
        <li>When your account was created and when you last signed in.</li>
        <li>
          A security log of sensitive actions (such as password changes and account deletion) with the time
          and IP address, used to protect your account.
        </li>
      </ul>
      <p>
        When you choose a password, we check it against known data breaches. Only the first five characters of
        a one-way hash of it are sent to the Have I Been Pwned service, so the password itself never leaves
        our server.
      </p>

      <h2>Cookies and browser storage</h2>
      <p>
        We use only cookies that are strictly necessary for signing in. There are no analytics, advertising or
        tracking cookies, and nothing is stored in your browser's local storage.
      </p>
      <dl class="cookies">
        <dt><code>__Secure-sc_rt</code></dt>
        <dd>
          Keeps you signed in. It can't be read by scripts and is sent only to the sign-in service. It expires
          after 14 days without use, or 30 days at most.
        </dd>
        <dt><code>__Secure-sc_session</code></dt>
        <dd>Tells the app that a sign-in cookie exists. It contains no personal data and expires with it.</dd>
        <dt><code>__Host-sc_af</code> and <code>XSRF-TOKEN</code></dt>
        <dd>
          Protect sign-in requests from cross-site forgery. They are removed when you close your browser.
        </dd>
      </dl>
      <p>In the Android app, the sign-in token is kept in the device's secure keystore instead of cookies.</p>

      <h2>Deleting your account</h2>
      <p>
        You can delete your account at any time from your account page. This permanently removes your account,
        signs you out on every device and queues everything stored under your account for deletion.
      </p>

      <p>
        Before photo uploads are switched on, this page will also explain how room photos are processed and
        stored, how long we keep them, and how you consent to their use.
      </p>
    </article>
  `,
})
export class Privacy {}
