import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import { FLOOR_MATERIALS, SHEENS, type Sheen, wallFinishFor } from '@spacecraft/planner/engine';
import type { SceneDocument, WallFinish } from '@spacecraft/shared/models';

export type FinishesTab = 'paint' | 'floor' | 'ceiling';

/** Curated palettes: quiet, livable colours first, a few stronger accents last. */
export const PALETTES: readonly { readonly name: string; readonly colours: readonly string[] }[] = [
  { name: 'Warm neutrals', colours: ['#F2EEE8', '#E8E1D6', '#D9CFC1', '#C8BBA8', '#A89A86', '#7D7266'] },
  { name: 'Soft greens', colours: ['#E3E8DF', '#C9D3C2', '#A9B8A3', '#8A9E8B', '#62775F', '#3F4F40'] },
  { name: 'Blues and greys', colours: ['#E6EAEE', '#C9D2DA', '#A3B2C0', '#7A8FA3', '#4F6478', '#33415C'] },
  { name: 'Earth', colours: ['#F0DCCB', '#E2B99C', '#C98E6B', '#C46F4E', '#9A4F36', '#5E3A2C'] },
  { name: 'Statement', colours: ['#E9C46A', '#D9A441', '#B5523B', '#7B2D3A', '#2E4A3F', '#1E1E1E'] },
];

const CEILING_COLOURS = ['#FFFFFF', '#FAF8F5', '#F2EEE8', '#E8E1D6', '#E3E8DF', '#E6EAEE'];
const HEX = /^#?([0-9a-f]{6})$/i;

const SHEEN_LABELS: Readonly<Record<Sheen, string>> = { matte: 'Matte', satin: 'Satin', gloss: 'Gloss' };

/**
 * Paint, floors and ceiling (CLAUDE.md section 5). Paint goes on one wall or all of them, from a palette, the
 * project's recent colours, a colour picker or a typed hex code; the finish sets how shiny it looks. A wall with a
 * photo texture can show the photo instead. Floors come from the open-licence materials; the ceiling is a colour.
 */
@Component({
  selector: 'sc-finishes-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: var(--sc-space-4);
    }
    h3 {
      margin: 0 0 var(--sc-space-2);
      font-family: var(--sc-font-sans, inherit);
      font-size: var(--sc-text-sm, 0.875rem);
      font-weight: 600;
    }
    .row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--sc-space-2);
    }
    select,
    .hex {
      min-height: 2.75rem;
      padding: 0 var(--sc-space-2);
      border: var(--sc-border-width) solid var(--sc-color-border);
      border-radius: var(--sc-radius-md);
      background: var(--sc-color-surface);
      color: var(--sc-color-text);
      font: inherit;
    }
    select {
      flex: 1;
    }
    .hex {
      width: 7.5rem;
      font-family: var(--sc-font-mono, monospace);
    }
    .picker {
      width: 2.75rem;
      height: 2.75rem;
      padding: 0;
      border: var(--sc-border-width) solid var(--sc-color-border);
      border-radius: var(--sc-radius-md);
      background: none;
      cursor: pointer;
    }
    .swatches {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(2.5rem, 1fr));
      gap: var(--sc-space-2);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .swatch {
      display: block;
      width: 100%;
      aspect-ratio: 1;
      border: var(--sc-border-width) solid rgb(0 0 0 / 0.12);
      border-radius: var(--sc-radius-sm);
      cursor: pointer;
    }
    .swatch[aria-pressed='true'] {
      box-shadow:
        0 0 0 2px var(--sc-color-surface),
        0 0 0 4px var(--sc-color-text);
    }
    .swatch:focus-visible,
    .segment:focus-visible,
    .material:focus-visible,
    select:focus-visible,
    .hex:focus-visible,
    .picker:focus-visible {
      outline: none;
      box-shadow: var(--sc-focus-ring);
    }
    .segments {
      display: inline-flex;
    }
    .segment {
      min-height: 2.5rem;
      padding: 0 var(--sc-space-3);
      border: var(--sc-border-width) solid var(--sc-color-border);
      background: var(--sc-color-surface);
      color: var(--sc-color-text);
      font: inherit;
      font-size: var(--sc-text-sm, 0.875rem);
      cursor: pointer;
    }
    .segment + .segment {
      border-inline-start: none;
    }
    .segment:first-child {
      border-radius: var(--sc-radius-md) 0 0 var(--sc-radius-md);
    }
    .segment:last-child {
      border-radius: 0 var(--sc-radius-md) var(--sc-radius-md) 0;
    }
    .segment[aria-checked='true'] {
      background: var(--sc-color-text);
      color: var(--sc-color-text-inverse);
    }
    .check {
      display: flex;
      align-items: center;
      gap: var(--sc-space-2);
      min-height: 2.75rem;
      font-size: var(--sc-text-sm, 0.875rem);
    }
    .check input {
      width: 1.25rem;
      height: 1.25rem;
      accent-color: var(--sc-color-accent);
    }
    .materials {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(5.25rem, 1fr));
      gap: var(--sc-space-2);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .material {
      display: flex;
      flex-direction: column;
      gap: var(--sc-space-1);
      width: 100%;
      padding: 0;
      border: none;
      border-radius: var(--sc-radius-md);
      background: none;
      color: var(--sc-color-text);
      font: inherit;
      font-size: var(--sc-text-xs, 0.75rem);
      font-weight: 500;
      line-height: 1.3;
      text-align: center;
      cursor: pointer;
    }
    .material[aria-pressed='true'] img {
      box-shadow:
        0 0 0 2px var(--sc-color-surface),
        0 0 0 4px var(--sc-color-accent-strong);
    }
    .material img {
      width: 100%;
      aspect-ratio: 1;
      object-fit: cover;
      border-radius: var(--sc-radius-md);
    }
    .error {
      margin: 0;
      color: var(--sc-color-danger-text, var(--sc-color-danger));
      font-size: var(--sc-text-sm, 0.875rem);
    }
  `,
  template: `
    @switch (tab()) {
      @case ('paint') {
        <div>
          <label class="row">
            <span class="sc-visually-hidden">Paint which wall</span>
            <select [value]="target()" (change)="target.set($any($event.target).value)">
              <option value="">All walls</option>
              @for (w of walls(); track w.id) {
                <option [value]="w.id" [selected]="w.id === target()">{{ w.label }}</option>
              }
            </select>
          </label>
        </div>

        @if (canShowPhoto()) {
          <label class="check">
            <input
              type="checkbox"
              [checked]="current().kind === 'photo'"
              (change)="togglePhoto($any($event.target).checked)"
            />
            Show the wall's photo instead of paint
          </label>
        }

        <div>
          <h3 id="sc-paint-custom">Colour</h3>
          <div class="row" role="group" aria-labelledby="sc-paint-custom">
            <input
              class="picker"
              type="color"
              aria-label="Pick a colour"
              [value]="current().colour.toLowerCase()"
              (change)="paint($any($event.target).value)"
            />
            <input
              class="hex"
              type="text"
              aria-label="Hex colour code"
              autocomplete="off"
              spellcheck="false"
              maxlength="7"
              [value]="current().colour"
              (keydown.enter)="applyHex($any($event.target).value)"
              (blur)="applyHex($any($event.target).value)"
            />
          </div>
          @if (hexError()) {
            <p class="error" role="alert">Enter a colour as six hex digits, like #7A8F7B.</p>
          }
        </div>

        <div>
          <h3 id="sc-paint-sheen">Finish</h3>
          <div class="segments" role="radiogroup" aria-labelledby="sc-paint-sheen">
            @for (s of sheens; track s) {
              <button
                class="segment"
                type="button"
                role="radio"
                [attr.aria-checked]="current().sheen === s"
                (click)="setSheen(s)"
              >
                {{ sheenLabels[s] }}
              </button>
            }
          </div>
        </div>

        @if (recent().length > 0) {
          <div>
            <h3 id="sc-paint-recent">Recently used</h3>
            <ul class="swatches" aria-labelledby="sc-paint-recent">
              @for (c of recent(); track c) {
                <li>
                  <button
                    class="swatch"
                    type="button"
                    [style.background]="c"
                    [attr.aria-label]="c"
                    [attr.aria-pressed]="isCurrent(c)"
                    (click)="paint(c)"
                  ></button>
                </li>
              }
            </ul>
          </div>
        }

        @for (p of palettes; track p.name; let i = $index) {
          <div>
            <h3 [id]="'sc-palette-' + i">{{ p.name }}</h3>
            <ul class="swatches" [attr.aria-labelledby]="'sc-palette-' + i">
              @for (c of p.colours; track c) {
                <li>
                  <button
                    class="swatch"
                    type="button"
                    [style.background]="c"
                    [attr.aria-label]="c"
                    [attr.aria-pressed]="isCurrent(c)"
                    (click)="paint(c)"
                  ></button>
                </li>
              }
            </ul>
          </div>
        }
      }

      @case ('floor') {
        <div>
          <h3 id="sc-floor-materials">Flooring</h3>
          <ul class="materials" aria-labelledby="sc-floor-materials">
            @for (m of materials; track m.id) {
              <li>
                <button
                  class="material"
                  type="button"
                  [attr.aria-pressed]="scene().finishes.floor.materialId === m.id"
                  (click)="floorChanged.emit({ materialId: m.id })"
                >
                  <img [src]="assetBase() + 'floors/' + m.id + '/color.webp'" alt="" loading="lazy" />
                  {{ m.name }}
                </button>
              </li>
            }
          </ul>
        </div>
        <div>
          <h3 id="sc-floor-direction">Direction</h3>
          <div class="segments" role="radiogroup" aria-labelledby="sc-floor-direction">
            @for (r of [0, 90]; track r) {
              <button
                class="segment"
                type="button"
                role="radio"
                [attr.aria-checked]="scene().finishes.floor.rotationDeg % 180 === r"
                (click)="floorChanged.emit({ materialId: scene().finishes.floor.materialId, rotationDeg: r })"
              >
                {{ r === 0 ? 'Along the plan' : 'Across the plan' }}
              </button>
            }
          </div>
        </div>
      }

      @case ('ceiling') {
        <div>
          <h3 id="sc-ceiling-colour">Ceiling colour</h3>
          <div class="row">
            <input
              class="picker"
              type="color"
              aria-label="Pick a ceiling colour"
              [value]="scene().finishes.ceiling.colour.toLowerCase()"
              (change)="ceilingChanged.emit($any($event.target).value)"
            />
            <ul class="swatches" aria-labelledby="sc-ceiling-colour">
              @for (c of ceilingColours; track c) {
                <li>
                  <button
                    class="swatch"
                    type="button"
                    [style.background]="c"
                    [attr.aria-label]="c"
                    [attr.aria-pressed]="scene().finishes.ceiling.colour === c"
                    (click)="ceilingChanged.emit(c)"
                  ></button>
                </li>
              }
            </ul>
          </div>
          <p class="sc-muted">The ceiling shows in the walkthrough.</p>
        </div>
      }
    }
  `,
})
export class FinishesPanel {
  readonly tab = input.required<FinishesTab>();
  readonly scene = input.required<SceneDocument>();
  readonly walls = input.required<readonly { readonly id: string; readonly label: string }[]>();
  /** Walls that have a photo texture. */
  readonly photoWalls = input<ReadonlySet<string>>(new Set());
  readonly recent = input<readonly string[]>([]);
  readonly assetBase = input('/planner/');

  readonly painted = output<{ wallId: string | null; finish: WallFinish }>();
  readonly floorChanged = output<{ materialId: string; rotationDeg?: number }>();
  readonly ceilingChanged = output<string>();

  protected readonly palettes = PALETTES;
  protected readonly sheens = SHEENS;
  protected readonly sheenLabels = SHEEN_LABELS;
  protected readonly ceilingColours = CEILING_COLOURS;
  protected readonly materials = FLOOR_MATERIALS;
  /** '' = all walls. */
  protected readonly target = signal('');
  protected readonly hexError = signal(false);

  protected readonly current = computed<WallFinish>(() => {
    const id = this.target();
    return id ? wallFinishFor(this.scene(), id) : this.scene().finishes.wallDefault;
  });

  protected readonly canShowPhoto = computed(() => {
    const id = this.target();
    return id ? this.photoWalls().has(id) : this.photoWalls().size > 0;
  });

  /** Selects a wall to paint (e.g. from the inspector). */
  selectWall(wallId: string | null): void {
    this.target.set(wallId ?? '');
  }

  protected isCurrent(colour: string): boolean {
    return this.current().kind === 'paint' && this.current().colour.toUpperCase() === colour.toUpperCase();
  }

  protected paint(colour: string): void {
    this.hexError.set(false);
    this.emit({ ...this.current(), kind: 'paint', colour: colour.toUpperCase() });
  }

  protected applyHex(text: string): void {
    const match = HEX.exec(text.trim());
    if (!match) {
      this.hexError.set(true);
      return;
    }
    const colour = `#${match[1].toUpperCase()}`;
    if (colour !== this.current().colour.toUpperCase() || this.current().kind !== 'paint') this.paint(colour);
    else this.hexError.set(false);
  }

  protected setSheen(sheen: Sheen): void {
    this.emit({ ...this.current(), sheen });
  }

  protected togglePhoto(photo: boolean): void {
    this.emit({ ...this.current(), kind: photo ? 'photo' : 'paint' });
  }

  private emit(finish: WallFinish): void {
    this.painted.emit({ wallId: this.target() || null, finish });
  }
}
