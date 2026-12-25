import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnDestroy,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import {
  GEOMETRY_LIMITS,
  type LengthUnits,
  type OpeningType,
  TRACE_LIMITS,
  WIZARD_ROOM_NAMES,
  formatLength,
} from '@spacecraft/planner/engine';
import type { RoomResponse } from '@spacecraft/shared/models';
import { LengthField } from './length-field';
import { PlanTraceStore } from './plan-trace.store';
import { PlanTracer } from './plan-tracer';

const OPENING_LABELS: Readonly<Record<OpeningType, string>> = {
  door: 'Door',
  window: 'Window',
  passage: 'Opening',
};

/**
 * Tracing a floor plan, start to finish (PLAN 19.3, 19.4): set the scale on a length the plan shows, turn the plan
 * if needed, click round each room, add doors and windows, check names and wall lengths, then create every room at
 * once. The work is saved as a draft as it goes. Shared by the web and Android pages, which do the upload first.
 */
@Component({
  selector: 'sc-plan-trace-editor',
  imports: [LengthField, PlanTracer],
  providers: [PlanTraceStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(window:beforeunload)': 'onBeforeUnload($event)',
  },
  styles: `
    :host {
      display: grid;
      grid-template-columns: minmax(0, 1fr) 22rem;
      gap: var(--sc-space-4);
      min-height: 70vh;
    }
    /* A height of its own: stretched to the panel's, the plan would move under the pointer as the panel changes. */
    sc-plan-tracer {
      position: sticky;
      top: calc(var(--sc-header-height, 0px) + var(--sc-space-4));
      align-self: start;
      height: min(80vh, 100vh - var(--sc-header-height, 0px) - 2 * var(--sc-space-4));
    }
    aside {
      display: flex;
      flex-direction: column;
      gap: var(--sc-space-4);
      min-width: 0;
    }
    section {
      display: grid;
      gap: var(--sc-space-2);
      padding: var(--sc-space-3);
      border: 1px solid var(--sc-color-border);
      border-radius: var(--sc-radius-md);
      background: var(--sc-color-surface);
    }
    h2 {
      margin: 0;
      font-size: 1rem;
      font-family: var(--sc-font-sans);
      font-weight: 600;
    }
    h3 {
      margin: 0;
      font-size: 0.9rem;
      font-weight: 600;
    }
    p {
      margin: 0;
    }
    .row {
      display: flex;
      flex-wrap: wrap;
      gap: var(--sc-space-2);
      align-items: center;
    }
    button {
      min-height: 2.75rem;
      padding: 0 var(--sc-space-3);
      border: 1px solid var(--sc-color-border);
      border-radius: var(--sc-radius-md);
      background: var(--sc-color-surface);
      color: var(--sc-color-text);
      font: inherit;
      cursor: pointer;
    }
    button.primary {
      border-color: var(--sc-color-accent-strong);
      background: var(--sc-color-accent-strong);
      color: var(--sc-color-on-accent, #fff);
    }
    button[aria-pressed='true'] {
      border-color: var(--sc-color-accent-strong);
      box-shadow: inset 0 0 0 1px var(--sc-color-accent-strong);
    }
    button:disabled {
      opacity: 0.55;
      cursor: not-allowed;
    }
    button:focus-visible,
    input:focus-visible,
    select:focus-visible {
      outline: 2px solid var(--sc-color-accent-strong);
      outline-offset: 2px;
    }
    input[type='text'],
    input[type='number'],
    select {
      min-height: 2.75rem;
      padding: 0 var(--sc-space-2);
      border: 1px solid var(--sc-color-border);
      border-radius: var(--sc-radius-sm, 6px);
      background: var(--sc-color-bg, #fff);
      color: var(--sc-color-text);
      font: inherit;
    }
    label {
      display: grid;
      gap: var(--sc-space-1);
      font-size: 0.875rem;
    }
    ol.rooms {
      display: grid;
      gap: var(--sc-space-2);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    ol.rooms > li {
      display: grid;
      gap: var(--sc-space-2);
      padding: var(--sc-space-2);
      border: 1px solid var(--sc-color-border);
      border-radius: var(--sc-radius-sm, 6px);
    }
    ol.rooms > li.selected {
      border-color: var(--sc-color-accent-strong);
    }
    ol.rooms > li.suggested {
      border-style: dashed;
    }
    .badge {
      justify-self: start;
      padding: 0 var(--sc-space-2);
      border: 1px solid var(--sc-color-accent-strong);
      border-radius: 999px;
      color: var(--sc-color-accent-strong);
      font-size: 0.8rem;
      font-weight: 600;
    }
    .find {
      display: grid;
      gap: var(--sc-space-1);
      padding-top: var(--sc-space-2);
      border-top: 1px solid var(--sc-color-border);
    }
    .walls {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: var(--sc-space-2);
    }
    .problem {
      color: var(--sc-color-danger, #b3261e);
      font-size: 0.875rem;
    }
    .status {
      font-size: 0.875rem;
      color: var(--sc-color-text-muted);
    }
    .error {
      padding: var(--sc-space-2);
      border-radius: var(--sc-radius-sm, 6px);
      background: color-mix(in srgb, var(--sc-color-danger, #b3261e) 10%, transparent);
      color: var(--sc-color-danger, #b3261e);
    }
    @media (max-width: 900px) {
      :host {
        grid-template-columns: 1fr;
      }
      sc-plan-tracer {
        position: relative;
        top: auto;
        height: 55vh;
      }
    }
  `,
  template: `
    <sc-plan-tracer [units]="units()" />
    <aside aria-label="Tracing">
      @if (store.error(); as error) {
        <p class="error" role="alert">{{ error }}</p>
      }

      <section aria-labelledby="trace-scale">
        <h2 id="trace-scale">1. Scale</h2>
        @if (store.mode() === 'scale') {
          <p>
            Drag the ends of the orange line onto two points of the plan whose distance you know, such as both
            ends of a wall with a dimension written on it. Then type that length.
          </p>
          <sc-length-field
            label="Length of the line"
            [valueMm]="store.scale()?.lengthMm ?? null"
            [units]="units()"
            [minMm]="minScaleMm"
            [maxMm]="maxScaleMm"
            (committed)="setScaleLength($event)"
          />
          @if (scaleProblem()) {
            <p class="problem">{{ scaleProblem() }}</p>
          }
          <div class="row">
            <button type="button" (click)="store.turn(-90)" aria-label="Turn the plan left">
              ⟲ Turn left
            </button>
            <button type="button" (click)="store.turn(90)" aria-label="Turn the plan right">
              ⟳ Turn right
            </button>
          </div>
          <button type="button" class="primary" [disabled]="!store.frame()" (click)="startTracing()">
            Scale is right: trace rooms
          </button>
          @if (!store.frame()) {
            <p class="status">
              Once the scale is set you can trace rooms, or let Find rooms suggest them: it needs the scale to
              know how long things are.
            </p>
          }
        } @else {
          <p class="status">
            {{
              store.scale()
                ? 'The orange line is ' + length(store.scale()!.lengthMm) + '.'
                : 'No scale set yet.'
            }}
          </p>
          <button type="button" (click)="store.mode.set('scale')">Change the scale or turn the plan</button>
        }
      </section>

      @if (store.frame()) {
        <section aria-labelledby="trace-rooms">
          <h2 id="trace-rooms">2. Rooms</h2>
          @if (store.mode() === 'trace') {
            <p>
              Click each inside corner of the room in turn. Clicks snap to right angles and to corners you
              have already traced. Click the first corner again to finish.
            </p>
            <p class="status" role="status">
              {{ store.outline().length }} {{ store.outline().length === 1 ? 'corner' : 'corners' }} placed.
            </p>
            <div class="row">
              <button
                type="button"
                [disabled]="store.outline().length === 0"
                (click)="store.removeLastOutlinePoint()"
              >
                Undo corner
              </button>
              <button type="button" (click)="stopTracing()">Stop tracing</button>
            </div>
          } @else {
            <div class="row">
              <button
                type="button"
                class="primary"
                [disabled]="store.draft().rooms.length >= maxRooms"
                (click)="startTracing()"
              >
                Trace a room
              </button>
              <button
                type="button"
                [attr.aria-pressed]="store.mode() === 'opening'"
                [disabled]="store.draft().rooms.length === 0"
                (click)="toggleOpenings()"
              >
                Doors and windows
              </button>
            </div>
            <div class="find">
              <div class="row">
                <button type="button" [disabled]="store.finding()" (click)="findRooms()">
                  {{ store.finding() ? 'Finding rooms…' : 'Find rooms' }}
                </button>
                @if (store.canUndoFind()) {
                  <button type="button" (click)="store.undoFind()">Undo Find rooms</button>
                }
              </div>
              <p class="status">Our own server reads the plan. It isn't sent anywhere else.</p>
              <p class="status" role="status">{{ store.findMessage() }}</p>
              @if (store.unchecked().length > 0) {
                <div class="row">
                  <button type="button" (click)="store.keepAllSuggestions()">
                    Keep all {{ store.unchecked().length }}
                  </button>
                  <button type="button" (click)="store.removeSuggestions()">Remove suggestions</button>
                </div>
              }
            </div>
          }
          @if (store.mode() === 'opening') {
            <fieldset class="row">
              <legend class="sc-visually-hidden">What to add</legend>
              @for (type of openingTypes; track type) {
                <label class="row">
                  <input
                    type="radio"
                    name="opening-type"
                    [value]="type"
                    [checked]="store.openingType() === type"
                    (change)="store.openingType.set(type)"
                  />
                  {{ openingLabels[type] }}
                </label>
              }
            </fieldset>
            <p class="status">
              Click a wall where the plan shows one. Drag the white dots to match its width.
            </p>
          }

          @if (store.rooms().length === 0) {
            <p class="status">No rooms traced yet.</p>
          } @else {
            <datalist id="sc-trace-room-names">
              @for (name of roomNames; track name) {
                <option [value]="name"></option>
              }
            </datalist>
            <ol class="rooms">
              @for (view of store.rooms(); track view.room.id) {
                <li
                  [class.selected]="view.room.id === store.selectedRoomId()"
                  [class.suggested]="view.room.suggested"
                >
                  @if (view.room.suggested) {
                    <span class="badge">Suggested</span>
                  }
                  <label>
                    Name
                    <input
                      type="text"
                      list="sc-trace-room-names"
                      [value]="view.room.name"
                      [attr.maxlength]="maxName"
                      (change)="rename(view.room.id, $event)"
                      (focus)="store.selectedRoomId.set(view.room.id)"
                    />
                  </label>
                  <p class="status">
                    {{ length(view.widthMm) }} × {{ length(view.depthMm) }},
                    {{ view.wallLengths.length }} walls
                  </p>
                  @for (problem of view.problems; track problem) {
                    <p class="problem">{{ problem }}</p>
                  }
                  @if (view.room.id === store.selectedRoomId()) {
                    @if (view.problems.length === 0) {
                      <h3>Wall lengths</h3>
                      <div class="walls">
                        @for (wall of view.wallLengths; track $index; let i = $index) {
                          <sc-length-field
                            [label]="'Wall ' + (i + 1)"
                            [valueMm]="wall"
                            [units]="units()"
                            [minMm]="minWallMm"
                            (committed)="setWall(view.room.id, i, $event)"
                          />
                        }
                      </div>
                      @if (wallProblem()) {
                        <p class="problem" role="alert">{{ wallProblem() }}</p>
                      }
                    }
                    @if (view.room.openings.length > 0) {
                      <h3>Doors and windows</h3>
                      <ul class="rooms">
                        @for (o of view.room.openings; track $index; let i = $index) {
                          <li class="row">
                            <select
                              [attr.aria-label]="'Type of opening ' + (i + 1)"
                              (change)="retype(view.room.id, i, $event)"
                            >
                              @for (type of openingTypes; track type) {
                                <option [value]="type" [selected]="o.type === type">
                                  {{ openingLabels[type] }}
                                </option>
                              }
                            </select>
                            <span class="status">
                              wall {{ o.wallIndex + 1 }},
                              {{ length((o.to - o.from) * (view.wallLengths[o.wallIndex] ?? 0)) }}
                            </span>
                            <button
                              type="button"
                              [attr.aria-label]="
                                'Remove ' + openingLabels[o.type].toLowerCase() + ' ' + (i + 1)
                              "
                              (click)="store.deleteOpening(view.room.id, i)"
                            >
                              Remove
                            </button>
                          </li>
                        }
                      </ul>
                    }
                  }
                  <div class="row">
                    @if (view.room.suggested) {
                      <button
                        type="button"
                        [attr.aria-label]="'Keep ' + view.room.name"
                        (click)="store.keepSuggestion(view.room.id)"
                      >
                        Keep
                      </button>
                    }
                    @if (view.room.id !== store.selectedRoomId()) {
                      <button type="button" (click)="select(view.room.id)">Edit</button>
                    }
                    <button type="button" (click)="store.deleteRoom(view.room.id)">Delete room</button>
                  </div>
                </li>
              }
            </ol>
          }
        </section>

        <section aria-labelledby="trace-create">
          <h2 id="trace-create">3. Create the rooms</h2>
          <label>
            Floor
            <select [value]="store.floorLevel()" (change)="setFloor($event)">
              @for (level of floors; track level) {
                <option [value]="level" [selected]="store.floorLevel() === level">
                  {{ floorName(level) }}
                </option>
              }
            </select>
          </label>
          <sc-length-field
            label="Ceiling height"
            [valueMm]="store.ceilingMm()"
            [units]="units()"
            [minMm]="minCeilingMm"
            [maxMm]="maxCeilingMm"
            (committed)="store.ceilingMm.set($event)"
          />
          <label>
            Units
            <select (change)="setUnits($event)">
              <option value="metric" [selected]="units() === 'metric'">Metres</option>
              <option value="imperial" [selected]="units() === 'imperial'">Feet and inches</option>
            </select>
          </label>
          @if (store.createBlocked(); as blocked) {
            <p class="status">{{ blocked }}</p>
          }
          <button type="button" class="primary" [disabled]="!store.canCreate()" (click)="create()">
            {{
              store.creating()
                ? 'Creating…'
                : 'Create ' + store.rooms().length + (store.rooms().length === 1 ? ' room' : ' rooms')
            }}
          </button>
          <p class="status" role="status">{{ saveText() }}</p>
        </section>
      }
    </aside>
  `,
})
export class PlanTraceEditor implements OnDestroy {
  protected readonly store = inject(PlanTraceStore);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly planId = input.required<string>();
  /** Asks for the photo notice consent Find rooms needs (the page owns the dialog); resolves true once given. */
  readonly askConsent = input<(() => Promise<boolean>) | null>(null);
  readonly created = output<RoomResponse[]>();

  protected readonly units = signal<LengthUnits>('metric');
  protected readonly scaleProblem = signal<string | null>(null);
  protected readonly wallProblem = signal<string | null>(null);

  protected readonly openingTypes: readonly OpeningType[] = ['door', 'window', 'passage'];
  protected readonly openingLabels = OPENING_LABELS;
  protected readonly maxRooms = TRACE_LIMITS.maxRooms;
  protected readonly maxName = TRACE_LIMITS.maxNameLength;
  protected readonly minScaleMm = TRACE_LIMITS.minScaleLengthMm;
  protected readonly maxScaleMm = TRACE_LIMITS.maxScaleLengthMm;
  protected readonly minWallMm = GEOMETRY_LIMITS.minWallLengthMm;
  protected readonly minCeilingMm = GEOMETRY_LIMITS.minCeilingHeightMm;
  protected readonly maxCeilingMm = GEOMETRY_LIMITS.maxCeilingHeightMm;
  protected readonly floors = [-1, 0, 1, 2, 3, 4, 5];
  /** Suggested as each traced room's name (any name can be typed). */
  protected readonly roomNames = Object.values(WIZARD_ROOM_NAMES);

  protected readonly saveText = computed(() => {
    switch (this.store.saveState()) {
      case 'saving':
        return 'Saving your tracing…';
      case 'unsaved':
        return 'Changes not saved yet.';
      case 'error':
        return 'Your tracing could not be saved.';
      case 'conflict':
        return 'Not saved: changed elsewhere.';
      default:
        return 'Your tracing is saved as you go.';
    }
  });

  constructor() {
    effect(() => {
      const id = this.planId();
      untracked(() => void this.store.load(id));
    });
  }

  ngOnDestroy(): void {
    void this.store.flush();
    this.store.dispose();
  }

  /**
   * A reload or a closed tab runs no destroy hooks, so edits from the last second would be lost: start saving now
   * and ask the browser to warn, as the other editors do.
   */
  protected onBeforeUnload(event: BeforeUnloadEvent): void {
    const state = this.store.saveState();
    if (state === 'unsaved' || state === 'saving') {
      void this.store.flush();
      event.preventDefault();
    }
  }

  /** Saves anything waiting; the page calls it before leaving. */
  flush(): Promise<void> {
    return this.store.flush();
  }

  /** Something in the tracing isn't on the server: not saved yet, or a save that failed. */
  hasUnsavedChanges(): boolean {
    return this.store.saveState() !== 'saved';
  }

  protected length(mm: number): string {
    return formatLength(mm, this.units());
  }

  protected floorName(level: number): string {
    return level === 0 ? 'Ground floor' : level < 0 ? 'Basement' : `Floor ${level}`;
  }

  protected setScaleLength(mm: number): void {
    this.scaleProblem.set(
      this.store.setScaleLength(mm)
        ? null
        : `Use a line at least ${TRACE_LIMITS.minScaleLinePx} pixels long on the plan, and a length between ${this.length(TRACE_LIMITS.minScaleLengthMm)} and ${this.length(TRACE_LIMITS.maxScaleLengthMm)}.`,
    );
  }

  protected startTracing(): void {
    this.store.startTracing();
    // On a phone the plan sits above this panel: bring it back into view for the first click.
    this.host.nativeElement.querySelector('sc-plan-tracer')?.scrollIntoView?.({ block: 'nearest' });
  }

  protected stopTracing(): void {
    this.store.cancelOutline();
    this.store.mode.set('select');
  }

  protected toggleOpenings(): void {
    this.store.mode.set(this.store.mode() === 'opening' ? 'select' : 'opening');
  }

  protected select(id: string): void {
    this.store.selectedRoomId.set(id);
    this.wallProblem.set(null);
  }

  protected rename(id: string, event: Event): void {
    const name = (event.target as HTMLInputElement).value.trim();
    if (name) this.store.renameRoom(id, name);
  }

  protected setWall(id: string, index: number, mm: number): void {
    this.wallProblem.set(
      this.store.setWallLength(id, index, mm)
        ? null
        : 'That length doesn’t fit: the room would cross itself or leave the plan. Try a different length.',
    );
  }

  protected retype(id: string, index: number, event: Event): void {
    this.store.updateOpening(id, index, { type: (event.target as HTMLSelectElement).value as OpeningType });
  }

  protected setFloor(event: Event): void {
    this.store.setFloorLevel(Number((event.target as HTMLSelectElement).value));
  }

  protected setUnits(event: Event): void {
    this.units.set((event.target as HTMLSelectElement).value as LengthUnits);
  }

  /** Find rooms; when the server wants consent to the current photo notice first, asks once and tries again. */
  protected async findRooms(): Promise<void> {
    if ((await this.store.findRooms()) !== 'consent') return;
    const ask = this.askConsent();
    if (ask && (await ask())) {
      if ((await this.store.findRooms()) !== 'consent') return;
    }
    this.store.error.set('Find rooms needs your agreement to the photo privacy notice first.');
  }

  protected async create(): Promise<void> {
    const rooms = await this.store.createRooms();
    if (rooms) this.created.emit(rooms);
  }
}
