import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  Injector,
  input,
  output,
} from '@angular/core';
import { LucideTrash2, LucideUndo2 } from '@lucide/angular';
import { Button } from '@spacecraft/shared/ui';

/** A door, window or removed wall of the selected room. */
export interface OpeningRow {
  readonly key: string;
  /** "Door in wall 2", "Removed wall 1". */
  readonly name: string;
  /** A removed wall: its button puts it back. */
  readonly removed: boolean;
}

/**
 * The selected room's doors, windows and removed walls, each to select or remove. In 3D the walls nearest the camera are
 * hidden to see in, and their doors and windows with them (the wizard's door, from the first view); here they can be
 * found and removed without turning the view.
 */
@Component({
  selector: 'sc-opening-list',
  imports: [Button, LucideTrash2, LucideUndo2],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    p {
      margin: 0 0 var(--sc-space-1);
      font-size: var(--sc-text-sm, 0.875rem);
      font-weight: 600;
    }
    ul {
      display: grid;
      gap: var(--sc-space-1);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    li {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      align-items: center;
      gap: var(--sc-space-1);
    }
    .name {
      justify-content: flex-start;
      min-width: 0;
      text-align: start;
    }
    svg {
      width: 1rem;
      height: 1rem;
    }
  `,
  template: `
    @if (rows().length > 0) {
      <p id="sc-opening-list-title">Doors and windows</p>
      <ul aria-labelledby="sc-opening-list-title">
        @for (row of rows(); track row.key) {
          <li>
            <button class="name" scButton="ghost" size="sm" type="button" (click)="picked.emit(row.key)">
              {{ row.name }}
            </button>
            <button
              class="remove"
              scButton="ghost"
              size="sm"
              type="button"
              [attr.aria-label]="row.removed ? 'Put back: ' + row.name : 'Remove ' + lower(row.name)"
              [title]="row.removed ? 'Put the wall back' : 'Remove'"
              (click)="remove(row.key, $index)"
            >
              @if (row.removed) {
                <svg lucideUndo2 aria-hidden="true"></svg>
              } @else {
                <svg lucideTrash2 aria-hidden="true"></svg>
              }
            </button>
          </li>
        }
      </ul>
    }
  `,
})
export class OpeningList {
  readonly rows = input.required<readonly OpeningRow[]>();
  readonly picked = output<string>();
  readonly removed = output<string>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  protected lower(name: string): string {
    return name.charAt(0).toLowerCase() + name.slice(1);
  }

  /** The row goes with its button, so the focus moves to the next row's, or the last one's. */
  protected remove(key: string, index: number): void {
    this.removed.emit(key);
    afterNextRender(
      () => {
        const buttons = this.host.nativeElement.querySelectorAll<HTMLElement>('.remove');
        buttons[Math.min(index, buttons.length - 1)]?.focus();
      },
      { injector: this.injector },
    );
  }
}
