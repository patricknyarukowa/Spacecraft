import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { LucideMap, LucideSquareDashed, LucideWandSparkles } from '@lucide/angular';

/** The three ways to start a project or a house's room (PLAN 19.1, ADR-136). */
export type StartChoice = 'scratch' | 'wizard' | 'trace';

/**
 * A choice of three, each a button with what it does: start from scratch, the room wizard, or tracing a floor plan.
 * Used by New project and by a house's Add room.
 */
@Component({
  selector: 'sc-start-choices',
  imports: [LucideMap, LucideSquareDashed, LucideWandSparkles],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    ul {
      display: grid;
      gap: var(--sc-space-2);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    button {
      display: grid;
      grid-template-columns: 2.5rem 1fr;
      gap: var(--sc-space-1) var(--sc-space-3);
      align-items: center;
      width: 100%;
      padding: var(--sc-space-3);
      border: 1px solid var(--sc-color-border);
      border-radius: var(--sc-radius-md);
      background: var(--sc-color-surface);
      color: var(--sc-color-text);
      font: inherit;
      text-align: start;
      cursor: pointer;
      transition: border-color 150ms ease-out;
    }
    button:hover {
      border-color: var(--sc-color-accent-strong);
    }
    button:focus-visible {
      outline: 2px solid var(--sc-color-accent-strong);
      outline-offset: 2px;
    }
    svg {
      grid-row: span 2;
      width: 2rem;
      height: 2rem;
      color: var(--sc-color-accent-strong);
    }
    strong {
      font-weight: 600;
    }
    small {
      color: var(--sc-color-text-muted);
    }
    @media (prefers-reduced-motion: reduce) {
      button {
        transition: none;
      }
    }
  `,
  template: `
    <ul [attr.aria-label]="label()">
      <li>
        <button type="button" data-choice="scratch" (click)="chosen.emit('scratch')">
          <svg lucideSquareDashed aria-hidden="true"></svg>
          <strong>Start from scratch</strong>
          <small>{{ scratchText() }}</small>
        </button>
      </li>
      <li>
        <button type="button" data-choice="wizard" (click)="chosen.emit('wizard')">
          <svg lucideWandSparkles aria-hidden="true"></svg>
          <strong>Room wizard</strong>
          <small>Choose the room type, size and look, and we furnish it for you.</small>
        </button>
      </li>
      <li>
        <button type="button" data-choice="trace" (click)="chosen.emit('trace')">
          <svg lucideMap aria-hidden="true"></svg>
          <strong>Trace a floor plan</strong>
          <small>Upload a picture of a plan and click round each room.</small>
        </button>
      </li>
    </ul>
  `,
})
export class StartChoices {
  readonly label = input('Ways to start');
  readonly scratchText = input('Name it, then draw or size each room yourself.');
  readonly chosen = output<StartChoice>();
}
