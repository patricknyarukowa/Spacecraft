import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PASSWORD_TIPS, passwordChecks } from './password';

interface Case {
  name: string;
  password: string;
  email: string | null;
  displayName: string | null;
  longEnough: boolean;
  tooLong: boolean;
  personal: boolean;
  more: number;
}

const cases = (
  JSON.parse(
    readFileSync(join(import.meta.dirname, '../../../../../fixtures/password-checks/cases.json'), 'utf8'),
  ) as { cases: Case[] }
).cases;

describe('passwordChecks (shared cases, ADR-117)', () => {
  it('has a meaningful set of cases', () => {
    expect(cases.length).toBeGreaterThanOrEqual(8);
  });

  it.each(cases.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    const result = passwordChecks(c.password, { email: c.email, displayName: c.displayName });
    expect(result).toMatchObject({
      longEnough: c.longEnough,
      tooLong: c.tooLong,
      personal: c.personal,
      more: c.more,
    });
    expect(result.ok).toBe(c.longEnough && !c.tooLong && !c.personal);
  });

  it('suggests capitals, numbers and symbols without requiring them', () => {
    expect(PASSWORD_TIPS.join(' ')).toMatch(/capital letter, a number or a symbol/);
    expect(passwordChecks('alllowercasewords').ok).toBe(true);
  });
});
