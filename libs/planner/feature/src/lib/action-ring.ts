import { ChangeDetectionStrategy, Component, ElementRef, inject, input, output } from '@angular/core';
import { LucideDynamicIcon } from '@lucide/angular';
import { RING_BUTTON, type RingAction, type RingActionId, type RingLayout } from './selection-ring';

/**
 * The action ring (ADR-133): round buttons that pop out around the selected item, wall, door or window, or the
 * floor, in the plan and in 3D, like Planner 5D's. It sits over the view and follows the selection as the camera
 * moves; the side bar keeps every setting. A toolbar for assistive technology: Tab reaches it straight after the
 * view, arrow keys move along it and Esc closes it.
 */
@Component({
  selector: 'sc-action-ring',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LucideDynamicIcon],
  host: {
    role: 'toolbar',
    '[attr.aria-label]': '"Actions for " + name()',
    '[style.transform]': '"translate(" + layout().centre.x + "px, " + layout().centre.y + "px)"',
    '[style.--sc-ring-size.px]': 'size',
    '(keydown)': 'onKey($event)',
  },
  styles: `
    :host {
      position: absolute;
      inset-block-start: 0;
      inset-inline-start: 0;
      z-index: 2;
      width: 0;
      height: 0;
      /* Only the buttons take pointer events, so the view behind stays usable between them. */
      pointer-events: none;
    }
    button {
      position: absolute;
      inset-block-start: calc(var(--sc-ring-size) / -2);
      inset-inline-start: calc(var(--sc-ring-size) / -2);
      display: grid;
      place-items: center;
      width: var(--sc-ring-size);
      height: var(--sc-ring-size);
      padding: 0;
      border: var(--sc-border-width) solid var(--sc-color-border);
      border-radius: 50%;
      background: var(--sc-color-surface);
      color: var(--sc-color-text);
      box-shadow: 0 2px 8px rgb(30 30 30 / 0.18);
      cursor: pointer;
      pointer-events: auto;
      transform: translate(var(--x), var(--y));
      /*
       * Pops out from the middle, one after another, when the ring appears (quick and springy: CLAUDE.md section 10).
       * Only on appearing: afterwards the buttons follow the selection without lag as the camera moves.
       */
      animation: pop 220ms cubic-bezier(0.2, 0.9, 0.3, 1.25) var(--delay) backwards;
      transition:
        background-color 150ms ease-out,
        border-color 150ms ease-out;
    }
    @keyframes pop {
      from {
        transform: translate(0, 0) scale(0.4);
        opacity: 0;
      }
    }
    @keyframes fade {
      from {
        opacity: 0;
      }
    }
    @media (hover: hover) {
      button:hover {
        border-color: var(--sc-color-text-muted);
      }
    }
    button:focus-visible {
      outline: none;
      box-shadow: var(--sc-focus-ring);
    }
    button[aria-pressed='true'] {
      background: var(--sc-color-accent-soft, var(--sc-color-surface-sunken));
      color: var(--sc-color-accent-strong);
    }
    button[aria-pressed='true'] svg[data-icon='favourite'] {
      fill: currentColor;
    }
    button.danger {
      color: var(--sc-color-danger, #a33a2a);
    }
    svg {
      width: 1.25rem;
      height: 1.25rem;
    }
    @media (prefers-reduced-motion: reduce) {
      button {
        animation: fade 120ms linear backwards;
      }
    }
  `,
  template: `
    <!-- Tracked by the selection too: a new selection gets new buttons, which pop out again. -->
    @for (a of actions(); track key() + ':' + a.id; let i = $index) {
      @if (layout().buttons[i]; as at) {
        <button
          type="button"
          [class.danger]="a.danger"
          [attr.aria-label]="a.label"
          [attr.aria-pressed]="a.pressed ?? null"
          [title]="a.label"
          [attr.data-action]="a.id"
          [attr.tabindex]="i === 0 ? 0 : -1"
          [style.--x.px]="at.x"
          [style.--y.px]="at.y"
          [style.--delay.ms]="i * 18"
          (click)="action.emit(a.id)"
        >
          <svg [lucideIcon]="a.icon" [attr.data-icon]="a.id" aria-hidden="true"></svg>
        </button>
      }
    }
  `,
})
export class ActionRing {
  readonly actions = input.required<readonly RingAction[]>();
  readonly layout = input.required<RingLayout>();
  /** What the ring is for, as in "Actions for Sofa". */
  readonly name = input.required<string>();
  /** The selection ("item:<id>", "wall:<id>", "room"): when it changes, the buttons pop out again. */
  readonly key = input('');

  readonly action = output<RingActionId>();
  /** Esc: deselect. */
  readonly dismissed = output<void>();

  protected readonly size = RING_BUTTON;
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** Moves focus into the ring, to its first button. */
  focus(): void {
    this.host.nativeElement.querySelector<HTMLButtonElement>('button')?.focus();
  }

  /** A toolbar: arrow keys and Home/End move between the buttons, Esc closes the ring. */
  protected onKey(event: KeyboardEvent): void {
    const buttons = [...this.host.nativeElement.querySelectorAll<HTMLButtonElement>('button')];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.dismissed.emit();
      return;
    }
    if (index < 0) return;
    const next =
      event.key === 'ArrowRight' || event.key === 'ArrowDown'
        ? (index + 1) % buttons.length
        : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
          ? (index - 1 + buttons.length) % buttons.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? buttons.length - 1
              : -1;
    if (next < 0) return;
    event.preventDefault();
    // The planner moves the selection with arrow keys; inside the ring they move between buttons only.
    event.stopPropagation();
    for (const [i, b] of buttons.entries()) b.tabIndex = i === next ? 0 : -1;
    buttons[next].focus();
  }
}
