import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import {
  LucideBox,
  LucideDownload,
  LucideFootprints,
  LucideMap,
  LucideMoon,
  LucideRedo2,
  LucideSave,
  LucideSun,
  LucideUndo2,
  LucideX,
} from '@lucide/angular';
import { formatLength, type LengthUnits } from '@spacecraft/planner/engine';
import { ProjectsApi } from '@spacecraft/projects/state';
import type { SceneDimensions, WallFinish } from '@spacecraft/shared/models';
import { Alert, Button } from '@spacecraft/shared/ui';
import { CataloguePanel } from './catalogue-panel';
import { DesignPlanView } from './design-plan-view';
import { DesignPlannerStore } from './design-planner.store';
import { type MeasureEvent } from './design-plan-view';
import { DesignView3d, type DragEvent3d, type RotateEvent3d, type WallMoveEvent } from './design-view-3d';
import { FinishesPanel } from './finishes-panel';
import { exportFileName, IMAGE_SAVER, shouldCaptureThumbnail } from './image-export';
import { ItemInspector } from './item-inspector';
import { RoomPanel } from './room-panel';
import type { FlushesChanges } from './unsaved-design.guard';

export type PlannerViewMode = 'orbit' | 'walk' | 'plan';
type ToolTab = 'furniture' | 'paint' | 'floor' | 'ceiling' | 'room';

const TOOL_TABS: readonly { readonly id: ToolTab; readonly label: string }[] = [
  { id: 'furniture', label: 'Furniture' },
  { id: 'paint', label: 'Paint' },
  { id: 'floor', label: 'Floor' },
  { id: 'ceiling', label: 'Ceiling' },
  { id: 'room', label: 'Room' },
];

const NARROW_QUERY = '(max-width: 1099px)';
const NUDGE_MM = 10;
const NUDGE_FAR_MM = 100;

/**
 * The planner (CLAUDE.md section 5, PLAN section 7): the design in 3D (orbit or walkthrough) or as a plan, a
 * tools panel with the furniture catalogue, paint, flooring and ceiling, and the selected item's properties. Edits
 * are undoable and saved automatically. On wide screens the panels sit either side of the canvas; on phones the
 * tools are a bottom sheet over it. The host page provides {@link DesignPlannerStore} and sets `designId`.
 */
@Component({
  selector: 'sc-design-planner',
  imports: [
    Alert,
    Button,
    CataloguePanel,
    DesignPlanView,
    DesignView3d,
    FinishesPanel,
    ItemInspector,
    RoomPanel,
    LucideBox,
    LucideDownload,
    LucideFootprints,
    LucideMap,
    LucideMoon,
    LucideRedo2,
    LucideSave,
    LucideSun,
    LucideUndo2,
    LucideX,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './design-planner.scss',
  host: {
    '(document:keydown)': 'onKey($event)',
    '(window:beforeunload)': 'onBeforeUnload($event)',
  },
  template: `
    @if (store.scene(); as scene) {
      @if (store.room(); as room) {
        <div class="toolbar" role="toolbar" aria-label="Planner tools">
          <div class="toolbar__group">
            <button
              scButton="ghost"
              size="sm"
              type="button"
              aria-label="Undo"
              title="Undo (Ctrl+Z)"
              [disabled]="!store.canUndo()"
              (click)="store.undo()"
            >
              <svg lucideUndo2 aria-hidden="true"></svg>
            </button>
            <button
              scButton="ghost"
              size="sm"
              type="button"
              aria-label="Redo"
              title="Redo (Ctrl+Shift+Z)"
              [disabled]="!store.canRedo()"
              (click)="store.redo()"
            >
              <svg lucideRedo2 aria-hidden="true"></svg>
            </button>
          </div>

          <div class="toolbar__group" role="radiogroup" aria-label="View">
            <button
              class="segment"
              type="button"
              role="radio"
              [attr.aria-checked]="view() === 'orbit'"
              (click)="view.set('orbit')"
            >
              <svg lucideBox aria-hidden="true"></svg> 3D
            </button>
            <button
              class="segment"
              type="button"
              role="radio"
              [attr.aria-checked]="view() === 'walk'"
              (click)="view.set('walk')"
            >
              <svg lucideFootprints aria-hidden="true"></svg> Walk
            </button>
            <button
              class="segment"
              type="button"
              role="radio"
              [attr.aria-checked]="view() === 'plan'"
              (click)="view.set('plan')"
            >
              <svg lucideMap aria-hidden="true"></svg> Plan
            </button>
          </div>

          <button
            scButton="ghost"
            size="sm"
            type="button"
            [attr.aria-pressed]="scene.lighting.mode === 'evening'"
            [title]="scene.lighting.mode === 'evening' ? 'Switch to daylight' : 'Switch to evening light'"
            (click)="store.setLighting(scene.lighting.mode === 'evening' ? 'day' : 'evening')"
          >
            @if (scene.lighting.mode === 'evening') {
              <svg lucideMoon aria-hidden="true"></svg> Evening
            } @else {
              <svg lucideSun aria-hidden="true"></svg> Day
            }
          </button>

          <button
            scButton="ghost"
            size="sm"
            type="button"
            title="Save the current view as an image"
            [disabled]="exporting()"
            (click)="exportView()"
          >
            <svg lucideDownload aria-hidden="true"></svg> Export image
          </button>

          <label class="select-label">
            <span class="sc-visually-hidden">Units</span>
            <select class="toolbar__select" [value]="store.units()" (change)="onUnits($event)">
              <option value="metric">Metric (m)</option>
              <option value="imperial">Imperial (ft, in)</option>
            </select>
          </label>

          <div class="toolbar__save">
            <span class="save-state sc-muted" aria-live="polite" data-testid="save-state">{{
              saveState()
            }}</span>
            <button
              scButton
              size="sm"
              type="button"
              title="Save (Ctrl+S)"
              [disabled]="!store.dirty() || store.saving() || store.conflict() || store.problems().length > 0"
              (click)="store.save()"
            >
              <svg lucideSave aria-hidden="true"></svg> Save
            </button>
          </div>
        </div>

        @if (store.conflict()) {
          <sc-alert tone="info">
            This design was saved on another device since you opened it.
            <span class="alert-actions">
              <button scButton="secondary" size="sm" type="button" (click)="store.discardAndReload()">
                Load their version
              </button>
              <button scButton="ghost" size="sm" type="button" (click)="store.overwrite()">Keep mine</button>
            </span>
          </sc-alert>
        }
        @if (store.error(); as error) {
          <sc-alert tone="danger">{{ error }}</sc-alert>
        }

        <div
          class="workspace"
          [class.workspace--narrow]="narrow()"
          [class.workspace--selected]="!!store.selectedItem()"
        >
          <aside
            class="tools"
            aria-label="Furniture and finishes"
            [class.tools--open]="sheetOpen()"
            [hidden]="narrow() && !!store.selectedItem()"
          >
            <div class="tools__head">
              <div class="tabs" role="tablist" aria-label="Tools">
                @for (t of toolTabs; track t.id) {
                  <button
                    class="tab"
                    type="button"
                    role="tab"
                    [id]="'sc-tool-tab-' + t.id"
                    [attr.aria-controls]="panelShown() ? 'sc-tool-panel' : null"
                    [attr.aria-selected]="tab() === t.id"
                    [attr.tabindex]="tab() === t.id ? 0 : -1"
                    (click)="openTab(t.id)"
                    (keydown)="onTabKey($event)"
                  >
                    {{ t.label }}
                  </button>
                }
              </div>
              @if (narrow()) {
                <button
                  scButton="ghost"
                  size="sm"
                  type="button"
                  [attr.aria-expanded]="sheetOpen()"
                  [attr.aria-controls]="panelShown() ? 'sc-tool-panel' : null"
                  (click)="sheetOpen.set(!sheetOpen())"
                >
                  {{ sheetOpen() ? 'Hide' : 'Show' }}
                </button>
              }
            </div>
            @if (panelShown()) {
              <div
                id="sc-tool-panel"
                class="tools__panel"
                role="tabpanel"
                [attr.aria-labelledby]="'sc-tool-tab-' + tab()"
              >
                @if (tab() === 'room') {
                  <sc-room-panel
                    [geometry]="store.geometry() ?? room.geometry"
                    [units]="store.units()"
                    [measuring]="measuring()"
                    [measureCount]="scene.measures?.length ?? 0"
                    [outsideCount]="store.outsideIds().size"
                    [duplicateCount]="duplicateCount()"
                    (resized)="resizeRoom($event.axis, $event.sizeMm)"
                    (measuringChange)="setMeasuring($event)"
                    (moveInside)="moveInside()"
                    (tidy)="tidy()"
                  />
                } @else if (tab() === 'furniture') {
                  <sc-catalogue-panel
                    [items]="store.catalogue()"
                    [units]="store.units()"
                    [resolveUrl]="resolveMedia"
                    (added)="addItem($event)"
                  />
                } @else {
                  <sc-finishes-panel
                    [tab]="tab() === 'paint' ? 'paint' : tab() === 'floor' ? 'floor' : 'ceiling'"
                    [scene]="scene"
                    [walls]="walls()"
                    [photoWalls]="photoWalls()"
                    [recent]="store.recentColours()"
                    (painted)="paint($event.wallId, $event.finish)"
                    (floorChanged)="store.setFloor($event.materialId, $event.rotationDeg)"
                    (ceilingChanged)="store.setCeiling($event)"
                  />
                }
              </div>
            }
          </aside>

          <div class="canvas">
            @if (view() === 'plan') {
              <sc-design-plan-view
                class="stage"
                [geometry]="store.geometry() ?? room.geometry"
                [roomEditing]="tab() === 'room'"
                [measuring]="measuring()"
                [scene]="scene"
                [catalogue]="store.catalogueById()"
                [selectedId]="store.selectedId()"
                [warnedIds]="store.warnedIds()"
                [units]="store.units()"
                (selected)="store.select($event)"
                (dragged)="onDrag($event)"
                (rotated)="onRotate($event)"
                (dropped)="onDrop($event)"
                (wallMoved)="onWall($event)"
                (measured)="onMeasure($event)"
                (measureRemoved)="removeMeasure($event)"
              />
            } @else {
              <sc-design-view-3d
                class="stage"
                [geometry]="store.geometry() ?? room.geometry"
                [roomEditing]="tab() === 'room'"
                [scene]="scene"
                [catalogue]="store.catalogueById()"
                [selectedId]="store.selectedId()"
                [warnedIds]="store.warnedIds()"
                [textureUrls]="textureUrls()"
                [mode]="view() === 'walk' ? 'walk' : 'orbit'"
                [resolveUrl]="resolveMedia"
                (selected)="store.select($event)"
                (dragged)="onDrag($event)"
                (rotated)="onRotate($event)"
                (dropped)="onDrop($event)"
                (wallMoved)="onWall($event)"
              />
            }
            @if (store.notice(); as notice) {
              <div class="notice" role="status">
                <p>{{ notice }}</p>
                <button
                  scButton="ghost"
                  size="sm"
                  type="button"
                  aria-label="Dismiss this message"
                  (click)="store.dismissNotice()"
                >
                  <svg lucideX aria-hidden="true"></svg>
                </button>
              </div>
            }
            @if (store.warnings().length > 0) {
              <p class="badge" role="status">
                {{ store.warnings().length }} layout
                {{ store.warnings().length === 1 ? 'warning' : 'warnings' }}: items outlined in red overlap or
                stick out of the room.
              </p>
            }
            @if (store.problems().length > 0) {
              <div class="problems" role="status">
                <p class="problems__title">This design can't be saved yet:</p>
                <ul>
                  @for (p of store.problems().slice(0, 3); track $index) {
                    <li>{{ p }}</li>
                  }
                </ul>
              </div>
            }
          </div>

          @if (store.selectedItem(); as item) {
            <aside class="inspector" aria-label="Selected item">
              <button
                class="inspector__close"
                scButton="ghost"
                size="sm"
                type="button"
                aria-label="Close item properties"
                title="Deselect (Esc)"
                (click)="store.select(null)"
              >
                <svg lucideX aria-hidden="true"></svg>
              </button>
              <sc-item-inspector
                [item]="item"
                [catalogue]="store.catalogueById().get(item.catalogueItemId) ?? null"
                [units]="store.units()"
                [warning]="selectedWarning()"
                [choices]="store.catalogue()"
                (variant)="store.setVariant(item.id, $event)"
                (renamed)="store.setLabel(item.id, $event)"
                (replaced)="replace(item.id, $event)"
                (resized)="resize(item.id, $event)"
                (resetSize)="store.resetSize(item.id)"
                (rotateBy)="store.rotateBy(item.id, $event)"
                (rotation)="store.setRotation(item.id, $event)"
                (elevation)="store.setElevation(item.id, $event)"
                (lockToggled)="store.toggleLock(item.id)"
                (duplicated)="duplicate(item.id)"
                (removed)="remove(item.id)"
              />
            </aside>
          }
        </div>
        <p class="sc-visually-hidden" aria-live="polite">{{ announcement() }}</p>
      }
    } @else if (store.loading()) {
      <p class="sc-muted loading">Loading the design…</p>
    }
  `,
})
export class DesignPlanner implements FlushesChanges {
  readonly designId = input.required<string>();

  protected readonly store = inject(DesignPlannerStore);
  private readonly api = inject(ProjectsApi);
  protected readonly toolTabs = TOOL_TABS;
  protected readonly view = signal<PlannerViewMode>('orbit');
  protected readonly tab = signal<ToolTab>('furniture');
  protected readonly sheetOpen = signal(false);
  protected readonly narrow = signal(false);
  protected readonly announcement = signal('');
  protected readonly exporting = signal(false);
  /** The tools panel is in the page (always on wide screens; on phones while the sheet is open). */
  protected readonly panelShown = computed(() => !this.narrow() || this.sheetOpen());
  /** The plan's dimension-line tool (Room tab). */
  protected readonly measuring = signal(false);
  protected readonly duplicateCount = computed(() =>
    this.store.duplicates().reduce((sum, group) => sum + group.length - 1, 0),
  );
  private readonly view3d = viewChild(DesignView3d);
  private readonly planView = viewChild(DesignPlanView);
  private readonly saver = inject(IMAGE_SAVER);
  /** The last thumbnail upload: when, and the save it shows. */
  private lastCapture: { at: number; savedAt: number | null } | null = null;
  private capturing: Promise<void> | null = null;

  protected readonly resolveMedia = (path: string): string | null => this.api.mediaUrl(path);

  protected readonly walls = computed(() =>
    (this.store.geometry()?.walls ?? []).map((w, i) => ({ id: w.id, label: `Wall ${i + 1}` })),
  );

  protected readonly photoWalls = computed(() => {
    const walls = new Set(this.walls().map((w) => w.id));
    return new Set(
      this.store
        .textures()
        .map((t) => t.wallId)
        .filter((id) => walls.has(id)),
    );
  });

  protected readonly textureUrls = computed(() => {
    const walls = this.photoWalls();
    const urls = new Map<string, string>();
    for (const t of this.store.textures()) {
      const url = this.api.mediaUrl(t.url);
      if (url && walls.has(t.wallId)) urls.set(t.wallId, url);
    }
    return urls;
  });

  protected readonly selectedWarning = computed(() => {
    const id = this.store.selectedId();
    if (!id) return null;
    const names = this.store.catalogueById();
    const scene = this.store.scene();
    const nameOf = (itemId: string) => {
      const item = scene?.items.find((i) => i.id === itemId);
      return (item && names.get(item.catalogueItemId)?.name.toLowerCase()) ?? 'another item';
    };
    const parts: string[] = [];
    for (const w of this.store.warnings()) {
      if (w.kind === 'outside' && w.itemId === id) parts.unshift('Part of it is outside the walls.');
      if (w.kind === 'overlap' && w.itemIds.includes(id)) {
        parts.push(`It overlaps the ${nameOf(w.itemIds[0] === id ? w.itemIds[1] : w.itemIds[0])}.`);
      }
    }
    return parts.length > 0 ? parts.join(' ') : null;
  });

  protected readonly saveState = computed(() => {
    const s = this.store;
    if (s.conflict()) return 'Not saved: changed on another device';
    if (s.saving()) return 'Saving…';
    if (s.dirty() && s.problems().length > 0) return 'Not saved: see below';
    if (s.dirty() && s.error()) return 'Not saved';
    if (s.dirty()) return 'Unsaved changes';
    return s.lastSavedAt() ? 'Saved' : 'All changes saved';
  });

  constructor() {
    effect(() => {
      const id = this.designId();
      untracked(() => {
        this.lastCapture = null;
        void this.store.load(id);
      });
    });

    // After a save, once every model shows, the design's thumbnail is refreshed (at most every 30 s).
    effect(() => {
      this.store.lastSavedAt();
      const ready = this.view3d()?.modelsReady() ?? false;
      if (ready) untracked(() => void this.captureThumbnail(false));
    });

    const query = globalThis.matchMedia?.(NARROW_QUERY);
    if (query) {
      this.narrow.set(query.matches);
      const listener = (e: MediaQueryListEvent) => this.narrow.set(e.matches);
      query.addEventListener('change', listener);
      inject(DestroyRef).onDestroy(() => query.removeEventListener('change', listener));
    }
  }

  /** For the route guard: saves pending edits before leaving, and refreshes the thumbnail if a save needs it. */
  async flush(): Promise<boolean> {
    const saved = await this.store.flush();
    // The render is taken now, while the view exists; the upload may finish after the page has gone.
    void this.captureThumbnail(true);
    return saved;
  }

  /**
   * Renders the design from the default corner view and stores it as its thumbnail (the room's cover). Best
   * effort: a failed upload is retried with a later save, and never interrupts planning.
   */
  private captureThumbnail(leaving: boolean): Promise<void> {
    if (this.capturing) return this.capturing;
    const design = this.store.design();
    const savedAt = this.store.lastSavedAt();
    const view = this.view3d();
    if (
      !design ||
      !view?.modelsReady() ||
      !shouldCaptureThumbnail(savedAt, this.lastCapture, Date.now(), leaving)
    ) {
      return Promise.resolve();
    }
    const render = view.renderThumbnail();
    if (!render) return Promise.resolve();
    this.lastCapture = { at: Date.now(), savedAt };
    this.capturing = render
      .then((image) => this.api.uploadDesignThumbnail(design.id, image))
      .then(
        () => undefined,
        () => {
          // Try again after the next save.
          this.lastCapture = null;
        },
      )
      .finally(() => (this.capturing = null));
    return this.capturing;
  }

  /** Saves what is on screen (3D or plan) as a PNG: a download on the web, the share sheet on Android. */
  protected async exportView(): Promise<void> {
    const render = this.view() === 'plan' ? this.planView()?.exportImage(2) : this.view3d()?.exportImage(2);
    if (!render) return;
    this.exporting.set(true);
    try {
      const image = await render;
      const name = exportFileName([
        this.store.room()?.name,
        this.store.design()?.name,
        this.view() === 'plan' ? 'plan' : null,
      ]);
      const result = await this.saver.save(image, name);
      if (result === 'saved') this.announce(`Saved ${name}.`);
    } catch {
      this.announce('The image could not be exported.');
      this.store.reportError('The image could not be exported. Please try again.');
    } finally {
      this.exporting.set(false);
    }
  }

  /** The current 3D view as a PNG data URL, or null in the plan view. */
  snapshot(): string | null {
    return this.view3d()?.snapshot() ?? null;
  }

  protected openTab(tab: ToolTab): void {
    this.tab.set(tab);
    if (tab !== 'room') this.measuring.set(false);
    if (this.narrow()) this.sheetOpen.set(true);
  }

  protected onWall(event: WallMoveEvent): void {
    this.store.moveWall(event.wallId, event.offsetMm, event.phase);
    if (event.phase === 'end') this.announce(this.store.notice() ?? 'Wall moved.');
  }

  protected resizeRoom(axis: 'width' | 'length', sizeMm: number): void {
    if (this.store.setRoomSize(axis, sizeMm)) {
      this.announce(this.store.notice() ?? 'Room resized.');
    } else {
      this.store.say(
        `The room cannot be ${formatLength(sizeMm, this.store.units())} ${axis === 'width' ? 'wide' : 'long'}: walls would cross.`,
      );
    }
  }

  /** Measuring happens on the plan, so turning the tool on shows it. */
  protected setMeasuring(on: boolean): void {
    this.measuring.set(on);
    if (on) this.view.set('plan');
    if (on && this.narrow()) this.sheetOpen.set(false);
  }

  protected onMeasure(event: MeasureEvent): void {
    if (event.id === null) {
      if (this.store.addMeasure(event.a, event.b)) this.announce('Dimension line added.');
    } else {
      this.store.moveMeasure(event.id, event.a, event.b);
    }
  }

  protected removeMeasure(id: string): void {
    this.store.removeMeasure(id);
    this.announce('Dimension line removed. Press Ctrl+Z to undo.');
  }

  protected moveInside(): void {
    this.store.moveAllInside();
    this.announce(this.store.notice() ?? '');
  }

  protected tidy(): void {
    this.store.tidyDuplicates();
    this.announce(this.store.notice() ?? '');
  }

  protected addItem(catalogueItemId: string, at?: { x: number; y: number }): void {
    const id = this.store.add(catalogueItemId, at);
    if (!id) return;
    if (this.narrow()) this.sheetOpen.set(false);
    this.announce(`Added ${this.store.catalogueById().get(catalogueItemId)?.name ?? 'the item'}.`);
  }

  protected onDrop(event: { catalogueItemId: string; at: { x: number; y: number } | null }): void {
    this.addItem(event.catalogueItemId, event.at ?? undefined);
  }

  protected onDrag(event: DragEvent3d): void {
    this.store.dragTo(event.id, event.centre, event.phase);
  }

  protected onRotate(event: RotateEvent3d): void {
    this.store.rotateTo(event.id, event.degrees, event.phase, event.free);
  }

  protected paint(wallId: string | null, finish: WallFinish): void {
    this.store.paintWall(wallId, finish);
  }

  protected resize(id: string, size: Partial<SceneDimensions>): void {
    this.store.resize(id, size);
  }

  protected duplicate(id: string): void {
    this.store.duplicate(id);
    this.announce('Duplicated.');
  }

  protected replace(id: string, catalogueItemId: string): void {
    const name = this.store.catalogueById().get(catalogueItemId)?.name;
    if (this.store.replaceWith(id, catalogueItemId))
      this.announce(`Replaced with ${name ?? 'the new model'}.`);
  }

  protected remove(id: string): void {
    const item = this.store.selectedItem();
    if (item?.locked) return;
    const name = item ? (item.label ?? this.store.catalogueById().get(item.catalogueItemId)?.name) : null;
    this.store.remove(id);
    this.announce(`Deleted ${name ?? 'the item'}. Press Ctrl+Z to undo.`);
  }

  protected onUnits(event: Event): void {
    this.store.setUnits((event.target as HTMLSelectElement).value as LengthUnits);
  }

  protected onTabKey(event: KeyboardEvent): void {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const index = TOOL_TABS.findIndex((t) => t.id === this.tab());
    const step = event.key === 'ArrowRight' ? 1 : -1;
    const next = TOOL_TABS[(index + step + TOOL_TABS.length) % TOOL_TABS.length].id;
    this.tab.set(next);
    queueMicrotask(() => document.getElementById(`sc-tool-tab-${next}`)?.focus());
  }

  protected onKey(event: KeyboardEvent): void {
    // A wall or dimension line in the plan already handled it.
    if (event.defaultPrevented) return;
    const target = event.target;
    if (
      target instanceof Element &&
      (/^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName) || target.closest('dialog, [contenteditable]'))
    ) {
      return;
    }
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    const selected = this.store.selectedItem();
    if (mod) {
      if (key === 'z' && !event.shiftKey) {
        event.preventDefault();
        this.store.undo();
      } else if ((key === 'z' && event.shiftKey) || key === 'y') {
        event.preventDefault();
        this.store.redo();
      } else if (key === 's') {
        event.preventDefault();
        void this.store.save();
      } else if (key === 'd' && selected) {
        event.preventDefault();
        this.duplicate(selected.id);
      }
      return;
    }
    if (key === 'escape' && selected) {
      this.store.select(null);
      return;
    }
    // The walkthrough uses arrows and WASD to walk.
    if (!selected || this.view() === 'walk') return;
    // Single-letter shortcuts act only while focus is in the plan or 3D view (WCAG 2.1.4), so speech input or stray
    // typing elsewhere on the page can't turn or lock the selection. Delete, arrows and Ctrl/⌘ shortcuts are not
    // character keys and work anywhere outside text fields.
    const inCanvas = target instanceof Element && target.closest('.canvas') !== null;
    if (key === 'delete' || key === 'backspace') {
      event.preventDefault();
      this.remove(selected.id);
    } else if ((key === 'q' || key === 'e') && inCanvas) {
      event.preventDefault();
      this.store.rotateBy(selected.id, key === 'q' ? 15 : -15);
    } else if (key === 'l' && inCanvas) {
      this.store.toggleLock(selected.id);
    } else if (key.startsWith('arrow')) {
      event.preventDefault();
      const step = event.shiftKey ? NUDGE_FAR_MM : NUDGE_MM;
      const dx = key === 'arrowleft' ? -step : key === 'arrowright' ? step : 0;
      const dy = key === 'arrowup' ? step : key === 'arrowdown' ? -step : 0;
      this.store.nudge(selected.id, dx, dy);
    }
  }

  protected onBeforeUnload(event: BeforeUnloadEvent): void {
    if (this.store.dirty() || this.store.saving()) event.preventDefault();
  }

  private announce(text: string): void {
    // Re-set so the same message is read again.
    this.announcement.set('');
    queueMicrotask(() => this.announcement.set(text));
  }
}
