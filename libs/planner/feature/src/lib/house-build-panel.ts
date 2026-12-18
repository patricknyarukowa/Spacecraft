import { ChangeDetectionStrategy, Component, input, output, signal } from '@angular/core';
import { LucidePlus, LucideWandSparkles } from '@lucide/angular';
import {
  type LengthUnits,
  ROOF_TYPES,
  ROOM_SHAPES,
  type RoofType,
  type RoomShape,
  STAIR_TYPES,
  type StairType,
} from '@spacecraft/planner/engine';
import { LengthField } from '@spacecraft/planner/floorplan';
import { Button, FormField, Input } from '@spacecraft/shared/ui';
import { ROOF_NAMES, STAIR_NAMES } from './house-inspector';

export const SHAPE_NAMES: Record<RoomShape, string> = {
  rectangle: 'Rectangle',
  l: 'L-shaped',
  t: 'T-shaped',
  u: 'U-shaped',
  'cut-corner': 'With a cut corner',
  angled: 'Angled',
};

/** A room to add: its name, shape and size. */
export interface NewRoomChoice {
  readonly name: string;
  readonly shape: RoomShape;
  readonly widthMm: number;
  readonly lengthMm: number;
}

/**
 * Build in the house editor (PLAN sections 20.1, 20.5, 20.6): create a room (a shape and size, or the room wizard)
 * on the edited floor, add a stair up to the floor above, or cover the floor with a roof. A room's own walls, doors
 * and windows are changed by selecting them.
 */
@Component({
  selector: 'sc-house-build-panel',
  imports: [Button, FormField, Input, LengthField, LucidePlus, LucideWandSparkles],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host {
      display: grid;
      gap: var(--sc-space-5);
    }
    section {
      display: grid;
      gap: var(--sc-space-3);
    }
    h3 {
      margin: 0;
      font-size: var(--sc-text-base, 1rem);
    }
    .choices {
      display: flex;
      flex-wrap: wrap;
      gap: var(--sc-space-2);
    }
    .small {
      margin: 0;
      font-size: var(--sc-text-sm, 0.875rem);
    }
  `,
  template: `
    <section aria-labelledby="sc-house-build-room">
      <h3 id="sc-house-build-room">Create room</h3>
      <sc-form-field label="Name">
        <input
          scInput
          type="text"
          maxlength="100"
          [value]="name()"
          (input)="name.set(text($event))"
          data-testid="new-room-name"
        />
      </sc-form-field>
      <sc-form-field label="Shape">
        <select scInput [value]="shape()" (change)="shape.set($any(text($event)))">
          @for (s of shapes; track s) {
            <option [value]="s" [selected]="s === shape()">{{ shapeNames[s] }}</option>
          }
        </select>
      </sc-form-field>
      <sc-length-field
        label="Width (west to east)"
        [valueMm]="widthMm()"
        [units]="units()"
        [minMm]="1000"
        [maxMm]="30000"
        (committed)="widthMm.set($event)"
      />
      <sc-length-field
        label="Length (south to north)"
        [valueMm]="lengthMm()"
        [units]="units()"
        [minMm]="1000"
        [maxMm]="30000"
        (committed)="lengthMm.set($event)"
      />
      <div class="choices">
        <button scButton size="sm" type="button" (click)="create()" data-testid="add-room">
          <svg lucidePlus aria-hidden="true"></svg> Add room
        </button>
        <button scButton="secondary" size="sm" type="button" (click)="wizard.emit()">
          <svg lucideWandSparkles aria-hidden="true"></svg> Room wizard
        </button>
      </div>
      <p class="sc-muted small">
        The new room goes next to the selected room (or in the middle of the floor) and snaps against the
        outside of a wall, so the two share it. Drag it into place afterwards.
      </p>
    </section>

    <section aria-labelledby="sc-house-build-stairs">
      <h3 id="sc-house-build-stairs">Stairs</h3>
      @if (hasFloorAbove()) {
        <div class="choices">
          @for (t of stairTypes; track t) {
            <button scButton="secondary" size="sm" type="button" (click)="stair.emit(t)">
              {{ stairNames[t] }}
            </button>
          }
        </div>
        <p class="sc-muted small">A stair goes up to the floor above, inside the room it stands in.</p>
      } @else {
        <p class="sc-muted small">Add a floor above (in the floors bar) to put in a stair.</p>
      }
    </section>

    <section aria-labelledby="sc-house-build-roof">
      <h3 id="sc-house-build-roof">Roof</h3>
      <div class="choices">
        @for (t of roofTypes; track t) {
          <button scButton="secondary" size="sm" type="button" (click)="roof.emit(t)">
            {{ roofNames[t] }}
          </button>
        }
      </div>
      <p class="sc-muted small">
        Covers this floor's rooms, replacing its roof. Select a roof piece to change it.
      </p>
    </section>
  `,
})
export class HouseBuildPanel {
  readonly units = input<LengthUnits>('metric');
  readonly hasFloorAbove = input(false);

  readonly room = output<NewRoomChoice>();
  readonly wizard = output<void>();
  readonly stair = output<StairType>();
  readonly roof = output<RoofType>();

  protected readonly shapes = ROOM_SHAPES;
  protected readonly shapeNames = SHAPE_NAMES;
  protected readonly stairTypes = STAIR_TYPES;
  protected readonly stairNames = STAIR_NAMES;
  protected readonly roofTypes = ROOF_TYPES;
  protected readonly roofNames = ROOF_NAMES;

  protected readonly name = signal('New room');
  protected readonly shape = signal<RoomShape>('rectangle');
  protected readonly widthMm = signal(4000);
  protected readonly lengthMm = signal(3000);

  protected create(): void {
    this.room.emit({
      name: this.name().trim() || 'New room',
      shape: this.shape(),
      widthMm: this.widthMm(),
      lengthMm: this.lengthMm(),
    });
  }

  protected text(event: Event): string {
    return (event.target as HTMLInputElement | HTMLSelectElement).value;
  }
}
