import { ChangeDetectionStrategy, Component } from '@angular/core';

/**
 * Privacy notice (POPIA). Photo notice version 1 (UserRules.CurrentPhotoNoticeVersion): changing what the
 * "Room photos" section promises means bumping that version, so everyone is asked to consent again.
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

      <h2 id="photos">Room photos</h2>
      <p>
        Photos of your rooms show the inside of your home, so we treat them as personal information. We ask
        for your consent before your first upload, and record which version of this notice you agreed to.
      </p>
      <ul>
        <li>
          <strong>Why we keep them:</strong> only so you can see them and use them as a reference while you
          model and redesign your rooms.
        </li>
        <li>
          <strong>How they are processed:</strong> every photo is decoded and saved again on our server. This
          removes location (GPS), camera details and other hidden metadata. We also make a small preview copy.
        </li>
        <li>
          <strong>Who can see them:</strong> only you. They are stored privately, never in a public folder,
          and shown through links that expire after five minutes. We don't share them, sell them, or use them
          for advertising or to train AI.
        </li>
        <li>
          <strong>Where they are stored:</strong> with our hosting provider (Microsoft Azure), encrypted at
          rest.
        </li>
        <li>
          <strong>How long we keep them:</strong> until you delete the photo, its room or project, or your
          account. A deleted project can be restored for 30 days, then it and its photos are erased. A deleted
          room or photo is erased straight away.
        </li>
      </ul>
      <p>
        The name of each photo's original file is kept so you can recognise it. Rename files before uploading
        if they contain anything you would rather we didn't store.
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
        your projects, rooms and photos, and signs you out on every device. Stored files are erased within a
        few minutes, and a daily check removes anything left behind.
      </p>

      <h2>How long we keep records</h2>
      <ul>
        <li>Expired sign-in sessions are removed 30 days after they end.</li>
        <li>IP addresses in the security log are erased after 12 months.</li>
      </ul>
    </article>
  `,
})
export class Privacy {}
