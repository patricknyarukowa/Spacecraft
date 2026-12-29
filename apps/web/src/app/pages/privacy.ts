import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { LegalService } from '@spacecraft/shared/data-access';
import type { PrivacyContactsResponse } from '@spacecraft/shared/models';

/**
 * Privacy notice (POPIA section 18), notice version 5 (PrivacyNotice.CurrentNoticeVersion, PRIVACY_NOTICE_VERSION):
 * changing it means bumping that version, so signed-in users are asked to read it again (ADR-104).
 * The "Room photos and floor plans" section is photo notice version 4 (CurrentPhotoNoticeVersion): changing what it promises also
 * means bumping that version, so everyone is asked to consent to photos again.
 * The responsible party and Information Officer come from the API's Legal configuration;
 * an address or email that isn't set there is left out.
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
        Information Act (POPIA). Version 5.
      </p>

      <h2 id="who">Who is responsible for your information</h2>
      @if (contacts(); as c) {
        <dl class="cookies" data-testid="privacy-contacts">
          <dt>Responsible party</dt>
          <dd>
            {{ c.responsibleParty.name }}
            @if (c.responsibleParty.address) {
              <br />{{ c.responsibleParty.address }}
            }
            @if (c.responsibleParty.email) {
              <br /><a [href]="'mailto:' + c.responsibleParty.email">{{ c.responsibleParty.email }}</a>
            }
          </dd>
          <dt>Information Officer</dt>
          <dd>
            {{ c.informationOfficer.name }}
            @if (c.informationOfficer.address) {
              <br />{{ c.informationOfficer.address }}
            }
            @if (c.informationOfficer.email) {
              <br /><a [href]="'mailto:' + c.informationOfficer.email">{{ c.informationOfficer.email }}</a>
            }
          </dd>
        </dl>
      } @else if (contactsFailed()) {
        <p role="status">
          We couldn't load our contact details just now. Please reload the page, or try again later.
        </p>
      } @else {
        <p role="status">Loading contact details…</p>
      }
      @if (contacts()?.informationOfficer?.email) {
        <p>
          Write to the Information Officer about anything in this notice, or to use any of your rights below.
        </p>
      }

      <h2>Why we process it, and on what basis</h2>
      <ul>
        <li>
          <strong>To run your account and the planner</strong>, which you ask us to do when you sign up. Your
          email address and a password are needed for an account; without them we can't provide the service.
        </li>
        <li>
          <strong>Room photos and floor plans</strong>, only with your consent. They are optional: you can
          model and redesign rooms without them.
        </li>
        <li>
          <strong>To keep accounts secure</strong> (the security log and sign-in records), which is in your
          interest and ours.
        </li>
      </ul>
      <p>We don't use your information for marketing, profiling or automated decisions about you.</p>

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

      <h2 id="photos">Room photos and floor plans</h2>
      <p>
        Photos of your rooms show the inside of your home, so we treat them as personal information. We ask
        for your consent before your first upload, and record which version of this notice you agreed to.
      </p>
      <ul>
        <li>
          <strong>Why we keep them:</strong> only so you can see them and use them as a reference while you
          model and redesign your rooms, and, when you ask, to build a 3D room from them.
        </li>
        <li>
          <strong>Building a room from photos:</strong> only when you start it, our own server looks at the
          photos you choose to check their quality and find furniture, doors and windows. This uses
          open-licence software that runs on our servers in our hosting region. Your photos and the results
          are never sent to an outside AI service and never used to train AI. You review everything before it
          is saved. The results belong to the room: they are deleted with it, and expire after 7 days if you
          don't save them.
        </li>
        <li>
          <strong>Floor plans:</strong> a plan image you upload to trace your rooms from can show your address
          or names, so it is treated like a photo: everything in this section applies to it too. We show it
          back only to you, to trace on. Only when you press <em>Find rooms</em>, our own server reads the
          plan to suggest rooms, doors and windows, with the same open-licence software on our servers; the
          plan is never sent to an outside AI service or used to train AI, and nothing is saved until you keep
          the suggestions. We accept images only, not PDFs.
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
          account. A deleted project, room, photo or floor plan is erased straight away and can't be restored;
          rooms you traced from a plan stay until you delete them.
        </li>
        <li>
          <strong>Changing your mind:</strong> you can withdraw your consent at any time on your account page.
          We then stop accepting new photos from you; the photos you already uploaded stay until you delete
          them, so you can remove them yourself.
        </li>
      </ul>
      <p>
        The name of each photo's or plan's original file is kept so you can recognise it. Rename files before
        uploading if they contain anything you would rather we didn't store.
      </p>

      <h2>Who else handles it</h2>
      <p>
        We don't sell or share your information. These service providers process it for us, only on our
        instructions:
      </p>
      <ul>
        <li>
          <strong>Microsoft Azure</strong> hosts the service and stores your account, designs and photos, in
          its South Africa North region (Johannesburg), encrypted at rest.
        </li>
        <li>
          <strong>Our email provider</strong> delivers account emails (confirmation, password reset), so it
          receives your email address and name.
        </li>
        <li>
          <strong>Have I Been Pwned</strong> receives only the first five characters of a one-way hash of a
          new password. It can't identify you or the password.
        </li>
      </ul>

      <h2>Information sent outside South Africa</h2>
      <p>
        Your account, designs and photos are stored in South Africa. If a provider above handles information
        outside South Africa, we only use one that is bound by law or by agreement to protect it to a standard
        at least as high as POPIA's.
      </p>

      <h2 id="rights">Your rights</h2>
      <ul>
        <li>
          <strong>See it:</strong> ask what information we hold about you. Your profile and your projects are
          always visible in the app.
        </li>
        <li>
          <strong>Correct or delete it:</strong> change your name on your account page, delete any photo, room
          or project, or delete your whole account.
        </li>
        <li><strong>Withdraw consent</strong> to room photos, on your account page.</li>
        <li><strong>Object</strong> to how we process your information.</li>
        <li>
          <strong>Complain to the Information Regulator</strong> if you're unhappy with how we handle your
          information: see
          <a href="https://inforegulator.org.za/complaints/" rel="noopener" target="_blank"
            >how to lodge a complaint</a
          >
          on inforegulator.org.za, or email enquiries&#64;inforegulator.org.za.
        </li>
      </ul>

      <h2>How we protect it</h2>
      <p>
        All traffic is encrypted. Passwords are stored only as salted one-way hashes, photos are re-processed
        and stored privately, and every request is checked so that only you can reach your projects. Our admin
        tools never show your password or your photos.
      </p>

      <h2>Cookies and browser storage</h2>
      <p>
        We use only cookies that are strictly necessary for signing in. There are no analytics, advertising or
        tracking cookies. Your browser's local storage holds one setting and nothing personal.
      </p>
      <dl class="cookies">
        <dt><code>__Secure-sc_rt</code></dt>
        <dd>
          Keeps you signed in. It can't be read by scripts and is sent only to the sign-in service. You are
          signed out after 10 minutes without activity, and the cookie expires 15 minutes after its last use,
          or after 30 days at most.
        </dd>
        <dt><code>__Secure-sc_session</code></dt>
        <dd>Tells the app that a sign-in cookie exists. It contains no personal data and expires with it.</dd>
        <dt><code>__Host-sc_af</code> and <code>XSRF-TOKEN</code></dt>
        <dd>
          Protect sign-in requests from cross-site forgery. They are removed when you close your browser.
        </dd>
        <dt><code>spacecraft.photoTutorialSeen</code> (local storage)</dt>
        <dd>
          Remembers that you have seen the "How to take photos" tutorial, so it doesn't open by itself again.
          It is set when you build a room from photos or tick "Don't show this again", and stays until you
          clear your browser's site data.
        </dd>
      </dl>
      <p>
        In the Android app, the sign-in token is kept in the device's secure keystore instead of cookies, and
        the tutorial setting is kept in the app's own storage.
      </p>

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

      <h2>Changes to this notice</h2>
      <p>
        If we change this notice, we'll ask you to read it the next time you sign in. If we change what we do
        with room photos or floor plans, we'll ask for your consent again before your next upload.
      </p>
    </article>
  `,
})
export class Privacy {
  private readonly legal = inject(LegalService);
  protected readonly contacts = signal<PrivacyContactsResponse | null>(null);
  protected readonly contactsFailed = signal(false);

  constructor() {
    this.legal.privacyContacts().then(
      (c) => this.contacts.set(c),
      () => this.contactsFailed.set(true),
    );
  }
}
