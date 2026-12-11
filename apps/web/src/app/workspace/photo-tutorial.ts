import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  input,
  signal,
  viewChild,
} from '@angular/core';
import {
  TUTORIAL_STEPS,
  rememberTutorialSeen,
  shouldShowTutorial,
  TutorialArtComponent,
  type TutorialKind,
} from '@spacecraft/projects/reconstruction';
import { Button } from '@spacecraft/shared/ui';

/**
 * "How to take photos" (PLAN section 15.5) in a modal dialog: one illustrated step at a time with Back, Next, step
 * dots and the arrow keys. It opens by itself until the person ticks "Don't show this again" (a local, non-personal
 * preference listed in the privacy notice's storage section).
 */
@Component({
  selector: 'sc-photo-tutorial',
  imports: [Button, TutorialArtComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(keydown)': 'onKey($event)' },
  template: `
    <dialog #dialog class="tutorial" aria-labelledby="tutorial-title" (close)="closed()">
      @if (step(); as current) {
        <div class="tutorial__body">
          <p class="sc-eyebrow">How to take photos · step {{ index() + 1 }} of {{ steps().length }}</p>
          <sc-tutorial-art [art]="current.art" [label]="current.alt" />
          <h2 id="tutorial-title">{{ current.title }}</h2>
          <p>{{ current.text }}</p>
          <ol class="dots" aria-label="Steps">
            @for (s of steps(); track s.art; let i = $index) {
              <li>
                <button
                  type="button"
                  class="dot"
                  [class.dot--on]="i === index()"
                  [attr.aria-label]="'Step ' + (i + 1) + ': ' + s.title"
                  [attr.aria-current]="i === index() ? 'step' : null"
                  (click)="index.set(i)"
                ></button>
              </li>
            }
          </ol>
          <div class="tutorial__actions">
            <label class="dont-show">
              <input
                type="checkbox"
                [checked]="dontShow()"
                (change)="dontShow.set($any($event.target).checked)"
              />
              Don't show this again
            </label>
            <span class="spacer"></span>
            <button scButton="secondary" type="button" [disabled]="index() === 0" (click)="move(-1)">
              Back
            </button>
            @if (index() < steps().length - 1) {
              <button scButton type="button" (click)="move(1)">Next</button>
            } @else {
              <button scButton type="button" (click)="dialog.close()">Done</button>
            }
          </div>
        </div>
      }
    </dialog>
  `,
  styles: `
    .tutorial {
      width: min(36rem, calc(100vw - 2rem));
      padding: 0;
      border: var(--sc-border-width) solid var(--sc-color-border);
      border-radius: var(--sc-radius-lg);
      background: var(--sc-color-surface);
      color: var(--sc-color-text);
      box-shadow: var(--sc-shadow-md);
    }
    .tutorial::backdrop {
      background: rgb(30 30 30 / 0.4);
    }
    .tutorial__body {
      display: grid;
      gap: var(--sc-space-3);
      padding: var(--sc-space-6);
    }
    h2 {
      margin: 0;
      font-family: var(--sc-font-display);
    }
    p {
      margin: 0;
    }
    sc-tutorial-art {
      max-width: 22rem;
      justify-self: center;
      width: 100%;
    }
    .dots {
      display: flex;
      gap: var(--sc-space-1);
      justify-content: center;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    /* A 24 px target (WCAG 2.5.8) around a small drawn dot. */
    .dot {
      display: grid;
      place-items: center;
      width: 1.5rem;
      height: 1.5rem;
      padding: 0;
      border: 0;
      border-radius: 50%;
      background: transparent;
      cursor: pointer;
    }
    .dot::before {
      content: '';
      width: 0.75rem;
      height: 0.75rem;
      border-radius: 50%;
      border: var(--sc-border-width) solid var(--sc-color-border-strong);
    }
    .dot--on::before {
      background: var(--sc-color-accent-strong);
      border-color: var(--sc-color-accent-strong);
    }
    .dot:focus-visible {
      outline: var(--sc-focus-ring);
      outline-offset: 0;
    }
    .tutorial__actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--sc-space-3);
    }
    .dont-show {
      display: inline-flex;
      gap: var(--sc-space-2);
      align-items: center;
      font-size: var(--sc-text-sm);
    }
    .spacer {
      flex: 1;
    }
  `,
})
export class PhotoTutorial {
  readonly kind = input<TutorialKind>('web');

  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  protected readonly steps = computed(() => TUTORIAL_STEPS[this.kind()]);
  protected readonly index = signal(0);
  protected readonly step = computed(() => this.steps()[this.index()] ?? null);
  protected readonly dontShow = signal(false);

  open(): void {
    this.index.set(0);
    this.dontShow.set(!shouldShowTutorial());
    this.dialog().nativeElement.showModal();
  }

  protected move(by: number): void {
    this.index.update((i) => Math.min(this.steps().length - 1, Math.max(0, i + by)));
  }

  /** Arrow keys turn the pages, except while the checkbox or a button wants them. */
  protected onKey(event: KeyboardEvent): void {
    if (!this.dialog().nativeElement.open || (event.target as HTMLElement | null)?.tagName === 'INPUT')
      return;
    if (event.key === 'ArrowRight') this.move(1);
    else if (event.key === 'ArrowLeft') this.move(-1);
  }

  protected closed(): void {
    rememberTutorialSeen(this.dontShow());
  }
}
