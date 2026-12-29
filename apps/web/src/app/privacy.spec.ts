import { signal, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import {
  AccountService,
  AuthService,
  LegalService,
  PRIVACY_NOTICE_VERSION,
} from '@spacecraft/shared/data-access';
import { PHOTO_NOTICE_VERSION } from '@spacecraft/projects/state';
import type { AccountResponse, PrivacyContactsResponse } from '@spacecraft/shared/models';
import { Privacy } from './pages/privacy';
import { PrivacyUpdate } from './shared/privacy-update';
import { Account } from './workspace/account';

const user = (overrides: Partial<AccountResponse> = {}): AccountResponse => ({
  id: 'u1',
  email: 'ada@example.com',
  displayName: 'Ada',
  roles: ['User'],
  photoConsentVersion: PHOTO_NOTICE_VERSION,
  privacyNoticeVersion: PRIVACY_NOTICE_VERSION,
  twoFactorEnabled: false,
  ...overrides,
});

const contacts: PrivacyContactsResponse = {
  responsibleParty: { name: 'Example (Pty) Ltd', address: '1 Example Street', email: 'privacy@example.com' },
  informationOfficer: { name: 'A. N. Officer', address: null, email: 'io@example.com' },
  configured: true,
};

function setup(current: AccountResponse, legal?: Partial<LegalService>) {
  const account = signal<AccountResponse>(current);
  const change = (patch: Partial<AccountResponse>) => {
    account.set({ ...account(), ...patch });
    return Promise.resolve(account());
  };
  const accounts = {
    get: vi.fn(() => Promise.resolve(account())),
    acceptPrivacyNotice: vi.fn(() => change({ privacyNoticeVersion: PRIVACY_NOTICE_VERSION })),
    withdrawPhotoConsent: vi.fn(() => change({ photoConsentVersion: null })),
  };
  TestBed.configureTestingModule({
    providers: [
      provideRouter([{ path: '**', children: [] }]),
      {
        provide: AuthService,
        useValue: { user: account, status: signal('authenticated'), isAdmin: () => false },
      },
      { provide: AccountService, useValue: accounts },
      { provide: LegalService, useValue: legal ?? { privacyContacts: () => Promise.resolve(contacts) } },
    ],
  });
  return { accounts };
}

async function render<T>(component: Type<T>) {
  const fixture = TestBed.createComponent(component);
  fixture.detectChanges();
  await fixture.whenStable();
  return { fixture, el: fixture.nativeElement as HTMLElement };
}

const button = (el: HTMLElement, text: string) =>
  [...el.querySelectorAll('button')].find((b) => b.textContent?.includes(text)) as HTMLButtonElement;

describe('PrivacyUpdate', () => {
  it('asks once, after the notice changed, and records the acknowledgement', async () => {
    const { accounts } = setup(user({ privacyNoticeVersion: 1 }));
    const { fixture, el } = await render(PrivacyUpdate);
    expect(el.querySelector('h2')?.textContent).toContain('updated our privacy notice');
    expect(el.querySelector('a')?.getAttribute('href')).toBe('/privacy');

    button(el, "I've read it").click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(accounts.acceptPrivacyNotice).toHaveBeenCalledOnce();
    expect(el.querySelector('section')).toBeNull();
  });

  it('stays hidden for people who accepted the current notice', async () => {
    setup(user());
    const { el } = await render(PrivacyUpdate);
    expect(el.querySelector('section')).toBeNull();
  });
});

describe('Privacy notice', () => {
  it('names the responsible party and Information Officer from the API', async () => {
    setup(user());
    const { fixture, el } = await render(Privacy);
    await fixture.whenStable();
    fixture.detectChanges();

    const who = el.querySelector('[data-testid="privacy-contacts"]')?.textContent ?? '';
    expect(who).toContain('Example (Pty) Ltd');
    expect(who).toContain('io@example.com');
    expect(el.querySelector('a[href="https://inforegulator.org.za/complaints/"]')).not.toBeNull();
  });

  it('shows only the names while no address or email is configured', async () => {
    const party = { name: 'Ada Owner', address: '', email: '' };
    setup(user(), {
      privacyContacts: () =>
        Promise.resolve({ responsibleParty: party, informationOfficer: party, configured: false }),
    });
    const { fixture, el } = await render(Privacy);
    await fixture.whenStable();
    fixture.detectChanges();

    const who = el.querySelector('[data-testid="privacy-contacts"]');
    expect(who?.textContent?.match(/Ada Owner/g)).toHaveLength(2);
    expect(who?.querySelector('a, br')).toBeNull();
    expect(el.textContent).not.toContain('Write to the Information Officer');
    expect(el.textContent).toContain(`Version ${PRIVACY_NOTICE_VERSION}.`);
  });

  it('says so when the contact details cannot be loaded', async () => {
    setup(user(), { privacyContacts: () => Promise.reject(new Error('offline')) });
    const { fixture, el } = await render(Privacy);
    await fixture.whenStable();
    fixture.detectChanges();

    expect(el.textContent).toContain("We couldn't load our contact details");
  });
});

describe('Account photo consent', () => {
  it('withdraws consent after confirmation and keeps the photos', async () => {
    const { accounts } = setup(user());
    const { fixture, el } = await render(Account);
    const dialog = el.querySelector('dialog[aria-labelledby="withdraw-dialog-title"]') as HTMLDialogElement;
    dialog.showModal = vi.fn(() => dialog.setAttribute('open', ''));
    dialog.close = vi.fn(() => dialog.removeAttribute('open'));

    button(el, 'Withdraw photo consent').click();
    expect(dialog.showModal).toHaveBeenCalled();
    button(el, 'Withdraw consent').click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(accounts.withdrawPhotoConsent).toHaveBeenCalledOnce();
    expect(el.textContent).toContain('Your photos are kept until you delete them.');
    expect(el.textContent).toContain("You haven't agreed to the photo privacy notice.");
  });
});
