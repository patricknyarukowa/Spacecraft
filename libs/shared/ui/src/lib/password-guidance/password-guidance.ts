import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  input,
  signal,
  untracked,
} from '@angular/core';
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  PASSWORD_TIPS,
  passwordChecks,
} from '@spacecraft/shared/util';

let nextId = 0;

type RuleState = 'met' | 'unmet' | 'pending';

interface Rule {
  readonly text: string;
  readonly detail: string | null;
  readonly state: RuleState;
}

/**
 * What makes a good password, under every new-password field (ADR-117): the rules the server applies, checked as
 * you type, and tips that are advice only. Capitals, numbers and symbols are suggested, never required.
 *
 * Each rule's state is written out in words and shown with an icon, so colour never carries it alone (WCAG 1.4.1).
 * A polite live region speaks only when the password starts or stops meeting the rules, not on every keystroke.
 * Point the field's `aria-describedby` at {@link rulesId} (web: `sc-form-field [describedBy]`).
 */
@Component({
  selector: 'sc-password-guidance',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'sc-password-guidance' },
  template: `
    <ul class="rules" [id]="rulesId" aria-label="Password rules">
      @for (rule of rules(); track rule.text) {
        <li [attr.data-state]="rule.state">
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            @switch (rule.state) {
              @case ('met') {
                <circle cx="12" cy="12" r="9" fill="currentColor" />
                <path
                  d="M7.5 12.5l3 3 6-6.5"
                  fill="none"
                  stroke="var(--sc-color-surface)"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                />
              }
              @case ('unmet') {
                <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.5" />
                <path
                  d="M12 7.5v5.5M12 16.2v.3"
                  stroke="currentColor"
                  stroke-width="1.75"
                  stroke-linecap="round"
                />
              }
              @default {
                <circle cx="12" cy="12" r="8.25" fill="none" stroke="currentColor" stroke-width="1.5" />
              }
            }
          </svg>
          <span>{{ rule.detail ? rule.text + ': ' + rule.detail : rule.text }}</span>
        </li>
      }
      <li data-state="info">
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path
            d="M12 3.5l7 3v5.2c0 4.2-2.9 7.6-7 8.8-4.1-1.2-7-4.6-7-8.8V6.5z"
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
            stroke-linejoin="round"
          />
        </svg>
        <span>Not found in known data breaches. We check this when you continue.</span>
      </li>
    </ul>
    <p class="tips-title">Tips</p>
    <ul class="tips">
      @for (tip of tips; track tip) {
        <li>{{ tip }}</li>
      }
    </ul>
    <p class="sc-visually-hidden" aria-live="polite">{{ announcement() }}</p>
  `,
  styles: `
    :host {
      display: block;
      margin-top: var(--sc-space-2);
      font-size: var(--sc-text-sm);
      color: var(--sc-color-text-muted);
    }
    ul {
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .rules {
      display: grid;
      gap: var(--sc-space-1);
    }
    .rules li {
      display: flex;
      align-items: flex-start;
      gap: var(--sc-space-2);
    }
    .rules svg {
      flex: none;
      width: 1.125rem;
      height: 1.125rem;
      margin-top: 0.1rem;
    }
    li[data-state='met'] {
      color: var(--sc-color-success);
    }
    li[data-state='unmet'] {
      color: var(--sc-color-danger);
    }
    li[data-state='met'] > span,
    li[data-state='unmet'] > span {
      color: var(--sc-color-text);
    }
    .tips-title {
      margin: var(--sc-space-3) 0 var(--sc-space-1);
      font-weight: var(--sc-weight-medium);
      color: var(--sc-color-text);
    }
    .tips {
      display: grid;
      gap: var(--sc-space-1);
      padding-left: var(--sc-space-5);
      list-style: disc;
    }
  `,
})
export class PasswordGuidance {
  /** The password as typed. */
  readonly password = input('');
  /** The user's email address and name, when known, so the guidance can say not to use them. */
  readonly email = input<string | null>(null);
  readonly displayName = input<string | null>(null);

  readonly rulesId = `sc-password-rules-${nextId++}`;
  protected readonly tips = PASSWORD_TIPS;

  readonly checks = computed(() =>
    passwordChecks(this.password(), { email: this.email(), displayName: this.displayName() }),
  );

  protected readonly rules = computed<Rule[]>(() => {
    const c = this.checks();
    const started = c.length > 0;
    let lengthRule: Rule;
    if (c.tooLong) {
      lengthRule = {
        text: `At most ${PASSWORD_MAX_LENGTH} characters`,
        detail: `${c.length - PASSWORD_MAX_LENGTH} too many`,
        state: 'unmet',
      };
    } else {
      lengthRule = {
        text: `At least ${PASSWORD_MIN_LENGTH} characters`,
        detail: !started ? null : c.longEnough ? 'done' : `${c.more} more needed`,
        // Still typing is not an error: only a finished, valid length turns green.
        state: c.longEnough ? 'met' : 'pending',
      };
    }
    const personalRule: Rule = {
      text: 'Not your email address or name',
      detail: c.personal ? 'it matches, so choose something else' : started ? 'done' : null,
      state: !started ? 'pending' : c.personal ? 'unmet' : 'met',
    };
    return [lengthRule, personalRule];
  });

  protected readonly announcement = signal('');

  constructor() {
    let wasOk: boolean | null = null;
    effect(() => {
      const ok = this.checks().ok;
      const started = this.checks().length > 0;
      untracked(() => {
        if (wasOk !== null && ok !== wasOk && started) {
          this.announcement.set(
            ok ? 'Your password meets the rules.' : 'Your password no longer meets the rules.',
          );
        }
        wasOk = ok;
      });
    });
  }
}
