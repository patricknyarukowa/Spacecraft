import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  input,
  signal,
  viewChild,
} from '@angular/core';
import type { PhotoResponse, TexturePoint } from '@spacecraft/shared/models';
import { Button, FormField, Input } from '@spacecraft/shared/ui';

export interface TextureChoice {
  readonly wallId: string;
  readonly corners: readonly TexturePoint[];
}

const CORNER_NAMES = ['top-left', 'top-right', 'bottom-right', 'bottom-left'] as const;
const STEP = 0.005;
const STEP_FAST = 0.05;
const MIN_AREA = 0.01;

/**
 * Same rules as the server (`WallTextureCorners`): four corners inside the photo, in order, forming a convex shape
 * covering at least 1% of it. Returns the problem in words, or null.
 */
export function cornersProblem(points: readonly TexturePoint[]): string | null {
  if (points.length !== 4) return 'Mark exactly four corners.';
  if (
    points.some(
      (p) => !Number.isFinite(p.x) || !Number.isFinite(p.y) || p.x < 0 || p.x > 1 || p.y < 0 || p.y > 1,
    )
  ) {
    return 'Every corner must be inside the photo.';
  }
  for (let i = 0; i < 4; i++) {
    const [a, b, c] = [points[i], points[(i + 1) % 4], points[(i + 2) % 4]];
    if ((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) <= 0) {
      return 'Mark the corners in order (top-left, top-right, bottom-right, bottom-left) so they form a four-sided shape.';
    }
  }
  const area =
    Math.abs(
      points.reduce((sum, p, i) => sum + p.x * points[(i + 1) % 4].y - points[(i + 1) % 4].x * p.y, 0),
    ) / 2;
  return area < MIN_AREA ? 'The marked area is too small. Mark the corners of the wall.' : null;
}

/**
 * Marks a wall's four corners on a photo, so the server can straighten that part into a wall texture (ADR-034).
 * Corners are dragged with a pointer or moved with the arrow keys; the dialog is the native modal `<dialog>`.
 */
@Component({
  selector: 'sc-texture-picker',
  imports: [Button, FormField, Input],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './texture-picker.scss',
  template: `
    <dialog #dialog aria-labelledby="sc-texture-title" (close)="settle(null)">
      <div class="sc-dialog__body">
        <h2 id="sc-texture-title">Use photo as wall texture</h2>
        <p class="sc-muted">
          Drag the four handles onto the corners of the wall: top-left, top-right, bottom-right, bottom-left.
          The area is straightened and shown on that wall in 3D. Focus a handle and use the arrow keys for
          fine moves.
        </p>
        <sc-form-field label="Wall">
          <select scInput [value]="wallId()" (change)="wallId.set($any($event.target).value)">
            @for (w of walls(); track w.id) {
              <option [value]="w.id" [selected]="w.id === wallId()">{{ w.label }}</option>
            }
          </select>
        </sc-form-field>
        @if (photo(); as p) {
          <div class="frame" [style.aspect-ratio]="p.width + ' / ' + p.height">
            <img [src]="imageUrl()" [alt]="'Photo ' + p.originalFileName" draggable="false" />
            <div
              #overlay
              class="overlay"
              (pointermove)="onMove($event)"
              (pointerup)="dragging = -1"
              (pointercancel)="dragging = -1"
            >
              <svg class="outline" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
                <polygon class="area" [class.area--bad]="!!problem()" [attr.points]="polygon()" />
              </svg>
              @for (c of corners(); track $index) {
                <span
                  class="handle"
                  [style.left.%]="c.x * 100"
                  [style.top.%]="c.y * 100"
                  tabindex="0"
                  role="slider"
                  aria-valuemin="0"
                  aria-valuemax="100"
                  [attr.aria-valuenow]="Math.round(c.x * 100)"
                  [attr.aria-label]="'Wall corner ' + names[$index]"
                  [attr.aria-valuetext]="valueText(c)"
                  (pointerdown)="onDown($event, $index)"
                  (keydown)="onKey($event, $index)"
                ></span>
              }
            </div>
          </div>
        }
        @if (problem(); as message) {
          <p class="problem" role="alert">{{ message }}</p>
        }
        <div class="sc-dialog__actions">
          <button scButton type="button" [disabled]="!!problem() || !wallId()" (click)="confirm()">
            Make texture
          </button>
          <button scButton="ghost" type="button" (click)="dialog.close()">Cancel</button>
        </div>
      </div>
    </dialog>
  `,
})
export class TexturePicker {
  readonly walls = input.required<readonly { id: string; label: string }[]>();
  /** Turns a signed media path into a loadable URL. */
  readonly resolveUrl = input<(path: string) => string | null>((p) => p);

  protected readonly names = CORNER_NAMES;
  protected readonly photo = signal<PhotoResponse | null>(null);
  protected readonly wallId = signal('');
  protected readonly corners = signal<readonly TexturePoint[]>(defaultCorners());
  protected readonly problem = computed(() => cornersProblem(this.corners()));
  protected readonly polygon = computed(() =>
    this.corners()
      .map((c) => `${c.x},${c.y}`)
      .join(' '),
  );
  protected readonly imageUrl = computed(() => {
    const p = this.photo();
    return p ? this.resolveUrl()(p.url) : null;
  });
  protected dragging = -1;
  protected readonly Math = Math;

  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private readonly overlay = viewChild<ElementRef<HTMLDivElement>>('overlay');
  private pending: ((choice: TextureChoice | null) => void) | null = null;

  /** Opens for a photo; resolves with the marked corners, or null when cancelled. */
  open(
    photo: PhotoResponse,
    wallId: string | null,
    corners?: readonly TexturePoint[],
  ): Promise<TextureChoice | null> {
    this.settle(null);
    this.photo.set(photo);
    this.wallId.set(wallId ?? this.walls()[0]?.id ?? '');
    this.corners.set(corners && corners.length === 4 ? corners : defaultCorners());
    return new Promise((resolve) => {
      this.pending = resolve;
      this.dialog().nativeElement.showModal();
    });
  }

  protected confirm(): void {
    const choice = { wallId: this.wallId(), corners: this.corners() };
    const resolve = this.pending;
    this.pending = null;
    this.dialog().nativeElement.close();
    resolve?.(choice);
  }

  protected settle(choice: TextureChoice | null): void {
    const resolve = this.pending;
    this.pending = null;
    resolve?.(choice);
  }

  protected onDown(event: PointerEvent, index: number): void {
    event.preventDefault();
    this.dragging = index;
    try {
      this.overlay()?.nativeElement.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic events in tests have no active pointer.
    }
  }

  protected onMove(event: PointerEvent): void {
    const overlay = this.overlay()?.nativeElement;
    if (this.dragging < 0 || !overlay) return;
    const rect = overlay.getBoundingClientRect();
    this.place(this.dragging, {
      x: (event.clientX - rect.left) / Math.max(1, rect.width),
      y: (event.clientY - rect.top) / Math.max(1, rect.height),
    });
  }

  protected onKey(event: KeyboardEvent, index: number): void {
    const step = event.shiftKey ? STEP_FAST : STEP;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    const c = this.corners()[index];
    this.place(index, { x: c.x + move[0], y: c.y + move[1] });
  }

  protected valueText(c: TexturePoint): string {
    return `${Math.round(c.x * 100)}% from the left, ${Math.round(c.y * 100)}% from the top`;
  }

  private place(index: number, point: TexturePoint): void {
    const clamped = {
      x: round(Math.min(1, Math.max(0, point.x))),
      y: round(Math.min(1, Math.max(0, point.y))),
    };
    this.corners.update((cs) => cs.map((c, i) => (i === index ? clamped : c)));
  }
}

function defaultCorners(): TexturePoint[] {
  return [
    { x: 0.15, y: 0.15 },
    { x: 0.85, y: 0.15 },
    { x: 0.85, y: 0.85 },
    { x: 0.15, y: 0.85 },
  ];
}

function round(v: number): number {
  return Math.round(v * 100_000) / 100_000;
}
