import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import {
  LucideCopy,
  LucideLock,
  LucideLockOpen,
  LucideRotateCcw,
  LucideRotateCw,
  LucideTrash2,
} from '@lucide/angular';
import { type LengthUnits, scaleRange, SCENE_LIMITS, type CatalogueBounds } from '@spacecraft/planner/engine';
import { LengthField } from '@spacecraft/planner/floorplan';
import type { CatalogueItemResponse, SceneDimensions, SceneItem } from '@spacecraft/shared/models';
import { Button } from '@spacecraft/shared/ui';

/**
 * Properties of the selected item: colour variant, size within the catalogue's limits, rotation, mounting height,
 * lock, duplicate and delete. A locked item shows its values but can only be unlocked.
 */
@Component({
  selector: 'sc-item-inspector',
  imports: [
    Button,
    LengthField,
    LucideCopy,
    LucideLock,
    LucideLockOpen,
    LucideRotateCcw,
    LucideRotateCw,
    LucideTrash2,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: var(--sc-space-4);
    }
    h2 {
      margin: 0;
      font-size: var(--sc-text-lg, 1.125rem);
    }
    h3 {
      margin: 0 0 var(--sc-space-2);
      font-family: var(--sc-font-sans, inherit);
      font-size: var(--sc-text-sm, 0.875rem);
      font-weight: 600;
    }
    .meta {
      margin: var(--sc-space-1) 0 0;
      font-size: var(--sc-text-sm, 0.875rem);
    }
    .warning {
      margin: 0;
      padding: var(--sc-space-2) var(--sc-space-3);
      border-radius: var(--sc-radius-md);
      background: var(--sc-color-warning-soft);
      font-size: var(--sc-text-sm, 0.875rem);
    }
    .row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--sc-space-2);
    }
    .sizes {
      display: grid;
      gap: var(--sc-space-2);
    }
    .swatches {
      display: flex;
      flex-wrap: wrap;
      gap: var(--sc-space-1);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .swatch {
      display: inline-flex;
      align-items: center;
      gap: var(--sc-space-2);
      min-height: 2.5rem;
      padding: 0 var(--sc-space-3) 0 var(--sc-space-2);
      border: var(--sc-border-width) solid var(--sc-color-border);
      border-radius: 999px;
      background: var(--sc-color-surface);
      color: var(--sc-color-text);
      font: inherit;
      font-size: var(--sc-text-sm, 0.875rem);
      cursor: pointer;
    }
    .swatch[aria-pressed='true'] {
      border-color: var(--sc-color-text);
      box-shadow: inset 0 0 0 1px var(--sc-color-text);
    }
    .swatch:focus-visible,
    .degrees:focus-visible {
      outline: none;
      box-shadow: var(--sc-focus-ring);
    }
    .dot {
      width: 1.25rem;
      height: 1.25rem;
      border-radius: 50%;
      border: var(--sc-border-width) solid rgb(0 0 0 / 0.15);
    }
    .degrees {
      width: 5.5rem;
      min-height: 2.75rem;
      padding: 0 var(--sc-space-2);
      border: var(--sc-border-width) solid var(--sc-color-border);
      border-radius: var(--sc-radius-md);
      background: var(--sc-color-surface);
      color: var(--sc-color-text);
      font: inherit;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: var(--sc-space-2);
      padding-top: var(--sc-space-3);
      border-top: var(--sc-border-width) solid var(--sc-color-border);
    }
    svg {
      width: 1rem;
      height: 1rem;
    }
    .attribution {
      margin: 0;
      font-size: var(--sc-text-xs, 0.75rem);
    }
  `,
  template: `
    @let i = item();
    @let c = catalogue();
    <div>
      <h2>{{ c?.name ?? 'Item' }}</h2>
      @if (c && !c.isActive) {
        <p class="meta sc-muted">No longer in the catalogue. It stays in this design.</p>
      }
    </div>

    @if (warning(); as w) {
      <p class="warning" role="status">{{ w }}</p>
    }

    @if (c && c.variants.length > 0) {
      <div>
        <h3 id="sc-item-variant">Colour</h3>
        <ul class="swatches" aria-labelledby="sc-item-variant">
          @for (v of c.variants; track v.name) {
            <li>
              <button
                class="swatch"
                type="button"
                [disabled]="i.locked"
                [attr.aria-pressed]="i.variant === v.name"
                (click)="variant.emit(v.name)"
              >
                <span class="dot" [style.background]="v.colourHex"></span>{{ v.name }}
              </button>
            </li>
          }
        </ul>
      </div>
    }

    <div>
      <h3>Size</h3>
      @if (ranges(); as r) {
        <fieldset class="sizes" [disabled]="i.locked">
          <legend class="sc-visually-hidden">Size</legend>
          <sc-length-field
            label="Width"
            [valueMm]="i.dimensionsMm.w"
            [units]="units()"
            [minMm]="r.w[0]"
            [maxMm]="r.w[1]"
            (committed)="resized.emit({ w: $event })"
          />
          <sc-length-field
            label="Depth"
            [valueMm]="i.dimensionsMm.d"
            [units]="units()"
            [minMm]="r.d[0]"
            [maxMm]="r.d[1]"
            (committed)="resized.emit({ d: $event })"
          />
          <sc-length-field
            label="Height"
            [valueMm]="i.dimensionsMm.h"
            [units]="units()"
            [minMm]="r.h[0]"
            [maxMm]="r.h[1]"
            (committed)="resized.emit({ h: $event })"
          />
        </fieldset>
        <button
          scButton="ghost"
          size="sm"
          type="button"
          [disabled]="i.locked || !resizedFromCatalogue()"
          (click)="resetSize.emit()"
        >
          Reset to catalogue size
        </button>
      }
    </div>

    <div>
      <h3 id="sc-item-rotation">Rotation</h3>
      <div class="row" role="group" aria-labelledby="sc-item-rotation">
        <button
          scButton="secondary"
          size="sm"
          type="button"
          aria-label="Turn 15 degrees anticlockwise"
          title="Turn left (Q)"
          [disabled]="i.locked"
          (click)="rotateBy.emit(15)"
        >
          <svg lucideRotateCcw aria-hidden="true"></svg>
        </button>
        <label>
          <span class="sc-visually-hidden">Angle in degrees</span>
          <input
            class="degrees"
            type="number"
            inputmode="numeric"
            min="0"
            max="359"
            step="1"
            [disabled]="i.locked"
            [value]="i.rotationDeg"
            (change)="onDegrees($event)"
          />
        </label>
        <span aria-hidden="true">°</span>
        <button
          scButton="secondary"
          size="sm"
          type="button"
          aria-label="Turn 15 degrees clockwise"
          title="Turn right (E)"
          [disabled]="i.locked"
          (click)="rotateBy.emit(-15)"
        >
          <svg lucideRotateCw aria-hidden="true"></svg>
        </button>
      </div>
    </div>

    <div>
      <fieldset class="sizes" [disabled]="i.locked">
        <legend class="sc-visually-hidden">Height above the floor</legend>
        <sc-length-field
          label="Height above the floor"
          [valueMm]="i.position.elevationMm"
          [units]="units()"
          [minMm]="0"
          [maxMm]="maxElevation"
          (committed)="elevation.emit($event)"
        />
      </fieldset>
    </div>

    <div class="actions">
      <button
        scButton="secondary"
        size="sm"
        type="button"
        [attr.aria-pressed]="i.locked"
        (click)="lockToggled.emit()"
      >
        @if (i.locked) {
          <svg lucideLock aria-hidden="true"></svg> Unlock
        } @else {
          <svg lucideLockOpen aria-hidden="true"></svg> Lock in place
        }
      </button>
      <button
        scButton="secondary"
        size="sm"
        type="button"
        title="Duplicate (Ctrl+D)"
        (click)="duplicated.emit()"
      >
        <svg lucideCopy aria-hidden="true"></svg> Duplicate
      </button>
      <button
        scButton="danger"
        size="sm"
        type="button"
        title="Delete (Delete)"
        [disabled]="i.locked"
        (click)="removed.emit()"
      >
        <svg lucideTrash2 aria-hidden="true"></svg> Delete
      </button>
    </div>

    @if (c) {
      <p class="attribution sc-muted">
        Model: {{ c.licence }}{{ c.attribution ? ' · ' + c.attribution : '' }}
      </p>
    }
  `,
})
export class ItemInspector {
  readonly item = input.required<SceneItem>();
  readonly catalogue = input<CatalogueItemResponse | null>(null);
  readonly units = input<LengthUnits>('metric');
  readonly warning = input<string | null>(null);

  readonly variant = output<string>();
  readonly resized = output<Partial<SceneDimensions>>();
  readonly resetSize = output<void>();
  readonly rotateBy = output<number>();
  readonly rotation = output<number>();
  readonly elevation = output<number>();
  readonly lockToggled = output<void>();
  readonly duplicated = output<void>();
  readonly removed = output<void>();

  protected readonly maxElevation = SCENE_LIMITS.maxElevationMm;

  protected readonly ranges = computed(() => {
    const c = this.catalogue();
    if (!c) return null;
    const bounds: CatalogueBounds = {
      widthMm: c.widthMm,
      depthMm: c.depthMm,
      heightMm: c.heightMm,
      minScale: c.minScale,
      maxScale: c.maxScale,
      variants: c.variants.map((v) => v.name),
    };
    return {
      w: scaleRange(c.widthMm, bounds),
      d: scaleRange(c.depthMm, bounds),
      h: scaleRange(c.heightMm, bounds),
    };
  });

  protected readonly resizedFromCatalogue = computed(() => {
    const c = this.catalogue();
    const d = this.item().dimensionsMm;
    return !!c && (d.w !== c.widthMm || d.d !== c.depthMm || d.h !== c.heightMm);
  });

  protected onDegrees(event: Event): void {
    const value = Number((event.target as HTMLInputElement).value);
    if (Number.isFinite(value)) this.rotation.emit(value);
  }
}
