import { expect } from '@playwright/test';

const MAILPIT = process.env['MAILPIT_URL'] ?? 'http://127.0.0.1:8025';

interface MailpitSearch {
  messages: { ID: string; Subject: string }[];
}

/**
 * Waits for the newest email to `to` whose subject contains `subject`, and returns the first link in its plain-text
 * body. Emails are sent by a background dispatcher, so this polls.
 */
export async function emailLink(to: string, subject: string): Promise<string> {
  let link: string | undefined;
  await expect
    .poll(
      async () => {
        const query = encodeURIComponent(`to:"${to}" subject:"${subject}"`);
        const search = (await (
          await fetch(`${MAILPIT}/api/v1/search?query=${query}`)
        ).json()) as MailpitSearch;
        const newest = search.messages[0];
        if (!newest) return false;
        const message = (await (await fetch(`${MAILPIT}/api/v1/message/${newest.ID}`)).json()) as {
          Text: string;
        };
        link = /https?:\/\/\S+/.exec(message.Text)?.[0];
        return !!link;
      },
      { message: `email "${subject}" to ${to}`, timeout: 20_000 },
    )
    .toBe(true);
  return link as string;
}

/** Turns an absolute link from an email into a path on the server under test. */
export function pathOf(link: string): string {
  const url = new URL(link);
  return url.pathname + url.search + url.hash;
}
