import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  DOCUMENT,
  ElementRef,
  Injector,
  afterNextRender,
  afterRenderEffect,
  computed,
  effect,
  inject,
  linkedSignal,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import {
  LucideBox,
  LucideDownload,
  LucideFileDown,
  LucideFootprints,
  LucideHammer,
  LucideHeart,
  LucideMap,
  LucideMaximize2,
  LucideMinimize2,
  LucideMoon,
  LucidePaintRoller,
  LucideRedo2,
  LucideRuler,
  LucideSave,
  LucideSearch,
  LucideSofa,
  LucideSun,
  LucideUndo2,
  LucideX,
} from '@lucide/angular';
import {
  addInteriorWall,
  addInteriorWallInMiddle,
  addOpeningAnywhere,
  applyRoomShape,
  formatLength,
  type LengthUnits,
  isOpenWall,
  openingLabel,
  openingName,
  openWall,
  openWallOf,
  type OpeningStyle,
  type OpeningType,
  type Point,
  moveInteriorWall,
  removeInteriorWall,
  removeOpening,
  ROOM_SHAPES,
  type RoomShape,
  setCeilingHeight,
  setInteriorWallLength,
  setInteriorWallThickness,
  setWallLengthKeepingAngles,
  setWallThickness,
  updateOpening,
  wallFrame,
} from '@spacecraft/planner/engine';
import { type GeometryEdit, type OpeningChoice, PlanInspector } from '@spacecraft/planner/floorplan';
import { ProjectsApi } from '@spacecraft/projects/state';
import type { RoomGeometry, SceneDimensions, WallFinish } from '@spacecraft/shared/models';
import { Alert, Button, ConfirmDialog } from '@spacecraft/shared/ui';
import { RoomWizard, type WizardResult } from './room-wizard';
import { ActionRing } from './action-ring';
import { BUILD_ENTRIES, type BuildPage, BuildPanel } from './build-panel';
import { StructureInspector, type StructureSelection } from './structure-inspector';
import { DesignPlanView } from './design-plan-view';
import { DesignPlannerStore } from './design-planner.store';
import { isDeleteKey, keyBelongsToControl } from './delete-key';
import { type MeasureEvent } from './design-plan-view';
import { DesignView3d, type DragEvent3d, type RotateEvent3d, type WallMoveEvent } from './design-view-3d';
import { FinishesPanel } from './finishes-panel';
import { FurnishPanel } from './furnish-panel';
import { ExportDialog } from './export/export-dialog';
import { furnitureLookup, houseOfOneRoom } from './export/export-content';
import { exportFileName, IMAGE_SAVER, shouldCaptureThumbnail } from './image-export';
import { ItemInspector } from './item-inspector';
import { MyItemsPanel } from './my-items-panel';
import { MyItemsStore } from './my-items.store';
import { SearchPanel } from './search-panel';
import {
  type RingActionId,
  type RingContext,
  type RingTarget,
  ringActions,
  ringLayout,
  ringName,
  ringPoints,
  ringShape,
} from './selection-ring';
import type { FlushesChanges } from './unsaved-design.guard';

export type PlannerViewMode = 'orbit' | 'walk' | 'plan';
/** The rail's panels (ADR-127). */
export type PlannerPanel = 'search' | 'build' | 'furnish' | 'finishes' | 'mine';
type FinishTab = 'paint' | 'floor' | 'ceiling';

const PANELS: readonly { readonly id: PlannerPanel; readonly label: string; readonly title: string }[] = [
  { id: 'search', label: 'Search', title: 'Search' },
  { id: 'build', label: 'Build', title: 'Build' },
  { id: 'furnish', label: 'Furnish', title: 'Furnish' },
  { id: 'finishes', label: 'Finishes', title: 'Finishes' },
  { id: 'mine', label: 'My items', title: 'My items' },
];

const FINISH_TABS: readonly { readonly id: FinishTab; readonly label: string }[] = [
  { id: 'paint', label: 'Paint' },
  { id: 'floor', label: 'Floor' },
  { id: 'ceiling', label: 'Ceiling' },
];

const NARROW_QUERY = '(max-width: 1099px)';
const NUDGE_MM = 10;
const NUDGE_FAR_MM = 100;

/**
 * The planner (CLAUDE.md section 5, PLAN sections 7 and 18): the design in 3D (orbit or walkthrough) or as a plan, a
 * rail of panels (Search, Build, Furnish, Finishes and My items, ADR-127) and the selected item's properties. Edits
 * are undoable and saved automatically. On wide screens the rail and its panel sit left of the canvas; on phones the
 * rail is a row of icons along the bottom and the panel a sheet over the canvas. The host page provides
 * {@link DesignPlannerStore} and sets `designId`.
 */
@Component({
  selector: 'sc-design-planner',
  imports: [
    ActionRing,
    Alert,
    Button,
    ConfirmDialog,
    ExportDialog,
    RoomWizard,
    DesignPlanView,
    DesignView3d,
    FinishesPanel,
    FurnishPanel,
    ItemInspector,
    BuildPanel,
    PlanInspector,
    StructureInspector,
    MyItemsPanel,
    SearchPanel,
    LucideBox,
    LucideDownload,
    LucideFileDown,
    LucideFootprints,
    LucideHammer,
    LucideHeart,
    LucideMap,
    LucideMaximize2,
    LucideMinimize2,
    LucideMoon,
    LucidePaintRoller,
    LucideRedo2,
    LucideRuler,
    LucideSave,
    LucideSearch,
    LucideSofa,
    LucideSun,
    LucideUndo2,
    LucideX,
  ],
  providers: [MyItemsStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['./design-planner.scss', './view-notice.scss'],
  host: {
    '(document:keydown)': 'onKey($event)',
    '(document:pointerdown)': 'onPagePointer($event)',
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
            title="Draw dimension lines in the plan: drag between any two points"
            [attr.aria-pressed]="measuring()"
            (click)="setMeasuring(!measuring())"
          >
            <svg lucideRuler aria-hidden="true"></svg> Measure
          </button>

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
            title="Save the plan and 3D pictures as a PDF, a Word document or images"
            (click)="openExport()"
          >
            <svg lucideFileDown aria-hidden="true"></svg> Export project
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
          [class.workspace--panel]="panel() !== null && !narrow()"
          [class.workspace--wide-panel]="panel() !== null && expanded() && !narrow()"
          [class.workspace--selected]="inspectorOpen()"
        >
          <div
            class="rail"
            role="toolbar"
            aria-label="Panels"
            [attr.aria-orientation]="narrow() ? 'horizontal' : 'vertical'"
          >
            @for (p of panels; track p.id) {
              <button
                class="rail__button"
                type="button"
                [id]="'sc-rail-' + p.id"
                [attr.aria-expanded]="panel() === p.id"
                [attr.aria-controls]="panel() === p.id ? 'sc-tool-panel' : null"
                [attr.tabindex]="p.id === railFocus() ? 0 : -1"
                (click)="togglePanel(p.id)"
                (keydown)="onRailKey($event)"
              >
                @switch (p.id) {
                  @case ('search') {
                    <svg lucideSearch aria-hidden="true"></svg>
                  }
                  @case ('build') {
                    <svg lucideHammer aria-hidden="true"></svg>
                  }
                  @case ('furnish') {
                    <svg lucideSofa aria-hidden="true"></svg>
                  }
                  @case ('finishes') {
                    <svg lucidePaintRoller aria-hidden="true"></svg>
                  }
                  @case ('mine') {
                    <svg lucideHeart aria-hidden="true"></svg>
                  }
                }
                <span>{{ p.label }}</span>
              </button>
            }
          </div>

          @if (panel(); as open) {
            <section
              id="sc-tool-panel"
              class="tools"
              [class.tools--expanded]="expanded() && !narrow()"
              aria-labelledby="sc-tool-panel-title"
              [hidden]="narrow() && inspectorOpen()"
            >
              <div class="tools__head">
                <h2 id="sc-tool-panel-title" class="tools__title" tabindex="-1">{{ panelTitle() }}</h2>
                @if (!narrow()) {
                  <button
                    scButton="ghost"
                    size="sm"
                    type="button"
                    [attr.aria-pressed]="expanded()"
                    [attr.aria-label]="expanded() ? 'Narrow the panel' : 'Widen the panel'"
                    [title]="expanded() ? 'Narrow the panel' : 'Widen the panel'"
                    (click)="expanded.set(!expanded())"
                  >
                    @if (expanded()) {
                      <svg lucideMinimize2 aria-hidden="true"></svg>
                    } @else {
                      <svg lucideMaximize2 aria-hidden="true"></svg>
                    }
                  </button>
                }
                <button
                  scButton="ghost"
                  size="sm"
                  type="button"
                  aria-label="Close the panel"
                  title="Close the panel"
                  (click)="closePanel()"
                >
                  <svg lucideX aria-hidden="true"></svg>
                </button>
              </div>
              @if (myItems.error(); as error) {
                <p class="tools__error" role="alert">{{ error }}</p>
              }
              <div class="tools__panel">
                @switch (open) {
                  @case ('search') {
                    <sc-search-panel
                      [items]="store.catalogue()"
                      [buildEntries]="buildEntries"
                      [units]="store.units()"
                      [resolveUrl]="resolveMedia"
                      [favourites]="myItems.favouriteIds()"
                      (added)="addItem($event)"
                      (favourite)="toggleFavourite($event)"
                      (build)="runBuildEntry($event)"
                    />
                  }
                  @case ('build') {
                    <sc-build-panel
                      [geometry]="store.geometry() ?? room.geometry"
                      [items]="store.catalogue()"
                      [units]="store.units()"
                      [resolveUrl]="resolveMedia"
                      [favourites]="myItems.favouriteIds()"
                      [outsideCount]="store.outsideIds().size"
                      [duplicateCount]="duplicateCount()"
                      [drawing]="drawingWalls()"
                      [selectedWall]="openingWall()?.name ?? null"
                      [(page)]="buildPage"
                      (resized)="resizeRoom($event.axis, $event.sizeMm)"
                      (shaped)="shapeRoom($event)"
                      (ceiling)="setCeiling($event)"
                      (moveInside)="moveInside()"
                      (tidy)="tidy()"
                      (drawingChange)="setDrawing($event)"
                      (addWall)="addWall()"
                      (wizard)="openWizard()"
                      (opening)="addOpening($event, openingWall()?.id ?? null)"
                      (added)="addItem($event)"
                      (favourite)="toggleFavourite($event)"
                    />
                  }
                  @case ('furnish') {
                    <sc-furnish-panel
                      [items]="store.catalogue()"
                      [units]="store.units()"
                      [resolveUrl]="resolveMedia"
                      [favourites]="myItems.favouriteIds()"
                      (added)="addItem($event)"
                      (favourite)="toggleFavourite($event)"
                    />
                  }
                  @case ('finishes') {
                    <div class="tabs" role="tablist" aria-label="Finishes">
                      @for (f of finishTabs; track f.id) {
                        <button
                          class="tab"
                          type="button"
                          role="tab"
                          [id]="'sc-finish-tab-' + f.id"
                          aria-controls="sc-finish-panel"
                          [attr.aria-selected]="finishTab() === f.id"
                          [attr.tabindex]="finishTab() === f.id ? 0 : -1"
                          (click)="finishTab.set(f.id)"
                          (keydown)="onFinishTabKey($event)"
                        >
                          {{ f.label }}
                        </button>
                      }
                    </div>
                    <div
                      id="sc-finish-panel"
                      role="tabpanel"
                      [attr.aria-labelledby]="'sc-finish-tab-' + finishTab()"
                    >
                      <sc-finishes-panel
                        [tab]="finishTab()"
                        [scene]="scene"
                        [walls]="walls()"
                        [photoWalls]="photoWalls()"
                        [recent]="store.recentColours()"
                        (painted)="paint($event.wallId, $event.finish)"
                        (floorChanged)="store.setFloor($event.materialId, $event.rotationDeg)"
                        (ceilingChanged)="store.setCeiling($event)"
                      />
                    </div>
                  }
                  @case ('mine') {
                    <sc-my-items-panel
                      [items]="store.catalogue()"
                      [recent]="myItems.recent()"
                      [favourites]="myItems.favouriteIds()"
                      [favouriteOrder]="myItems.favourites()"
                      [units]="store.units()"
                      [resolveUrl]="resolveMedia"
                      (added)="addItem($event)"
                      (favourite)="toggleFavourite($event)"
                    />
                  }
                }
              </div>
            </section>
          }

          <div class="canvas">
            @if (store.notice(); as notice) {
              <div class="notice-place">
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
              </div>
            }
            @if (view() === 'plan') {
              <sc-design-plan-view
                class="stage"
                [geometry]="store.geometry() ?? room.geometry"
                [roomEditing]="panel() === 'build'"
                [measuring]="measuring()"
                [drawingWalls]="drawingWalls()"
                [selectedWallId]="selectedWallId()"
                [roomSelected]="structureView()?.kind === 'room'"
                [selectedOpeningId]="selectedOpeningId()"
                [scene]="scene"
                [catalogue]="store.catalogueById()"
                [selectedId]="store.selectedId()"
                [warnedIds]="store.warnedIds()"
                [units]="store.units()"
                (selected)="selectItem($event)"
                (dragged)="onDrag($event)"
                (rotated)="onRotate($event)"
                (dropped)="onDrop($event)"
                (wallMoved)="onWall($event)"
                (measured)="onMeasure($event)"
                (measureRemoved)="removeMeasure($event)"
                (wallDrawn)="onWallDrawn($event.from, $event.to)"
                (drawingDone)="setDrawing(false)"
                (wallSelected)="selectWall($event)"
                (roomClicked)="selectRoom()"
                (interiorWallMoved)="onInteriorWall($event)"
                (openingSelected)="selectOpening($event)"
                (openingMoved)="onOpeningMoved($event)"
                (viewChanged)="onViewChanged()"
              />
            } @else {
              <sc-design-view-3d
                class="stage"
                [geometry]="store.geometry() ?? room.geometry"
                [roomEditing]="panel() === 'build'"
                [scene]="scene"
                [catalogue]="store.catalogueById()"
                [selectedId]="store.selectedId()"
                [warnedIds]="store.warnedIds()"
                [textureUrls]="textureUrls()"
                [mode]="view() === 'walk' ? 'walk' : 'orbit'"
                [resolveUrl]="resolveMedia"
                [selectedWallId]="selectedWallId() ?? selectedOpeningId()"
                [hiddenWalls]="hiddenWalls()"
                (selected)="selectItem($event)"
                (wallSelected)="selectWall($event)"
                (roomClicked)="selectRoom()"
                (openingSelected)="selectOpening($event)"
                (interiorWallMoved)="onInteriorWall($event)"
                (dragged)="onDrag($event)"
                (rotated)="onRotate($event)"
                (dropped)="onDrop($event)"
                (wallMoved)="onWall($event)"
                (viewChanged)="onViewChanged()"
              />
            }
            @if (ring(); as r) {
              <sc-action-ring
                [actions]="r.actions"
                [layout]="r.layout"
                [name]="r.name"
                [key]="r.key"
                (action)="onRingAction($event)"
                (dismissed)="deselect()"
              />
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

          @if (inspectorOpen() && store.selectedItem(); as item) {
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
          } @else if (inspectorOpen() && structureView(); as structure) {
            <aside
              class="inspector"
              [attr.aria-label]="
                structure.kind === 'room'
                  ? 'Room'
                  : structure.kind === 'opening'
                    ? 'Selected opening'
                    : 'Selected wall'
              "
            >
              <button
                class="inspector__close"
                scButton="ghost"
                size="sm"
                type="button"
                [attr.aria-label]="
                  structure.kind === 'room'
                    ? 'Close room properties'
                    : structure.kind === 'opening'
                      ? 'Close opening properties'
                      : 'Close wall properties'
                "
                title="Deselect (Esc)"
                (click)="structure$.set(null)"
              >
                <svg lucideX aria-hidden="true"></svg>
              </button>
              @if (structure.kind === 'opening') {
                <sc-plan-inspector
                  [geometry]="store.geometry() ?? room.geometry"
                  [selection]="structure"
                  [units]="store.units()"
                  [wallLabels]="wallLabels()"
                  (edited)="onOpeningEdited($event)"
                  (selected)="$event === null && structure$.set(null)"
                  (said)="$event && store.say($event)"
                />
              } @else {
                <sc-structure-inspector
                  [selection]="structure"
                  [geometry]="store.geometry() ?? room.geometry"
                  [units]="store.units()"
                  [roomName]="room.name"
                  [hidden]="structure.kind === 'wall' && hiddenWalls().has(structure.id)"
                  (lengthChanged)="setWallLength($event.wallId, $event.lengthMm)"
                  (thicknessChanged)="setThickness($event.wallId, $event.thicknessMm)"
                  (painting)="paintFromBar($event)"
                  (hide)="hideWall($event.wallId, $event.hidden)"
                  (removed)="removeWall($event)"
                  (openingPicked)="selectOpening($event)"
                  (openingRemoved)="deleteOpening($event)"
                  (ceiling)="setCeiling($event)"
                  (floor)="openFinishes('floor')"
                  (build)="openPanel('build')"
                />
              }
            </aside>
          }
        </div>
        <p class="sc-visually-hidden" aria-live="polite">{{ announcement() }}</p>
      }
    } @else if (store.loading()) {
      <p class="sc-muted loading">Loading the design…</p>
    }
    <sc-export-dialog (finished)="announce($event)" />

    <dialog
      #wizardDialog
      class="sc-dialog--wide wizard-dialog"
      aria-label="Room wizard"
      (close)="wizardOpen.set(false)"
    >
      @if (wizardOpen()) {
        <div class="sc-dialog__body">
          <div class="wizard-dialog__head">
            <h2>Room wizard</h2>
            <button scButton="ghost" type="button" (click)="wizardDialog.close()">Cancel</button>
          </div>
          <sc-room-wizard
            purpose="replace"
            [units]="store.units()"
            [initialCeilingMm]="store.geometry()?.ceilingHeightMm ?? 2500"
            (finished)="useWizardRoom($event)"
          />
        </div>
      }
    </dialog>
    <sc-confirm-dialog #confirmWizard heading="Replace this room?" confirmLabel="Replace the room">
      <p>
        The wizard's room replaces this one's shape, furniture and finishes. Other designs of the room take
        the new shape too. Press Ctrl+Z (or Undo) to bring the old room back.
      </p>
    </sc-confirm-dialog>
  `,
})
export class DesignPlanner implements FlushesChanges {
  readonly designId = input.required<string>();

  protected readonly store = inject(DesignPlannerStore);
  protected readonly myItems = inject(MyItemsStore);
  private readonly api = inject(ProjectsApi);
  protected readonly panels = PANELS;
  protected readonly finishTabs = FINISH_TABS;
  protected readonly view = signal<PlannerViewMode>('orbit');
  /** The open panel; none on phones until one is chosen, so the canvas has the screen. */
  protected readonly panel = signal<PlannerPanel | null>('furnish');
  /** The panel is wider (three columns of cards) on wide screens. */
  protected readonly expanded = signal(false);
  protected readonly finishTab = signal<FinishTab>('paint');
  /** The rail button that takes Tab focus (roving tabindex). */
  protected readonly railFocus = signal<PlannerPanel>('furnish');
  protected readonly narrow = signal(false);
  protected readonly announcement = signal('');
  protected readonly exporting = signal(false);
  protected readonly panelTitle = computed(() => PANELS.find((p) => p.id === this.panel())?.title ?? '');
  /** The plan's dimension-line tool (Measure on the toolbar). */
  protected readonly measuring = signal(false);
  /** Drawing interior walls on the plan (Build → Walls). */
  protected readonly drawingWalls = signal(false);
  /** The selected wall or room, shown in the wall or room bar (ADR-132). Cleared when an item is selected. */
  protected readonly structure$ = signal<StructureSelection | null>(null);
  /** Walls hidden in 3D for this visit (ADR-132); not saved. */
  protected readonly hiddenWalls = signal<ReadonlySet<string>>(new Set());
  /** The selection, while its wall still exists (an undo can take an interior wall away). */
  protected readonly structureView = computed<StructureSelection | null>(() => {
    const s = this.structure$();
    const g = this.store.geometry();
    if (!s || !g || s.kind === 'room') return s;
    if (s.kind === 'opening') return g.openings.some((o) => o.id === s.id) ? s : null;
    const exists = g.walls.some((w) => w.id === s.id) || (g.interiorWalls ?? []).some((w) => w.id === s.id);
    return exists ? s : null;
  });
  /** The item, wall or room bar is showing: the workspace makes room for it, and on phones it covers the panel. */
  private readonly inspectorWanted = computed(() => !!this.store.selectedItem() || !!this.structureView());
  /**
   * The bar, held as it is while a finger or button is down in the view: opening it narrows the view, which re-frames
   * the plan under the pointer, and a click that wavered by a pixel then carried the item metres away. Nor does it open
   * for an item just dragged, which would slide off from where it was put (or, on a phone, be covered); a click on the
   * item opens it.
   */
  protected readonly inspectorOpen = linkedSignal<{ wanted: boolean; pressing: boolean }, boolean>({
    source: () => ({
      wanted:
        this.inspectorWanted() && (this.draggedId() === null || this.draggedId() !== this.store.selectedId()),
      pressing: this.pressing(),
    }),
    computation: (now, before) => (now.pressing && before ? before.value : now.wanted),
  });
  /** A pointer is down in the plan or 3D view. */
  private readonly pressing = signal(false);
  /** The item last dragged with the bar closed; null once anything is selected again. */
  private readonly draggedId = signal<string | null>(null);
  protected readonly selectedOpeningId = computed(() => {
    const s = this.structureView();
    return s?.kind === 'opening' ? s.id : null;
  });
  /** "wall 1"… for the opening bar's heading. */
  protected readonly wallLabels = computed(
    () => new Map((this.store.geometry()?.walls ?? []).map((w, i) => [w.id, `wall ${i + 1}`])),
  );
  /** The door or window being dragged, and the room when the drag began. */
  private openingDrag: { id: string; base: RoomGeometry } | null = null;
  protected readonly selectedWallId = computed(() => {
    const s = this.structureView();
    return s?.kind === 'wall' ? s.id : null;
  });
  /** The interior wall being dragged, and the room when the drag began. */
  private interiorDrag: { id: string; base: RoomGeometry } | null = null;
  private readonly injector = inject(Injector);
  /** Selecting an item closes the wall or room bar. */
  private readonly itemClearsStructure = effect(() => {
    if (this.store.selectedId()) untracked(() => this.structure$.set(null));
  });
  protected readonly buildEntries = BUILD_ENTRIES;
  protected readonly duplicateCount = computed(() =>
    this.store.duplicates().reduce((sum, group) => sum + group.length - 1, 0),
  );
  private readonly view3d = viewChild(DesignView3d);
  private readonly finishesPanel = viewChild(FinishesPanel);
  private readonly planView = viewChild(DesignPlanView);
  private readonly exportDialog = viewChild.required(ExportDialog);
  private readonly wizardDialog = viewChild<ElementRef<HTMLDialogElement>>('wizardDialog');
  private readonly confirmWizard = viewChild.required<ConfirmDialog>('confirmWizard');
  /** The room wizard is mounted only while its dialog is open, so its 3D preview isn't kept running. */
  protected readonly wizardOpen = signal(false);
  /** The Build page open behind a tile (ADR-134), kept while the panel is closed and opened again. */
  protected readonly buildPage = signal<BuildPage | null>(null);
  /** The selected room wall, where Build's doors and windows go (inside walls take none). */
  protected readonly openingWall = computed(() => {
    const id = this.selectedWallId();
    const index = (this.store.geometry()?.walls ?? []).findIndex((w) => w.id === id);
    return id && index >= 0 ? { id, name: `wall ${index + 1}` } : null;
  });
  /** Bumped whenever the plan or 3D view draws: the ring follows the selection on screen. */
  protected readonly viewTick = signal(0);

  /** The view was redrawn. The ring follows it, except in a drag, when there is none to place. */
  protected onViewChanged(): void {
    if (!this.store.gesture()) this.viewTick.update((n) => n + 1);
  }

  /** The selection as the ring knows it: "item:<id>", "wall:<id>", "opening:<id>" or "room". */
  private readonly selectionKey = computed(() => {
    const id = this.store.selectedId();
    if (id) return `item:${id}`;
    const s = this.structureView();
    return s ? (s.kind === 'room' ? 'room' : `${s.kind}:${s.id}`) : null;
  });
  /**
   * The selection whose ring was closed (its Close button, or a press outside the view), which stays selected with its
   * side bar; a new selection, or clicking the same thing again, brings the ring back.
   */
  private readonly ringClosed = signal<string | null>(null);
  private readonly newSelectionOpensRing = effect(() => {
    this.selectionKey();
    untracked(() => this.ringClosed.set(null));
  });

  /** What the action ring is around (ADR-133): nothing while dragging, measuring or drawing walls. */
  private readonly ringTarget = computed<RingTarget | null>(() => {
    if (this.store.gesture() || this.measuring() || this.drawingWalls()) return null;
    if (this.ringClosed() !== null && this.ringClosed() === this.selectionKey()) return null;
    const id = this.store.selectedId();
    if (id) return { kind: 'item', id };
    const s = this.structureView();
    if (!s) return null;
    return s.kind === 'room' ? { kind: 'room' } : { kind: s.kind, id: s.id };
  });

  private readonly ringContext = computed<RingContext | null>(() => {
    const geometry = this.store.geometry();
    const scene = this.store.scene();
    if (!geometry || !scene) return null;
    return {
      geometry,
      scene,
      catalogue: this.store.catalogueById(),
      favourites: this.myItems.favouriteIds(),
      hiddenWalls: this.hiddenWalls(),
    };
  });

  /** How much of the view the phone's item, wall or room sheet covers, in pixels from its bottom. */
  private readonly sheetCover = signal(0);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** The ring's buttons and where they go on screen, following the camera; null when there is nothing to show. */
  protected readonly ring = computed(() => {
    const target = this.ringTarget();
    const ctx = this.ringContext();
    this.viewTick();
    if (!target || !ctx) return null;
    const actions = ringActions(target, ctx);
    const points = ringPoints(target, ctx);
    if (actions.length === 0 || !points) return null;
    const projection =
      this.view() === 'plan' ? this.planView()?.project(points) : this.view3d()?.project(points);
    const layout = projection
      ? ringLayout({ ...projection, covered: this.sheetCover() }, actions.length, ringShape(target))
      : null;
    if (!layout) return null;
    const key = target.kind === 'room' ? 'room' : `${target.kind}:${target.id}`;
    return { key, actions, layout, name: ringName(target, ctx) };
  });
  private readonly saver = inject(IMAGE_SAVER);
  /** The last thumbnail upload: when, and the save it shows. */
  private lastCapture: { at: number; savedAt: number | null } | null = null;
  private capturing: Promise<void> | null = null;

  protected readonly resolveMedia = (path: string): string | null => this.api.mediaUrl(path);

  /** Every wall Finishes can paint: the room's, then the ones inside it. */
  protected readonly walls = computed(() => [
    ...(this.store.geometry()?.walls ?? []).map((w, i) => ({ id: w.id, label: `Wall ${i + 1}` })),
    ...(this.store.geometry()?.interiorWalls ?? []).map((w, i) => ({
      id: w.id,
      label: `Inside wall ${i + 1}`,
    })),
  ]);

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
    // Measured after each draw: the ring keeps its buttons above the sheet on a phone (ADR-133).
    afterRenderEffect(() => {
      this.viewTick();
      this.inspectorOpen();
      const host = this.host.nativeElement;
      const sheet = this.narrow() ? host.querySelector('aside.inspector') : null;
      const view = host.querySelector('sc-design-view-3d, sc-design-plan-view');
      let cover = 0;
      if (sheet && view) {
        cover = Math.max(
          0,
          Math.round(view.getBoundingClientRect().bottom - sheet.getBoundingClientRect().top),
        );
      }
      this.sheetCover.set(cover);
    });
    effect(() => {
      const id = this.designId();
      untracked(() => {
        this.lastCapture = null;
        void this.store.load(id);
        if (!this.myItems.loaded()) void this.myItems.load();
      });
    });

    // After a save, once every model shows, the design's thumbnail is refreshed (at most every 30 s).
    effect(() => {
      this.store.lastSavedAt();
      const ready = this.view3d()?.modelsReady() ?? false;
      if (ready) untracked(() => void this.captureThumbnail(false));
    });

    // In the capture phase: the views stop their own pointer events from bubbling.
    const press = (event: Event) =>
      this.pressing.set(
        event.type === 'pointerdown' &&
          event.target instanceof Element &&
          !!event.target.closest('.canvas .stage'),
      );
    const presses = ['pointerdown', 'pointerup', 'pointercancel'];
    const document = inject(DOCUMENT);
    for (const type of presses) document.addEventListener(type, press, true);
    inject(DestroyRef).onDestroy(() => {
      for (const type of presses) document.removeEventListener(type, press, true);
    });

    const query = globalThis.matchMedia?.(NARROW_QUERY);
    if (query) {
      this.narrow.set(query.matches);
      if (query.matches) this.panel.set(null);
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
  protected openExport(): void {
    const { room, design, geometry, scene, units, catalogueById } = this.store;
    const [r, g, sc] = [room(), geometry(), scene()];
    if (!r || !g || !sc) return;
    this.exportDialog().open({
      kind: 'room',
      projectName: r.name,
      versionName: design()?.name ?? '',
      house: houseOfOneRoom(r.id, r.name, g, sc),
      units: units(),
      lookup: furnitureLookup(catalogueById(), this.resolveMedia),
      itemName: (item) => item.label ?? catalogueById().get(item.catalogueItemId)?.name ?? 'Item',
      wallTextureUrls: new Map([[r.id, this.textureUrls()]]),
    });
  }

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

  /** Opens a panel, or closes it if it is the open one (ADR-127). */
  protected togglePanel(panel: PlannerPanel): void {
    this.railFocus.set(panel);
    if (this.panel() === panel) {
      this.closePanel();
      return;
    }
    this.panel.set(panel);
    // On a phone an open item, wall or room sheet gives way to the panel.
    if (this.narrow() && this.store.selectedItem()) this.store.select(null);
    if (this.narrow()) this.structure$.set(null);
  }

  protected closePanel(): void {
    const was = this.panel();
    this.panel.set(null);
    if (was) queueMicrotask(() => document.getElementById(`sc-rail-${was}`)?.focus());
  }

  /** The rail is a toolbar: arrow keys move between its buttons, Home and End go to the ends. */
  protected onRailKey(event: KeyboardEvent): void {
    const keys = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    const index = PANELS.findIndex((p) => p.id === this.railFocus());
    const last = PANELS.length - 1;
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? last
          : event.key === 'ArrowUp' || event.key === 'ArrowLeft'
            ? (index + last) % PANELS.length
            : (index + 1) % PANELS.length;
    const id = PANELS[next].id;
    this.railFocus.set(id);
    document.getElementById(`sc-rail-${id}`)?.focus();
  }

  protected toggleFavourite(itemId: string): void {
    const name = this.store.catalogueById().get(itemId)?.name ?? 'The item';
    const on = !this.myItems.favouriteIds().has(itemId);
    void this.myItems.toggleFavourite(itemId).then((done) => {
      if (done) this.announce(on ? `${name} added to favourites.` : `${name} removed from favourites.`);
    });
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
    if (on) this.drawingWalls.set(false);
    if (on) this.view.set('plan');
    if (on && this.narrow()) this.panel.set(null);
    this.announce(on ? 'Measuring: drag between two points in the plan.' : 'Stopped measuring.');
  }

  private isInterior(id: string): boolean {
    return (this.store.geometry()?.interiorWalls ?? []).some((w) => w.id === id);
  }

  private wallName(id: string): string {
    const g = this.store.geometry();
    const outer = (g?.walls ?? []).findIndex((w) => w.id === id);
    if (outer >= 0) return `Wall ${outer + 1}`;
    return `Inside wall ${(g?.interiorWalls ?? []).findIndex((w) => w.id === id) + 1}`;
  }

  /** An item clicked in the plan or 3D, or the empty space round the room (null). Opens its ring again if closed. */
  protected selectItem(id: string | null): void {
    this.ringClosed.set(null);
    this.draggedId.set(null);
    this.store.select(id);
  }

  /** A wall clicked in the plan or 3D: its bar replaces the item's (ADR-132). */
  protected selectWall(id: string): void {
    const g = this.store.geometry();
    const removed = g ? openWallOf(g, id) : null;
    if (removed) {
      this.selectOpening(removed.id);
      return;
    }
    this.ringClosed.set(null);
    this.store.select(null);
    this.structure$.set({ kind: 'wall', id });
    this.announce(`${this.wallName(id)} selected.`);
  }

  protected selectOpening(id: string): void {
    this.ringClosed.set(null);
    this.store.select(null);
    this.structure$.set({ kind: 'opening', id });
    const o = this.store.geometry()?.openings.find((x) => x.id === id);
    const g = this.store.geometry();
    if (g && o) this.announce(`${openingLabel(g, o)} selected.`);
  }

  /** A change from the opening bar: style, size, sill, hinge, swing or removal. Refused if the room isn't valid. */
  protected onOpeningEdited(edit: GeometryEdit): void {
    if (!this.store.editRoom(() => edit.geometry, edit.mergeKey)) {
      this.store.say('That does not fit: doors and windows must stay on their wall and not overlap.');
    }
  }

  /** A door or window slid along its wall: kept on the wall, each step from where it was, one undo step. */
  protected onOpeningMoved(event: { id: string; offsetMm: number; phase: 'move' | 'end' }): void {
    if (!this.openingDrag || this.openingDrag.id !== event.id) {
      const base = this.store.geometry();
      if (!base) return;
      this.openingDrag = { id: event.id, base };
      this.store.setGesture(true);
      this.structure$.set({ kind: 'opening', id: event.id });
    }
    const base = this.openingDrag.base;
    const o = base.openings.find((x) => x.id === event.id);
    const length = o ? (wallFrame(base, o.wallId)?.length ?? 0) : 0;
    if (o) {
      const offsetMm = Math.max(0, Math.min(Math.floor(length - o.widthMm), event.offsetMm));
      this.store.editRoom(() => updateOpening(base, o.id, { offsetMm }), `opening:${o.id}`);
    }
    if (event.phase === 'end') {
      this.openingDrag = null;
      this.store.setGesture(false);
      if (o) this.announce(`${openingName(o)} moved.`);
    }
  }

  /** Esc in the ring: nothing selected, and focus back on the view. */
  protected deselect(): void {
    this.store.select(null);
    this.structure$.set(null);
    this.focusView();
  }

  /** The ring's Close button: the ring goes, the selection and its side bar stay, and focus goes back to the view. */
  private closeRing(): void {
    this.ringClosed.set(this.selectionKey());
    this.focusView();
  }

  /**
   * A press anywhere on the page outside the plan or 3D view and the ring (a panel, the side bar, the toolbar) closes
   * the ring, keeping the selection so the side bar can still change it. Presses in the view select or deselect there.
   */
  protected onPagePointer(event: PointerEvent): void {
    const target = event.target;
    if (!(target instanceof Element) || !this.ring()) return;
    if (target.closest('sc-action-ring, .canvas .stage')) return;
    this.ringClosed.set(this.selectionKey());
  }

  private focusView(): void {
    afterNextRender(
      () =>
        this.host.nativeElement
          .querySelector<HTMLElement>('.canvas .stage [tabindex="0"], .canvas .stage[tabindex="0"]')
          ?.focus(),
      { injector: this.injector },
    );
  }

  /** A button in the action ring (ADR-133): the same actions as the side bar's, one press away. */
  protected onRingAction(action: RingActionId): void {
    const target = this.ringTarget();
    if (!target) return;
    if (action === 'close') {
      this.closeRing();
      return;
    }
    if (target.kind === 'item') {
      const item = this.store.scene()?.items.find((i) => i.id === target.id);
      if (!item) return;
      if (action === 'colour') {
        afterNextRender(
          () => {
            const swatch = this.host.nativeElement.querySelector<HTMLElement>(
              '#sc-item-variant + .swatches [aria-pressed="true"], #sc-item-variant + .swatches button',
            );
            swatch?.scrollIntoView({ block: 'nearest' });
            swatch?.focus();
          },
          { injector: this.injector },
        );
      } else if (action === 'duplicate') this.duplicate(item.id);
      else if (action === 'rotate') {
        // Exactly a quarter turn from where it is (15 degrees becomes 105), not the next multiple of 90.
        this.store.setRotation(item.id, item.rotationDeg + 90);
        this.announce('Turned 90 degrees.');
      } else if (action === 'favourite') this.toggleFavourite(item.catalogueItemId);
      else if (action === 'lock') {
        this.store.toggleLock(item.id);
        this.announce(item.locked ? 'Unlocked.' : 'Locked in place.');
      } else if (action === 'delete') this.remove(item.id);
      return;
    }
    if (target.kind === 'wall') {
      if (action === 'paint') this.paintFromBar(target.id);
      else if (action === 'add-door') this.addOpening({ type: 'door', style: 'single' }, target.id);
      else if (action === 'add-window') this.addOpening({ type: 'window', style: 'casement' }, target.id);
      else if (action === 'hide') this.hideWall(target.id, !this.hiddenWalls().has(target.id));
      else if (action === 'delete') this.removeWall(target.id);
      return;
    }
    if (target.kind === 'opening') {
      const o = this.store.geometry()?.openings.find((x) => x.id === target.id);
      if (!o) return;
      if (action === 'flip') {
        const door = o.door ?? { hinge: 'left', swing: 'in' };
        const hinge = door.hinge === 'left' ? 'right' : 'left';
        if (this.store.editRoom((g) => updateOpening(g, o.id, { door: { ...door, hinge } }))) {
          this.announce(`Hinged on the ${hinge}.`);
        }
      } else if (action === 'delete') this.deleteOpening(o.id);
      return;
    }
    if (action === 'floor') this.openFinishes('floor');
    else if (action === 'walls') this.paintFromBar(null);
    else if (action === 'size') {
      this.buildPage.set('room');
      this.openPanel('build');
    }
  }

  /**
   * The floor clicked in the plan or 3D. With an item, wall, door or window selected, a click on the floor away from it
   * deselects and closes its ring, as a click anywhere else does; the next click selects the room.
   */
  protected selectRoom(): void {
    this.ringClosed.set(null);
    const s = this.structureView();
    if (this.store.selectedId() || (s && s.kind !== 'room')) {
      this.store.select(null);
      this.structure$.set(null);
      return;
    }
    this.store.select(null);
    this.structure$.set({ kind: 'room' });
  }

  protected openPanel(id: PlannerPanel): void {
    this.panel.set(id);
    this.railFocus.set(id);
  }

  protected openFinishes(tab: FinishTab): void {
    this.openPanel('finishes');
    this.finishTab.set(tab);
  }

  /** Paint from the wall or room bar: Finishes opens on Paint with that wall (or all walls) chosen. */
  protected paintFromBar(wallId: string | null): void {
    this.openFinishes('paint');
    afterNextRender(() => this.finishesPanel()?.selectWall(wallId), { injector: this.injector });
  }

  protected setWallLength(wallId: string, lengthMm: number): void {
    const interior = this.isInterior(wallId);
    const done = this.store.editRoom((g) =>
      interior ? setInteriorWallLength(g, wallId, lengthMm) : setWallLengthKeepingAngles(g, wallId, lengthMm),
    );
    const text = formatLength(lengthMm, this.store.units());
    if (done) this.announce(`${this.wallName(wallId)} is now ${text} long.`);
    else this.store.say(`${this.wallName(wallId)} cannot be ${text} long: the room would not close.`);
  }

  protected setThickness(wallId: string, thicknessMm: number): void {
    const interior = this.isInterior(wallId);
    const done = this.store.editRoom((g) =>
      interior ? setInteriorWallThickness(g, wallId, thicknessMm) : setWallThickness(g, wallId, thicknessMm),
    );
    if (done)
      this.announce(`${this.wallName(wallId)} is ${formatLength(thicknessMm, this.store.units())} thick.`);
    else this.store.say('The wall cannot be that thick.');
  }

  protected hideWall(wallId: string, hidden: boolean): void {
    const next = new Set(this.hiddenWalls());
    if (hidden) next.add(wallId);
    else next.delete(wallId);
    this.hiddenWalls.set(next);
    this.announce(`${this.wallName(wallId)} ${hidden ? 'hidden' : 'shown'} in 3D.`);
  }

  /** Deletes a door or window, or puts a removed wall back. */
  protected deleteOpening(id: string): void {
    const g = this.store.geometry();
    const o = g?.openings.find((x) => x.id === id);
    if (!g || !o) return;
    const wall = isOpenWall(g, o) ? this.wallName(o.wallId) : null;
    if (!this.store.editRoom((room) => removeOpening(room, id))) {
      this.store.say(`${openingLabel(g, o)} can't be removed while the room's shape has a problem.`);
      return;
    }
    if (this.structure$()?.kind === 'opening') this.structure$.set(null);
    if (wall) this.store.say(`${wall} is back.`);
    else this.announce(`${openingName(o)} deleted. Press Ctrl+Z to undo.`);
  }

  /**
   * An inside wall goes. One of the room's own walls opens the room on that side: the outline stays, as the floor and
   * furniture need it, and its place can be selected to put the wall back.
   */
  protected removeWall(wallId: string): void {
    if (this.isInterior(wallId)) {
      this.deleteInteriorWall(wallId);
      return;
    }
    const g = this.store.geometry();
    const lost = g?.openings.filter((o) => o.wallId === wallId).length ?? 0;
    const name = this.wallName(wallId);
    if (!this.store.editRoom((room) => openWall(room, wallId)?.geometry ?? null)) {
      this.store.say(`${name} can't be removed: it is already open, or the room's shape has a problem.`);
      return;
    }
    this.structure$.set(null);
    const text =
      `${name} is removed${lost ? ', with the doors and windows in it' : ''}. The room is open there. ` +
      'Undo brings it back, or select its line on the floor and press Put the wall back.';
    // Not over what the store says about the room's other designs.
    this.store.say([text, this.store.notice()].filter(Boolean).join(' '));
  }

  private deleteInteriorWall(wallId: string): void {
    const name = this.wallName(wallId);
    if (this.store.editRoom((g) => removeInteriorWall(g, wallId))) {
      this.structure$.set(null);
      this.announce(`${name} deleted. Press Ctrl+Z to undo.`);
    }
  }

  /**
   * Arrow keys move the selected wall 10 mm (100 mm with Shift): an inside wall in the arrow's direction, a room
   * wall in or out along the arrow nearest its normal.
   */
  private nudgeWall(id: string, key: string, far: boolean): void {
    const step = far ? 100 : 10;
    const dx = key === 'arrowleft' ? -1 : key === 'arrowright' ? 1 : 0;
    const dy = key === 'arrowup' ? 1 : key === 'arrowdown' ? -1 : 0;
    if (this.isInterior(id)) {
      for (const phase of ['move', 'end'] as const) {
        this.onInteriorWall({ id, dx: dx * step, dy: dy * step, phase });
      }
      return;
    }
    const geometry = this.store.geometry();
    const frame = geometry ? wallFrame(geometry, id) : undefined;
    const along = frame ? dx * frame.nx + dy * frame.ny : 0;
    if (Math.abs(along) < 0.5) return;
    this.store.moveWall(id, step * Math.sign(along), 'move');
    this.store.moveWall(id, step * Math.sign(along), 'end');
  }

  /** Arrow keys slide the selected door or window 10 mm (100 mm with Shift) along its wall, by the arrow nearest it. */
  private nudgeOpening(id: string, key: string, far: boolean): void {
    const geometry = this.store.geometry();
    const o = geometry?.openings.find((x) => x.id === id);
    const frame = geometry && o ? wallFrame(geometry, o.wallId) : undefined;
    if (!o || !frame) return;
    const dx = key === 'arrowleft' ? -1 : key === 'arrowright' ? 1 : 0;
    const dy = key === 'arrowup' ? 1 : key === 'arrowdown' ? -1 : 0;
    const along = dx * frame.ux + dy * frame.uy;
    if (Math.abs(along) < 0.5) return;
    const offsetMm = o.offsetMm + (far ? 100 : 10) * Math.sign(along);
    for (const phase of ['move', 'end'] as const) this.onOpeningMoved({ id, offsetMm, phase });
  }

  /** An interior wall dragged on the plan: each step from where it was when the drag began, one undo step. */
  protected onInteriorWall(event: { id: string; dx: number; dy: number; phase: 'move' | 'end' }): void {
    if (!this.interiorDrag || this.interiorDrag.id !== event.id) {
      const base = this.store.geometry();
      if (!base) return;
      this.interiorDrag = { id: event.id, base };
      this.store.setGesture(true);
      this.structure$.set({ kind: 'wall', id: event.id });
    }
    const base = this.interiorDrag.base;
    this.store.editRoom(() => moveInteriorWall(base, event.id, event.dx, event.dy), `interior:${event.id}`);
    if (event.phase === 'end') {
      this.interiorDrag = null;
      this.store.setGesture(false);
      this.announce(`${this.wallName(event.id)} moved.`);
    }
  }

  /** Walls are drawn on the plan, so turning drawing on shows it (PLAN 18.4). */
  protected setDrawing(on: boolean): void {
    if (this.drawingWalls() === on) return;
    this.drawingWalls.set(on);
    if (on) {
      this.measuring.set(false);
      this.view.set('plan');
      if (this.narrow()) this.panel.set(null);
    }
    this.announce(
      on
        ? 'Drawing walls: click where a wall starts and where it ends. Press Escape or double-click to stop.'
        : 'Stopped drawing walls.',
    );
  }

  protected onWallDrawn(from: Point, to: Point): void {
    const length = Math.hypot(to.x - from.x, to.y - from.y);
    if (this.store.editRoom((g) => addInteriorWall(g, from, to)?.geometry ?? null)) {
      this.announce(`Wall drawn, ${formatLength(length, this.store.units())}.`);
    } else {
      this.store.say(
        'That wall cannot go there: it would leave the room or the room has as many walls as it can hold.',
      );
    }
  }

  protected addWall(): void {
    if (this.store.editRoom((g) => addInteriorWallInMiddle(g)?.geometry ?? null)) {
      this.announce('Added a 1 m wall in the middle of the room. Select it to size and move it.');
    } else {
      this.store.say('There is no room for another wall.');
    }
  }

  /** A new outline that keeps the room's width and length; openings that don't fit are listed (PLAN 18.4). */
  protected shapeRoom(shape: RoomShape): void {
    const before = this.store.geometry();
    let dropped: readonly string[] = [];
    const done = this.store.editRoom((g) => {
      const result = applyRoomShape(g, shape);
      dropped = result?.droppedOpeningIds ?? [];
      return result?.geometry ?? null;
    });
    if (!done) {
      this.store.say('The room cannot take that shape.');
      return;
    }
    const names = dropped.map((id) => {
      const o = before?.openings.find((x) => x.id === id);
      return o ? openingName(o).toLowerCase() : 'an opening';
    });
    const message = names.length
      ? `Room reshaped. Removed because it no longer fits: ${names.join(', ')}. Press Ctrl+Z to undo.`
      : 'Room reshaped.';
    this.store.say(message);
    this.announce(message);
  }

  protected setCeiling(heightMm: number): void {
    if (this.store.editRoom((g) => setCeilingHeight(g, heightMm))) {
      this.announce(`Ceiling height ${formatLength(heightMm, this.store.units())}.`);
    } else {
      this.store.say(
        `The ceiling cannot be ${formatLength(heightMm, this.store.units())}: lower the doors and windows first.`,
      );
    }
  }

  /** A door, window or archway on the selected wall, or the one with most space. */
  protected addOpening(choice: OpeningChoice, wallId: string | null = null): void {
    let added: { id: string; wallId: string; name: string } | null = null;
    const done = this.store.editRoom((g) => {
      const result = addOpeningAnywhere(g, choice.type, choice.style, wallId);
      const o = result?.geometry.openings.find((x) => x.id === result.openingId);
      if (o) added = { id: o.id, wallId: o.wallId, name: openingName(o) };
      return result?.geometry ?? null;
    });
    const what = added as { id: string; wallId: string; name: string } | null;
    if (done && what) {
      const index = (this.store.geometry()?.walls ?? []).findIndex((w) => w.id === what.wallId);
      // Selected, as in the house editor: with the wall still selected, Delete took the wall and not the window.
      this.selectOpening(what.id);
      this.announce(`Added a ${what.name.toLowerCase()} to wall ${index + 1}.`);
    } else {
      this.store.say('No wall has space for that. Make room on a wall, or make a wall longer.');
    }
  }

  protected openWizard(): void {
    this.wizardOpen.set(true);
    this.wizardDialog()?.nativeElement.showModal();
  }

  /** The wizard's room replaces this one in one step (one undo), after asking (PLAN 19.2). */
  protected async useWizardRoom(result: WizardResult): Promise<void> {
    this.wizardDialog()?.nativeElement.close();
    if (!(await this.confirmWizard().ask())) return;
    if (this.store.replaceRoom(result.geometry, result.scene)) {
      const message = 'Room replaced with the wizard’s. Press Ctrl+Z to undo.';
      this.store.say(message);
      this.announce(message);
    } else {
      this.store.say('The wizard’s room could not be used.');
    }
  }

  /** A Build entry chosen in Search. */
  protected runBuildEntry(id: string): void {
    const [kind, style] = id.split(':');
    if (id === 'room-wizard') {
      this.openWizard();
    } else if (id === 'draw-walls') {
      this.buildPage.set(null);
      this.panel.set('build');
      this.setDrawing(true);
    } else if (id === 'add-wall') {
      this.addWall();
    } else if (kind === 'shape' && (ROOM_SHAPES as readonly string[]).includes(style)) {
      this.shapeRoom(style as RoomShape);
    } else if (kind === 'door' || kind === 'window' || kind === 'passage') {
      this.addOpening({ type: kind as OpeningType, ...(style ? { style: style as OpeningStyle } : {}) });
    }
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
    this.myItems.touchRecent(catalogueItemId);
    if (this.narrow()) this.panel.set(null);
    this.announce(`Added ${this.store.catalogueById().get(catalogueItemId)?.name ?? 'the item'}.`);
  }

  protected onDrop(event: { catalogueItemId: string; at: { x: number; y: number } | null }): void {
    this.addItem(event.catalogueItemId, event.at ?? undefined);
  }

  protected onDrag(event: DragEvent3d): void {
    const closed = !this.inspectorOpen();
    // As in the house: what is dragged is selected, so its outline and distances show as it moves.
    if (this.store.selectedId() !== event.id) this.selectItem(event.id);
    this.store.dragTo(event.id, event.centre, event.phase);
    if (closed) this.draggedId.set(event.id);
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
    if (item?.locked) {
      this.store.say('It is locked in place. Unlock it first, then delete it.');
      return;
    }
    const name = item ? (item.label ?? this.store.catalogueById().get(item.catalogueItemId)?.name) : null;
    this.store.remove(id);
    this.announce(`Deleted ${name ?? 'the item'}. Press Ctrl+Z to undo.`);
  }

  protected onUnits(event: Event): void {
    this.store.setUnits((event.target as HTMLSelectElement).value as LengthUnits);
  }

  protected onFinishTabKey(event: KeyboardEvent): void {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const index = FINISH_TABS.findIndex((t) => t.id === this.finishTab());
    const step = event.key === 'ArrowRight' ? 1 : -1;
    const next = FINISH_TABS[(index + step + FINISH_TABS.length) % FINISH_TABS.length].id;
    this.finishTab.set(next);
    queueMicrotask(() => document.getElementById(`sc-finish-tab-${next}`)?.focus());
  }

  protected onKey(event: KeyboardEvent): void {
    // A wall or dimension line in the plan already handled it.
    if (event.defaultPrevented) return;
    const target = event.target;
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (keyBelongsToControl(target, key)) return;
    const selected = this.store.selectedItem();
    if (key === 'escape' && this.drawingWalls()) {
      this.setDrawing(false);
      return;
    }
    if (key === 'escape' && this.measuring() && !selected) {
      this.setMeasuring(false);
      return;
    }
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
    const structure = this.structureView();
    if (!selected && structure) {
      if (key === 'escape') {
        this.structure$.set(null);
        return;
      }
      if (isDeleteKey(key)) {
        event.preventDefault();
        if (this.view() === 'walk') this.store.say('Go to 3D or Plan to delete things.');
        else if (structure.kind === 'wall') this.removeWall(structure.id);
        else if (structure.kind === 'opening') this.deleteOpening(structure.id);
        else
          this.store.say(
            "This room is the whole project, so it can't be deleted here. Delete the project on its own page.",
          );
        return;
      }
      if (key.startsWith('arrow') && structure.kind !== 'room' && this.view() !== 'walk') {
        event.preventDefault();
        if (structure.kind === 'wall') this.nudgeWall(structure.id, key, event.shiftKey);
        else this.nudgeOpening(structure.id, key, event.shiftKey);
        return;
      }
    }
    // The walkthrough uses arrows and WASD to walk.
    if (!selected) return;
    if (this.view() === 'walk') {
      if (isDeleteKey(key)) this.store.say('Go to 3D or Plan to delete things.');
      return;
    }
    // Single-letter shortcuts act only while focus is in the plan or 3D view (WCAG 2.1.4), so speech input or stray
    // typing elsewhere on the page can't turn or lock the selection. Delete, arrows and Ctrl/⌘ shortcuts are not
    // character keys and work anywhere outside text fields.
    const inCanvas = target instanceof Element && target.closest('.canvas') !== null;
    if (isDeleteKey(key)) {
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
