import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  afterRenderEffect,
  computed,
  linkedSignal,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import {
  LucideBox,
  LucideChevronDown,
  LucideColumns2,
  LucideCopy,
  LucideDownload,
  LucideFileDown,
  LucideEye,
  LucideFootprints,
  LucideHammer,
  LucideEllipsis,
  LucideHeart,
  LucideLayers,
  LucideMap,
  LucideMaximize2,
  LucideMinimize2,
  LucidePaintRoller,
  LucidePencil,
  LucidePlus,
  LucideRedo2,
  LucideSave,
  LucideSearch,
  LucideSofa,
  LucideTrash2,
  LucideTrees,
  LucideUndo2,
  LucideX,
} from '@lucide/angular';
import {
  addInteriorWall,
  addInteriorWallInMiddle,
  addOpeningAnywhere,
  applyRoomShape,
  buildGeometry,
  distance,
  findGardenElement,
  formatLength,
  type GardenFence,
  type GardenPool,
  GARDEN,
  GEOMETRY_LIMITS,
  HOUSE_LIMITS,
  type HouseRoom,
  interiorWall,
  interiorWallLength,
  isOpenWall,
  type LengthUnits,
  moveGardenElement,
  moveInteriorWall,
  OUTDOOR_LIMITS,
  openingLabel,
  openingName,
  openWallOf,
  placedPolygon,
  type Point,
  rectangle,
  removeInteriorWall,
  removeOpening,
  ROOF_MATERIALS,
  type RoofType,
  roomSize,
  rotatePoint,
  setCeilingHeight,
  setInteriorWallLength,
  setInteriorWallThickness,
  stairStartLevel,
  type HouseStair,
  type StairPlacement,
  type StairType,
  toHouse,
  toRoom,
  trySetRoomSize,
  wallPieces,
} from '@spacecraft/planner/engine';
import {
  type GeometryEdit,
  LengthField,
  type OpeningChoice,
  PlanInspector,
} from '@spacecraft/planner/floorplan';
import { ProjectsApi } from '@spacecraft/projects/state';
import type { FloorPlanResponse, RoomGeometry, SceneDimensions, WallFinish } from '@spacecraft/shared/models';
import { Alert, Button, ConfirmDialog, FormField, Input } from '@spacecraft/shared/ui';
import { ActionRing } from './action-ring';
import { isDeleteKey, keyBelongsToControl } from './delete-key';
import { FinishesPanel } from './finishes-panel';
import { FurnishPanel } from './furnish-panel';
import { HouseBuildPanel, type NewRoomChoice } from './house-build-panel';
import { type HouseEditorSelection, HouseEditorStore } from './house-editor.store';
import { HouseInspector } from './house-inspector';
import { HousePlanView, type HousePlanGesture, type PlanBackdrop, type PlanDrawing } from './house-plan-view';
import { lineInRoom, roomForWall } from './house-wall-draw';
import { houseRingActions, houseRingName, houseRingPoints, houseRingShape } from './house-ring';
import { HouseView3d } from './house-view-3d';
import { ExportDialog } from './export/export-dialog';
import { furnitureLookup } from './export/export-content';
import { exportFileName, IMAGE_SAVER, shouldCaptureThumbnail } from './image-export';
import { ItemInspector } from './item-inspector';
import { MyItemsPanel } from './my-items-panel';
import { MyItemsStore } from './my-items.store';
import type { OpeningRow } from './opening-list';
import { RoomWizard, type WizardResult } from './room-wizard';
import { SearchPanel } from './search-panel';
import { type RingActionId, ringLayout } from './selection-ring';
import type { FlushesChanges } from './unsaved-design.guard';
import type { ComparePair } from './design-compare';
import type { PlannerPanel, PlannerViewMode } from './design-planner';
import { BUILD_ENTRIES } from './build-panel';
import { HouseOutdoorPanel, type OutdoorTool } from './house-outdoor-panel';
import { type GardenShape, type GardenShapeChange, HouseOutdoorInspector } from './house-outdoor-inspector';

type FinishTab = 'paint' | 'floor' | 'ceiling' | 'outside';

/** The middle of a drawn outline's bounds. */
function centroidOf(points: readonly Point[]): Point {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return {
    x: Math.round((Math.min(...xs) + Math.max(...xs)) / 2),
    y: Math.round((Math.min(...ys) + Math.max(...ys)) / 2),
  };
}

type ToolbarMenu = 'floors' | 'view' | 'version' | 'more';

const WALL_VIEWS = [
  { id: 'full', label: 'Full' },
  { id: 'cut', label: 'Cut away' },
  { id: 'low', label: 'Low' },
] as const;

/** The room planner's panels, and Outdoor (PLAN section 21.1). */
type HousePanel = PlannerPanel | 'outdoor';

const PANELS: readonly { readonly id: HousePanel; readonly label: string }[] = [
  { id: 'search', label: 'Search' },
  { id: 'build', label: 'Build' },
  { id: 'furnish', label: 'Furnish' },
  { id: 'outdoor', label: 'Outdoor' },
  { id: 'finishes', label: 'Finishes' },
  { id: 'mine', label: 'My items' },
];

const FINISH_TABS: readonly { readonly id: FinishTab; readonly label: string }[] = [
  { id: 'paint', label: 'Paint' },
  { id: 'floor', label: 'Floor' },
  { id: 'ceiling', label: 'Ceiling' },
  { id: 'outside', label: 'Outside' },
];

const ROOF_MATERIAL_NAMES: Record<(typeof ROOF_MATERIALS)[number], string> = {
  'roof-tiles': 'Clay tiles',
  'roof-metal': 'Metal sheets',
  'roof-slate': 'Slate',
  plain: 'Plain',
};

const NARROW_QUERY = '(max-width: 1099px)';
const NUDGE_MM = 10;
const NUDGE_FAR_MM = 100;

const A_STAIR: Record<StairType, string> = {
  straight: 'a straight stair',
  l: 'an L-shaped stair',
  u: 'a U-shaped stair',
  spiral: 'a spiral stair',
};

/**
 * The house editor (PLAN section 20.1, ADR-140): every room of a house on its floors, in 3D (orbit and walkthrough)
 * or as a plan of one floor, with the planner's rail of panels, the action ring and a side bar for what is selected.
 * The floors bar picks the edited floor and how much of the house shows around it. Edits to the whole house undo
 * one at a time and are saved together. The host page provides {@link HouseEditorStore} and sets `projectId`.
 */
@Component({
  selector: 'sc-house-editor',
  imports: [
    ActionRing,
    Alert,
    Button,
    ConfirmDialog,
    ExportDialog,
    FinishesPanel,
    FormField,
    FurnishPanel,
    HouseBuildPanel,
    HouseInspector,
    HouseOutdoorInspector,
    HouseOutdoorPanel,
    HousePlanView,
    HouseView3d,
    Input,
    ItemInspector,
    LengthField,
    MyItemsPanel,
    PlanInspector,
    RoomWizard,
    SearchPanel,
    LucideBox,
    LucideChevronDown,
    LucideColumns2,
    LucideCopy,
    LucideDownload,
    LucideFileDown,
    LucideEye,
    LucideFootprints,
    LucideHammer,
    LucideEllipsis,
    LucideHeart,
    LucideLayers,
    LucideMap,
    LucideMaximize2,
    LucideMinimize2,
    LucidePaintRoller,
    LucidePencil,
    LucidePlus,
    LucideRedo2,
    LucideSave,
    LucideSearch,
    LucideSofa,
    LucideTrash2,
    LucideTrees,
    LucideUndo2,
    LucideX,
  ],
  providers: [MyItemsStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['./design-planner.scss', './view-notice.scss'],
  styles: `
    /* An Outdoor tool drawing in the plan (PLAN section 21), with Undo point, Cancel and Done. */
    /*
     * The ring round the selection is placed by transform, which Chrome leaves out of the page's scroll width until
     * the next full layout: after a phone turns, the page could scroll sideways by the ring's old place.
     */
    .canvas {
      overflow-x: clip;
    }
    .drawing-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: var(--sc-space-2);
      padding: var(--sc-space-2) var(--sc-space-2) var(--sc-space-2) var(--sc-space-3);
      border-radius: var(--sc-radius-md);
      border: 1px solid var(--sc-color-accent-strong);
      background: color-mix(in srgb, var(--sc-color-accent) 10%, var(--sc-color-surface));
      font-size: var(--sc-text-sm, 0.875rem);
    }
    .drawing-bar p {
      margin: 0;
    }
    .drawing-bar__actions {
      display: flex;
      gap: var(--sc-space-1);
    }
    .toolbar {
      position: relative;
      gap: var(--sc-space-2);
    }
    /* A button with a small panel under it: the floors, what shows, the versions and the rest (ADR-157). */
    .menu {
      position: relative;
    }
    .menu__button {
      display: inline-flex;
      align-items: center;
      gap: var(--sc-space-2);
      min-height: 2.75rem;
      padding: 0 var(--sc-space-3);
      border: none;
      border-radius: var(--sc-radius-md);
      background: none;
      color: var(--sc-color-text);
      font: inherit;
      font-size: var(--sc-text-sm, 0.875rem);
      font-weight: 500;
      cursor: pointer;
    }
    .menu__button--icon {
      justify-content: center;
      width: 2.75rem;
      padding: 0;
    }
    .menu__text {
      max-width: 10rem;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .menu__button .menu__caret {
      width: 0.875rem;
      height: 0.875rem;
      color: var(--sc-color-text-muted);
    }
    .menu__button[aria-expanded='true'] {
      background: var(--sc-color-surface-sunken);
    }
    .menu__body {
      position: absolute;
      inset-block-start: calc(100% + var(--sc-space-2));
      inset-inline-start: 0;
      z-index: var(--sc-z-panel);
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: var(--sc-space-3);
      box-sizing: border-box;
      width: 18.5rem;
      padding: var(--sc-space-3);
      border: var(--sc-border-width) solid var(--sc-color-border);
      border-radius: var(--sc-radius-md);
      background: var(--sc-color-surface);
      box-shadow: var(--sc-shadow-md);
    }
    .menu__body[hidden] {
      display: none;
    }
    .menu--end .menu__body {
      inset-inline: auto 0;
    }
    .menu__title {
      margin: 0 0 calc(-1 * var(--sc-space-1));
      color: var(--sc-color-text-muted);
      font-size: var(--sc-text-xs, 0.75rem);
      font-weight: 600;
    }
    .menu__row {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: var(--sc-space-2);
    }
    .menu__field {
      display: grid;
      gap: var(--sc-space-1);
      color: var(--sc-color-text-muted);
      font-size: var(--sc-text-xs, 0.75rem);
      font-weight: 600;
    }
    .menu__field select {
      font-size: var(--sc-text-sm, 0.875rem);
      font-weight: 400;
    }
    .menu__item,
    .floor-list__item {
      display: flex;
      align-items: center;
      gap: var(--sc-space-2);
      width: 100%;
      min-height: 2.5rem;
      padding: 0 var(--sc-space-3);
      border: none;
      border-radius: var(--sc-radius-sm);
      background: none;
      color: var(--sc-color-text);
      font: inherit;
      font-size: var(--sc-text-sm, 0.875rem);
      text-align: start;
      cursor: pointer;
    }
    .menu__item + .menu__item {
      margin-block-start: calc(-1 * var(--sc-space-2));
    }
    .menu__item--danger {
      color: var(--sc-color-danger);
    }
    .menu__item:disabled {
      color: var(--sc-color-text-muted);
      cursor: default;
    }
    .floor-list {
      display: grid;
      gap: 0.125rem;
      max-height: 14rem;
      overflow-y: auto;
    }
    .floor-list__item[aria-selected='true'] {
      background: var(--sc-color-accent-soft);
      font-weight: 600;
    }
    .choice {
      display: flex;
      padding: 0.1875rem;
      border-radius: var(--sc-radius-md);
      background: var(--sc-color-surface-sunken);
    }
    .choice button {
      flex: 1;
      min-height: 2.25rem;
      padding: 0 var(--sc-space-1);
      border: none;
      border-radius: calc(var(--sc-radius-md) - 0.1875rem);
      background: none;
      color: var(--sc-color-text);
      font: inherit;
      font-size: var(--sc-text-sm, 0.875rem);
      cursor: pointer;
    }
    .choice button[aria-checked='true'] {
      background: var(--sc-color-surface);
      box-shadow: var(--sc-shadow-sm);
      font-weight: 600;
    }
    .switch {
      display: flex;
      align-items: center;
      justify-content: space-between;
      min-height: 2rem;
      font-size: var(--sc-text-sm, 0.875rem);
      cursor: pointer;
    }
    .switch input {
      appearance: none;
      position: relative;
      flex: none;
      width: 2.5rem;
      height: 1.5rem;
      margin: 0;
      border-radius: var(--sc-radius-pill);
      background: var(--sc-color-text-muted);
      cursor: pointer;
      transition: background-color 150ms ease-out;
    }
    .switch input::before {
      content: '';
      position: absolute;
      inset-block-start: 0.1875rem;
      inset-inline-start: 0.1875rem;
      width: 1.125rem;
      height: 1.125rem;
      border-radius: 50%;
      background: var(--sc-color-surface);
      transition: transform 150ms ease-out;
    }
    .switch input:checked {
      background: var(--sc-color-accent-strong);
    }
    .switch input:checked::before {
      transform: translateX(1rem);
    }
    .menu__button:focus-visible,
    .menu__item:focus-visible,
    .floor-list__item:focus-visible,
    .choice button:focus-visible,
    .switch input:focus-visible {
      outline: none;
      box-shadow: var(--sc-focus-ring);
    }
    @media (hover: hover) {
      .menu__button:hover,
      .menu__item:not(:disabled):hover,
      .floor-list__item:not([aria-selected='true']):hover {
        background: var(--sc-color-surface-sunken);
      }
    }
    /* On a phone a menu spans the toolbar, whichever button opened it. */
    @media (max-width: 699px) {
      .menu {
        position: static;
      }
      .menu__body,
      .menu--end .menu__body {
        inset-inline: 0;
        width: auto;
      }
      .toolbar__save {
        flex: 1 1 100%;
        min-width: 0;
      }
      .save-state {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        padding-inline-start: var(--sc-space-3);
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      /* The version's name is in its button's label and in its menu: here it would push Save off the row. */
      .toolbar__save .menu__text {
        display: none;
      }
      .menu__text {
        max-width: 7rem;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .switch input,
      .switch input::before {
        transition: none;
      }
    }
    .check {
      display: inline-flex;
      align-items: center;
      gap: var(--sc-space-1);
      font-size: var(--sc-text-sm, 0.875rem);
    }
    .outside {
      display: grid;
      gap: var(--sc-space-3);
    }
    .hint {
      margin: 0;
      font-size: var(--sc-text-sm, 0.875rem);
    }
    .version-dialog form {
      display: grid;
      gap: var(--sc-space-3);
    }
    .version-dialog__actions {
      display: flex;
      justify-content: flex-end;
      gap: var(--sc-space-2);
    }
  `,
  host: {
    '(document:keydown)': 'onKey($event)',
    '(document:pointerdown)': 'onPagePointer($event)',
    '(window:beforeunload)': 'onBeforeUnload($event)',
  },
  template: `
    @if (store.doc(); as doc) {
      <div class="toolbar" role="toolbar" aria-label="House editor tools">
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

        <!-- Each menu's contents stay in the page, hidden, so its button's aria-controls always points at them. -->
        <div class="menu">
          <button
            class="menu__button"
            type="button"
            id="sc-menu-floors"
            aria-controls="sc-menu-floors-body"
            [attr.aria-expanded]="menu() === 'floors'"
            [attr.aria-label]="'Floors: ' + (floor()?.name ?? '')"
            (click)="toggleMenu('floors')"
          >
            <svg lucideLayers aria-hidden="true"></svg>
            <span class="menu__text">{{ floor()?.name }}</span>
            <svg class="menu__caret" lucideChevronDown aria-hidden="true"></svg>
          </button>
          <div
            id="sc-menu-floors-body"
            class="menu__body"
            role="group"
            aria-label="Floors"
            [hidden]="menu() !== 'floors'"
          >
            <div class="floor-list" role="tablist" aria-label="Floor" aria-orientation="vertical">
              @for (f of floorsTopDown(); track f.level) {
                <button
                  class="floor-list__item"
                  type="button"
                  role="tab"
                  [id]="'sc-floor-' + f.level"
                  [attr.aria-selected]="f.level === store.level()"
                  [attr.tabindex]="f.level === store.level() ? 0 : -1"
                  (click)="setLevel(f.level); closeMenu()"
                  (keydown)="onFloorKey($event)"
                >
                  {{ f.name }}
                </button>
              }
            </div>
            <div class="menu__row">
              <button
                scButton="secondary"
                size="sm"
                type="button"
                [disabled]="store.floors().length >= maxFloors"
                (click)="addFloor('above')"
              >
                <svg lucidePlus aria-hidden="true"></svg> Floor above
              </button>
              <button
                scButton="secondary"
                size="sm"
                type="button"
                [disabled]="store.floors().length >= maxFloors"
                (click)="addFloor('below')"
              >
                <svg lucidePlus aria-hidden="true"></svg> Floor below
              </button>
            </div>
            @if (floor(); as f) {
              <sc-length-field
                label="Floor height"
                [valueMm]="f.heightMm"
                [units]="units()"
                [minMm]="limits.minFloorHeightMm"
                [maxMm]="limits.maxFloorHeightMm"
                (committed)="store.updateFloor(f.level, { heightMm: $event })"
              />
              @if (f.level !== 0 && store.roomsOnLevel().length === 0) {
                <button scButton="ghost" size="sm" type="button" (click)="store.removeFloor(f.level)">
                  Remove this floor
                </button>
              }
            }
          </div>
        </div>

        @if (view() !== 'plan') {
          <div class="menu">
            <button
              class="menu__button"
              type="button"
              id="sc-menu-view"
              aria-controls="sc-menu-view-body"
              [attr.aria-expanded]="menu() === 'view'"
              (click)="toggleMenu('view')"
            >
              <svg lucideEye aria-hidden="true"></svg>
              <span class="menu__text">Show</span>
              <svg class="menu__caret" lucideChevronDown aria-hidden="true"></svg>
            </button>
            <div
              id="sc-menu-view-body"
              class="menu__body"
              role="group"
              aria-label="What the 3D view shows"
              [hidden]="menu() !== 'view'"
            >
              <p class="menu__title" id="sc-show-walls">Walls</p>
              <div class="choice" role="radiogroup" aria-labelledby="sc-show-walls">
                @for (w of wallViews; track w.id) {
                  <button
                    type="button"
                    role="radio"
                    [attr.aria-checked]="store.show().walls === w.id"
                    (click)="store.setShow({ walls: w.id })"
                  >
                    {{ w.label }}
                  </button>
                }
              </div>
              <label class="switch">
                Roofs
                <input
                  type="checkbox"
                  role="switch"
                  [checked]="store.show().showRoofs"
                  (change)="store.setShow({ showRoofs: checked($event) })"
                />
              </label>
              <label class="switch">
                Floors above
                <input
                  type="checkbox"
                  role="switch"
                  [checked]="store.show().showAbove"
                  (change)="store.setShow({ showAbove: checked($event) })"
                />
              </label>
              <label class="switch">
                Evening light
                <input
                  type="checkbox"
                  role="switch"
                  [checked]="evening()"
                  (change)="store.setLighting(checked($event) ? 'evening' : 'day')"
                />
              </label>
            </div>
          </div>
        }

        <div class="toolbar__save">
          <span class="save-state sc-muted" aria-live="polite" data-testid="save-state">{{
            saveState()
          }}</span>
          <div class="menu menu--end">
            <button
              class="menu__button"
              type="button"
              id="sc-menu-version"
              aria-controls="sc-menu-version-body"
              [attr.aria-expanded]="menu() === 'version'"
              [attr.aria-label]="'Versions: ' + (store.versionName() ?? '')"
              (click)="toggleMenu('version')"
            >
              <svg lucideCopy aria-hidden="true"></svg>
              <span class="menu__text">{{ store.versionName() }}</span>
              <svg class="menu__caret" lucideChevronDown aria-hidden="true"></svg>
            </button>
            <div
              id="sc-menu-version-body"
              class="menu__body"
              role="group"
              aria-label="Versions"
              [hidden]="menu() !== 'version'"
            >
              <label class="menu__field">
                Open version
                <select
                  class="toolbar__select"
                  data-testid="house-version"
                  [value]="store.versionId()"
                  (change)="openVersion(text($event))"
                >
                  @for (v of store.versions(); track v.id) {
                    <option [value]="v.id" [selected]="v.id === store.versionId()">{{ v.name }}</option>
                  }
                </select>
              </label>
              <button class="menu__item" type="button" (click)="closeMenu(); openVersionDialog('new')">
                <svg lucidePlus aria-hidden="true"></svg> New version
              </button>
              @if (store.versions().length > 1) {
                <button class="menu__item" type="button" (click)="closeMenu(); openCompare()">
                  <svg lucideColumns2 aria-hidden="true"></svg> Compare
                </button>
              }
              @if (!store.isCurrentState()) {
                <button class="menu__item" type="button" (click)="closeMenu(); openVersionDialog('rename')">
                  <svg lucidePencil aria-hidden="true"></svg> Rename
                </button>
                <button
                  class="menu__item menu__item--danger"
                  type="button"
                  (click)="closeMenu(); deleteVersion()"
                >
                  <svg lucideTrash2 aria-hidden="true"></svg> Delete version
                </button>
              }
            </div>
          </div>
          <div class="menu menu--end">
            <button
              class="menu__button menu__button--icon"
              type="button"
              id="sc-menu-more"
              aria-controls="sc-menu-more-body"
              aria-label="More"
              title="More"
              [attr.aria-expanded]="menu() === 'more'"
              (click)="toggleMenu('more')"
            >
              <svg lucideEllipsis aria-hidden="true"></svg>
            </button>
            <div
              id="sc-menu-more-body"
              class="menu__body"
              role="group"
              aria-label="More"
              [hidden]="menu() !== 'more'"
            >
              <button
                class="menu__item"
                type="button"
                title="Save the plans and 3D pictures as a PDF, a Word document or images"
                (click)="closeMenu(); openExport()"
              >
                <svg lucideFileDown aria-hidden="true"></svg> Export project
              </button>
              <button
                class="menu__item"
                type="button"
                title="Save the current view as an image"
                [disabled]="exporting()"
                (click)="closeMenu(); exportView()"
              >
                <svg lucideDownload aria-hidden="true"></svg> Export image
              </button>
              <p class="menu__title" id="sc-units">Units</p>
              <div class="choice" role="radiogroup" aria-labelledby="sc-units">
                <button
                  type="button"
                  role="radio"
                  [attr.aria-checked]="units() === 'metric'"
                  (click)="units.set('metric')"
                >
                  Metres
                </button>
                <button
                  type="button"
                  role="radio"
                  [attr.aria-checked]="units() === 'imperial'"
                  (click)="units.set('imperial')"
                >
                  Feet, inches
                </button>
              </div>
            </div>
          </div>
          <button
            scButton
            size="sm"
            type="button"
            title="Save (Ctrl+S)"
            [disabled]="!store.dirty() || store.saving() || !!store.stale() || store.problems().length > 0"
            (click)="store.save()"
          >
            <svg lucideSave aria-hidden="true"></svg> Save
          </button>
        </div>
      </div>

      @if (store.stale()) {
        <sc-alert tone="info">
          Part of this house was saved on another device since you opened it.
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
                @case ('outdoor') {
                  <svg lucideTrees aria-hidden="true"></svg>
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
                    [buildEntries]="noBuildEntries"
                    [units]="units()"
                    [resolveUrl]="resolveMedia"
                    [favourites]="myItems.favouriteIds()"
                    (added)="addItem($event)"
                    (favourite)="toggleFavourite($event)"
                  />
                }
                @case ('build') {
                  <sc-house-build-panel
                    [units]="units()"
                    [hasFloorAbove]="hasFloorAbove()"
                    [stairsFrom]="stairsFrom()"
                    [items]="store.catalogue()"
                    [resolveUrl]="resolveMedia"
                    [favourites]="myItems.favouriteIds()"
                    [openingTarget]="openingTarget()?.name ?? null"
                    (room)="createRoom($event)"
                    (opening)="buildOpening($event)"
                    (drawWalls)="startWalls()"
                    (addWall)="addWall()"
                    (floorAbove)="addFloorAboveStairs()"
                    (added)="addItem($event)"
                    (favourite)="toggleFavourite($event)"
                    (wizard)="openWizard()"
                    (stair)="addStair($event)"
                    (roof)="coverHouse($event)"
                  />
                }
                @case ('furnish') {
                  <sc-furnish-panel
                    [items]="store.catalogue()"
                    [units]="units()"
                    [resolveUrl]="resolveMedia"
                    [favourites]="myItems.favouriteIds()"
                    (added)="addItem($event)"
                    (favourite)="toggleFavourite($event)"
                  />
                }
                @case ('outdoor') {
                  <sc-house-outdoor-panel
                    [plot]="store.plot()"
                    [items]="store.catalogue()"
                    [level]="store.level()"
                    [units]="units()"
                    [resolveUrl]="resolveMedia"
                    [favourites]="myItems.favouriteIds()"
                    [canTrace]="!!plotTracePlan()"
                    (tool)="startTool($event)"
                    (plotSize)="setPlotSize($event.widthMm, $event.depthMm)"
                    (editPlot)="editPlot()"
                    (groundMode)="setGroundMode($event)"
                    (groundCover)="store.setGroundCover($event)"
                    (tilt)="tilt($event.towardsDeg, $event.gradient)"
                    (smooth)="store.smoothGround(); announce('Ground smoothed.')"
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
                    @if (finishTab() === 'outside') {
                      <div class="outside">
                        <sc-form-field label="Outside walls">
                          <input
                            scInput
                            type="color"
                            [value]="doc.finishes.outsideWalls.colour"
                            (change)="store.setOutsideWalls(text($event).toUpperCase())"
                          />
                        </sc-form-field>
                        <sc-form-field label="Roof material">
                          <select
                            scInput
                            [value]="doc.finishes.roof.materialId"
                            (change)="store.setRoofFinish(text($event), doc.finishes.roof.colour)"
                          >
                            @for (m of roofMaterials; track m) {
                              <option [value]="m" [selected]="m === doc.finishes.roof.materialId">
                                {{ roofMaterialNames[m] }}
                              </option>
                            }
                          </select>
                        </sc-form-field>
                        <sc-form-field label="Roof colour">
                          <input
                            scInput
                            type="color"
                            [value]="doc.finishes.roof.colour"
                            (change)="
                              store.setRoofFinish(doc.finishes.roof.materialId, text($event).toUpperCase())
                            "
                          />
                        </sc-form-field>
                        <p class="sc-muted hint">
                          The outside of the house and its roof belong to this version.
                        </p>
                      </div>
                    } @else if (finishRoom(); as r) {
                      <p class="sc-muted hint">
                        {{ finishRoomId() ? r.name : 'Every room on ' + (floor()?.name ?? 'this floor') }}
                      </p>
                      <sc-finishes-panel
                        [tab]="$any(finishTab())"
                        [scene]="doc.scenes[r.id]"
                        [walls]="finishRoomId() ? finishWalls() : []"
                        [photoWalls]="photoWalls()"
                        [recent]="store.recentColours()"
                        (painted)="paint($event.wallId, $event.finish)"
                        (floorChanged)="setFlooring($event.materialId, $event.rotationDeg)"
                        (ceilingChanged)="setCeiling($event)"
                      />
                      @if (!finishRoomId() && finishTab() !== 'paint') {
                        <p class="sc-muted hint">Select a room to change its {{ finishTab() }}.</p>
                      }
                    } @else {
                      <p class="sc-muted hint">Add a room to this floor to paint it.</p>
                    }
                  </div>
                }
                @case ('mine') {
                  <sc-my-items-panel
                    [items]="store.catalogue()"
                    [recent]="myItems.recent()"
                    [favourites]="myItems.favouriteIds()"
                    [favouriteOrder]="myItems.favourites()"
                    [units]="units()"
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
          @if (drawing(); as d) {
            <div class="drawing-bar" role="status" data-testid="drawing-bar">
              <p>
                {{ d.prompt }}
                @if (d.mode === 'line' || d.mode === 'outline') {
                  ({{ draft().length }} {{ draft().length === 1 ? 'point' : 'points' }})
                }
              </p>
              <div class="drawing-bar__actions">
                @if (d.mode === 'line' || d.mode === 'outline') {
                  <button
                    scButton="ghost"
                    size="sm"
                    type="button"
                    [disabled]="draft().length === 0"
                    (click)="draft.set(draft().slice(0, -1))"
                  >
                    Undo point
                  </button>
                }
                <button scButton="ghost" size="sm" type="button" (click)="cancelTool()">
                  {{ d.mode === 'point' || d.mode === 'wall' ? 'Done' : 'Cancel' }}
                </button>
                @if (d.mode === 'line' || d.mode === 'outline') {
                  <button
                    scButton
                    size="sm"
                    type="button"
                    [disabled]="draft().length < minDraft()"
                    (click)="finishTool()"
                    data-testid="drawing-done"
                  >
                    Done
                  </button>
                }
              </div>
            </div>
          }
          <!-- Over the top of the view: under it, the message was below the fold (and behind a phone's sheet). -->
          @if (store.notice(); as notice) {
            <div class="notice-place">
              <div class="notice" role="status">
                <p>{{ notice }}</p>
                @if (nextStep(); as next) {
                  <button scButton size="sm" type="button" data-testid="notice-action" (click)="next.run()">
                    {{ next.label }}
                  </button>
                }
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
            <sc-house-plan-view
              class="stage"
              [house]="doc"
              [level]="store.level()"
              [catalogue]="store.catalogueById()"
              [selection]="store.selection()"
              [warned]="store.warned()"
              [units]="units()"
              [drawing]="drawing()"
              [draft]="draft()"
              [backdrop]="tool()?.kind === 'trace-plot' ? backdrop() : null"
              (selected)="select($event)"
              (gesture)="onGesture($event)"
              (dropped)="onDrop($event)"
              (drawPoint)="onDrawPoint($event)"
              (drawDone)="finishTool()"
              (addCorner)="store.addPlotCorner($event)"
              (viewChanged)="onViewChanged()"
            />
          } @else {
            <sc-house-view-3d
              class="stage"
              [house]="doc"
              [catalogue]="store.catalogueById()"
              [level]="store.level()"
              [show]="store.show()"
              [selection]="store.selection()"
              [warned]="store.warned()"
              [textureUrls]="textureUrls()"
              [mode]="view() === 'walk' ? 'walk' : 'orbit'"
              [resolveUrl]="resolveMedia"
              (selected)="select($event)"
              (gesture)="onGesture($event)"
              (dropped)="onDrop($event)"
              (levelChanged)="store.setLevel($event)"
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
          @if (store.warned().size > 0) {
            <p class="badge" role="status">
              {{ store.warned().size }}
              {{ store.warned().size === 1 ? 'thing needs' : 'things need' }} attention: outlined in red, they
              overlap, stick out of their room or past the plot, or stand on a stair or its opening.
            </p>
          }
          @if (store.problems().length > 0) {
            <div class="problems" role="status">
              <p class="problems__title">This house can't be saved yet:</p>
              <ul>
                @for (p of store.problems().slice(0, 3); track $index) {
                  <li>{{ p }}</li>
                }
              </ul>
            </div>
          }
        </div>

        @if (inspectorOpen()) {
          <aside class="inspector" [attr.aria-label]="inspectorLabel()">
            <button
              class="inspector__close"
              scButton="ghost"
              size="sm"
              type="button"
              aria-label="Close the side bar"
              title="Deselect (Esc)"
              (click)="store.select(null)"
            >
              <svg lucideX aria-hidden="true"></svg>
            </button>
            @if (store.selectedItem(); as item) {
              @if (itemSelection(); as s) {
                <sc-item-inspector
                  [item]="item"
                  [catalogue]="store.catalogueById().get(item.catalogueItemId) ?? null"
                  [units]="units()"
                  [warning]="
                    store.warned().has(s.roomId + '/' + s.itemId)
                      ? s.roomId === garden
                        ? 'It overlaps something, stands in a pool or reaches past the plot.'
                        : 'It overlaps another item or sticks out of the room.'
                      : null
                  "
                  [choices]="store.catalogue()"
                  (variant)="store.setItemVariant(s.roomId, s.itemId, $event)"
                  (renamed)="store.setItemLabel(s.roomId, s.itemId, $event)"
                  (resized)="resize(s.roomId, s.itemId, $event)"
                  (resetSize)="store.resetItemSize(s.roomId, s.itemId)"
                  (rotateBy)="store.rotateItemBy(s.roomId, s.itemId, $event)"
                  (rotation)="setItemRotation(s.roomId, s.itemId, $event)"
                  (elevation)="store.setItemElevation(s.roomId, s.itemId, $event)"
                  (lockToggled)="store.toggleItemLock(s.roomId, s.itemId)"
                  (duplicated)="store.duplicateItem(s.roomId, s.itemId)"
                  (removed)="removeItem(s.roomId, s.itemId)"
                />
              }
            } @else if (wallOrOpening(); as w) {
              <sc-plan-inspector
                [geometry]="w.room.geometry"
                [selection]="w.selection"
                [units]="units()"
                [wallLabels]="w.labels"
                (edited)="onRoomEdited(w.room.id, $event)"
                (selected)="onPlanSelection(w.room.id, $event)"
                (wallRemoved)="removeWall(w.room.id, $event)"
                (said)="$event && store.say($event)"
              />
            } @else if (outdoorSelection(); as o) {
              <sc-house-outdoor-inspector
                [plot]="o.plot"
                [height]="o.height"
                [shape]="o.shape"
                [garden]="store.garden()"
                [sloped]="store.plot()?.ground?.mode === 'sloped'"
                [warning]="
                  o.warned ? 'It overlaps something, lies in a pool or reaches past the plot.' : null
                "
                [units]="units()"
                (removeCorner)="store.removePlotCorner($event)"
                (removeArea)="store.removeCoverArea($event); announce('Area removed. Press Ctrl+Z to undo.')"
                (heightChanged)="o.height && store.setHeightPointHeight(o.height.id, $event)"
                (changed)="changeShape($event)"
                (duplicated)="duplicateShape()"
                (removed)="removeSelected()"
              />
            } @else {
              <sc-house-inspector
                [insideWall]="insideWall()"
                (wallLength)="setInsideWallLength($event)"
                (wallThickness)="setInsideWallThickness($event)"
                [room]="store.selection()?.kind === 'room' ? store.selectedRoom() : null"
                [stair]="store.selectedStair()"
                [roof]="store.selectedRoof()"
                [floors]="store.floors()"
                [units]="units()"
                (renamed)="renameRoom($event)"
                (movedToFloor)="moveRoomToFloor($event)"
                (resized)="resizeRoom($event.axis, $event.sizeMm)"
                (ceiling)="setRoomCeiling($event)"
                (turned)="turnSelected()"
                (removed)="removeSelected()"
                [openings]="roomOpenings()"
                (openingPicked)="pickOpening($event)"
                (openingRemoved)="removeListed($event)"
                (stairChanged)="changeStair($event)"
                (stairTurned)="turnStair(1)"
                (roofChanged)="store.updateRoof($event)"
              />
            }
          </aside>
        }
      </div>
      <p class="sc-visually-hidden" aria-live="polite">{{ announcement() }}</p>
    } @else if (store.loading()) {
      <p class="sc-muted loading">Loading the house…</p>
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
            purpose="room"
            [units]="units()"
            [initialCeilingMm]="defaultCeiling()"
            (finished)="useWizardRoom($event)"
          />
        </div>
      }
    </dialog>

    <dialog
      #versionDialog
      class="version-dialog"
      aria-labelledby="sc-version-dialog-title"
      (close)="versionMode.set(null)"
    >
      @if (versionMode(); as mode) {
        <div class="sc-dialog__body">
          <h2 id="sc-version-dialog-title">
            {{ mode === 'new' ? 'New version of the house' : 'Rename this version' }}
          </h2>
          <form (submit)="$event.preventDefault(); submitVersion()">
            <sc-form-field label="Name">
              <input
                scInput
                type="text"
                maxlength="100"
                required
                [value]="versionName()"
                (input)="versionName.set(text($event))"
                data-testid="version-name"
              />
            </sc-form-field>
            @if (mode === 'new') {
              <label class="check">
                <input
                  type="checkbox"
                  [checked]="versionCopy()"
                  (change)="versionCopy.set(checked($event))"
                />
                Start from a copy of {{ store.versionName() }}
              </label>
            }
            <div class="version-dialog__actions">
              <button scButton="ghost" type="button" (click)="versionDialog.close()">Cancel</button>
              <button scButton type="submit" [disabled]="!versionName().trim()">
                {{ mode === 'new' ? 'Make version' : 'Rename' }}
              </button>
            </div>
          </form>
        </div>
      }
    </dialog>

    <sc-confirm-dialog #confirmDelete heading="Delete this?" confirmLabel="Delete" tone="danger">
      <p>{{ confirmText() }}</p>
    </sc-confirm-dialog>
  `,
})
export class HouseEditor implements FlushesChanges {
  readonly projectId = input.required<string>();
  /** The version to open; the current state when null. */
  readonly versionId = input<string | null>(null);
  /** A room to start on (a room's "Furnish and decorate"): its floor, selected. */
  readonly roomId = input<string | null>(null);
  /** Compare was pressed: the host opens the compare page for this pair of versions. */
  readonly compare = output<ComparePair>();

  protected readonly store = inject(HouseEditorStore);
  protected readonly myItems = inject(MyItemsStore);
  private readonly api = inject(ProjectsApi);
  private readonly saver = inject(IMAGE_SAVER);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly document = inject(DOCUMENT);

  protected readonly panels = PANELS;
  protected readonly finishTabs = FINISH_TABS;
  protected readonly wallViews = WALL_VIEWS;
  protected readonly noBuildEntries = BUILD_ENTRIES.filter(() => false);
  protected readonly limits = HOUSE_LIMITS;
  protected readonly maxFloors = HOUSE_LIMITS.maxFloors;
  protected readonly roofMaterials = ROOF_MATERIALS;
  protected readonly roofMaterialNames = ROOF_MATERIAL_NAMES;

  protected readonly view = signal<PlannerViewMode>('orbit');
  protected readonly panel = signal<HousePanel | null>('build');
  protected readonly railFocus = signal<HousePanel>('build');
  protected readonly garden = GARDEN;
  /** An Outdoor tool running in the plan, and the points placed so far (PLAN section 21). */
  protected readonly tool = signal<OutdoorTool | { readonly kind: 'wall' } | null>(null);
  protected readonly draft = signal<readonly Point[]>([]);
  protected readonly finishTab = signal<FinishTab>('paint');
  protected readonly units = signal<LengthUnits>('metric');
  protected readonly narrow = signal(false);
  protected readonly announcement = signal('');
  protected readonly exporting = signal(false);
  protected readonly wizardOpen = signal(false);
  protected readonly versionMode = signal<'new' | 'rename' | null>(null);
  /** The toolbar menu that is open, if any (ADR-157). */
  protected readonly menu = signal<ToolbarMenu | null>(null);
  /** The panel is wider (more tiles across) on wide screens. */
  protected readonly expanded = signal(false);
  protected readonly versionName = signal('');
  protected readonly versionCopy = signal(true);
  protected readonly confirmText = signal('');
  protected readonly viewTick = signal(0);

  /** The view was redrawn. The ring follows it, except in a drag, when there is none to place. */
  protected onViewChanged(): void {
    if (!this.store.gesture()) this.viewTick.update((n) => n + 1);
  }

  private readonly view3d = viewChild(HouseView3d);
  private readonly planView = viewChild(HousePlanView);
  private readonly finishesPanel = viewChild(FinishesPanel);
  private readonly wizardDialog = viewChild<ElementRef<HTMLDialogElement>>('wizardDialog');
  private readonly exportDialog = viewChild.required(ExportDialog);
  private readonly versionDialog = viewChild<ElementRef<HTMLDialogElement>>('versionDialog');
  private readonly confirmDelete = viewChild.required<ConfirmDialog>('confirmDelete');

  protected readonly panelTitle = computed(() => PANELS.find((p) => p.id === this.panel())?.label ?? '');
  protected readonly floorsTopDown = computed(() => [...this.store.floors()].reverse());
  protected readonly floor = computed(
    () => this.store.floors().find((f) => f.level === this.store.level()) ?? null,
  );
  protected readonly hasFloorAbove = computed(() =>
    this.store.floors().some((f) => f.level === this.store.level() + 1),
  );
  /** The floor below, when that is where a stair added here starts (the top floor has nothing to climb to). */
  protected readonly stairsFrom = computed(() => {
    const level = stairStartLevel(this.store.floors(), this.store.rooms(), this.store.level());
    return level === this.store.level() ? null : this.floorName(level);
  });
  /** The button in the message: what would do what was asked. It goes when the message does. */
  protected readonly nextStep = computed(() => {
    const step = this.suggested();
    return step && step.notice === this.store.notice() ? step : null;
  });
  private readonly suggested = signal<{ notice: string; label: string; run: () => void } | null>(null);
  protected readonly evening = computed(() => {
    const doc = this.store.doc();
    const first = doc ? Object.values(doc.scenes)[0] : undefined;
    return first?.lighting.mode === 'evening';
  });
  protected readonly defaultCeiling = computed(() =>
    Math.min(2500, (this.floor()?.heightMm ?? 2800) - HOUSE_LIMITS.slabMm),
  );

  protected readonly itemSelection = computed(() => {
    const s = this.store.selection();
    return s?.kind === 'item' ? s : null;
  });

  /** A wall or a door/window: the room's own bar, as in the room planner. */
  protected readonly wallOrOpening = computed(() => {
    const s = this.store.selection();
    const room = this.store.selectedRoom();
    if (!room || (s?.kind !== 'wall' && s?.kind !== 'opening')) return null;
    const selection =
      s.kind === 'wall'
        ? { kind: 'wall' as const, id: s.wallId }
        : { kind: 'opening' as const, id: s.openingId };
    const exists =
      s.kind === 'wall'
        ? room.geometry.walls.some((w) => w.id === s.wallId)
        : room.geometry.openings.some((o) => o.id === s.openingId);
    if (!exists) return null;
    return {
      room,
      selection,
      labels: new Map(room.geometry.walls.map((w, i) => [w.id, `wall ${i + 1} of ${room.name}`])),
    };
  });

  /** A wall drawn inside a room (ADR-158). */
  protected readonly insideWall = computed(() => {
    const s = this.store.selection();
    const room = this.store.selectedRoom();
    if (s?.kind !== 'wall' || !room) return null;
    const index = (room.geometry.interiorWalls ?? []).findIndex((w) => w.id === s.wallId);
    const wall = room.geometry.interiorWalls?.[index];
    return wall
      ? {
          room,
          wall,
          name: `Inside wall ${index + 1} of ${room.name}`,
          lengthMm: Math.round(interiorWallLength(wall)),
          thicknessMm: wall.thicknessMm,
        }
      : null;
  });

  /** The plot, a height point or a garden shape, for the outdoor side bar. */
  protected readonly outdoorSelection = computed(() => {
    const s = this.store.selection();
    const plot = this.store.plot();
    if (s?.kind === 'plot' && plot) return { plot, height: null, shape: null, warned: false };
    if (s?.kind === 'height') {
      const height = plot?.ground.points.find((p) => p.id === s.id);
      return height ? { plot: null, height, shape: null, warned: false } : null;
    }
    if (s?.kind === 'garden') {
      const garden = this.store.garden();
      const found = garden ? findGardenElement(garden, s.id) : null;
      if (!found || found.kind !== s.gardenKind) return null;
      return {
        plot: null,
        height: null,
        shape: { kind: found.kind, element: found.element } as GardenShape,
        warned: this.store.warned().has(`${GARDEN}/${s.id}`),
      };
    }
    return null;
  });

  /**
   * The side bar, held as it is while a finger or button is down in the view: opening it narrows the view, which
   * re-frames the plan under the pointer, and a drag that began by selecting an item then carried it metres away.
   * Nor does it open for an item just dragged: the view would narrow the moment the item was let go, and the item slide
   * off from where it was put (on a phone, the bar would cover it). A click on the item opens it.
   */
  protected readonly inspectorOpen = linkedSignal<{ wanted: boolean; pressing: boolean }, boolean>({
    source: () => ({
      wanted: this.inspectorWanted() && this.draggedKey() !== this.selectionKey(),
      pressing: this.pressing(),
    }),
    computation: (now, before) => (now.pressing && before ? before.value : now.wanted),
  });
  /** The item last dragged with the side bar closed, as {@link selectionKey}; null once anything is selected again. */
  private readonly draggedKey = signal<string | null>(null);
  /** A pointer is down in the plan or 3D view. */
  protected readonly pressing = signal(false);

  private readonly inspectorWanted = computed(() => {
    const s = this.store.selection();
    if (!s) return false;
    if (s.kind === 'plot' || s.kind === 'height' || s.kind === 'garden') return !!this.outdoorSelection();
    if (s.kind === 'item') return !!this.store.selectedItem();
    if (s.kind === 'stair') return !!this.store.selectedStair();
    if (s.kind === 'roof') return !!this.store.selectedRoof();
    if (s.kind === 'room') return !!this.store.selectedRoom();
    return !!this.wallOrOpening() || !!this.insideWall();
  });

  protected readonly inspectorLabel = computed(() => {
    const kind = this.store.selection()?.kind;
    return kind === 'item'
      ? 'Selected item'
      : kind === 'room'
        ? 'Selected room'
        : kind === 'wall'
          ? 'Selected wall'
          : kind === 'opening'
            ? 'Selected door or window'
            : kind === 'stair'
              ? 'Selected stair'
              : kind === 'plot'
                ? 'The plot'
                : kind === 'height'
                  ? 'Selected height point'
                  : kind === 'garden'
                    ? 'Selected garden feature'
                    : 'Selected roof';
  });

  /** The room Finishes paints: the selected one, or (paint only) every room on the floor. */
  protected readonly finishRoomId = computed(() => {
    const room = this.store.selectedRoom();
    return room && room.floorLevel === this.store.level() ? room.id : null;
  });
  protected readonly finishRoom = computed(() => {
    const id = this.finishRoomId();
    return id ? this.store.selectedRoom() : (this.store.roomsOnLevel()[0] ?? null);
  });
  protected readonly finishWalls = computed(() => {
    const g = this.store.selectedRoom()?.geometry;
    return [
      ...(g?.walls ?? []).map((w, i) => ({ id: w.id, label: `Wall ${i + 1}` })),
      ...(g?.interiorWalls ?? []).map((w, i) => ({ id: w.id, label: `Inside wall ${i + 1}` })),
    ];
  });
  protected readonly photoWalls = computed(() => {
    const id = this.finishRoomId();
    return new Set(id ? (this.store.textures()[id] ?? []).map((t) => t.wallId) : []);
  });

  protected readonly textureUrls = computed(() => {
    const out = new Map<string, Map<string, string>>();
    for (const [roomId, list] of Object.entries(this.store.textures())) {
      const urls = new Map<string, string>();
      for (const t of list) {
        const url = this.api.mediaUrl(t.url);
        if (url) urls.set(t.wallId, url);
      }
      if (urls.size) out.set(roomId, urls);
    }
    return out;
  });

  protected readonly saveState = computed(() => {
    const s = this.store;
    if (s.stale()) return 'Not saved: changed on another device';
    if (s.saving()) return 'Saving…';
    if (s.dirty() && s.problems().length > 0) return 'Not saved: see below';
    if (s.dirty() && s.error()) return 'Not saved';
    if (s.dirty()) return 'Unsaved changes';
    return s.lastSavedAt() ? 'Saved' : 'All changes saved';
  });

  // ---- The action ring ----

  private readonly selectionKey = computed(() => {
    const s = this.store.selection();
    return s ? JSON.stringify(s) : null;
  });
  private readonly ringClosed = signal<string | null>(null);
  private readonly newSelectionOpensRing = effect(() => {
    this.selectionKey();
    untracked(() => this.ringClosed.set(null));
  });
  private readonly sheetCover = signal(0);

  protected readonly ring = computed(() => {
    const s = this.store.selection();
    const doc = this.store.doc();
    this.viewTick();
    if (!s || !doc || this.store.gesture() || this.view() === 'walk') return null;
    if (this.ringClosed() !== null && this.ringClosed() === this.selectionKey()) return null;
    const points = houseRingPoints(s, doc);
    const actions = houseRingActions(s, doc);
    if (!points) return null;
    const projection =
      this.view() === 'plan' ? this.planView()?.project(points) : this.view3d()?.project(points);
    const layout = projection
      ? ringLayout({ ...projection, covered: this.sheetCover() }, actions.length, houseRingShape(s))
      : null;
    if (!layout) return null;
    return {
      key: this.selectionKey() ?? '',
      actions,
      layout,
      name: houseRingName(s, doc, this.store.catalogueById()),
    };
  });

  private lastCapture: { at: number; savedAt: number | null } | null = null;
  private capturing: Promise<void> | null = null;
  private framedRoom: string | null = null;

  protected readonly resolveMedia = (path: string): string | null => this.api.mediaUrl(path);

  constructor() {
    // In the capture phase: the views stop their own pointer events from bubbling.
    const press = (event: Event) => {
      if (
        event.type === 'pointerdown' &&
        this.menu() &&
        !(event.target instanceof Element && event.target.closest('.menu'))
      ) {
        this.menu.set(null);
      }
      this.pressing.set(
        event.type === 'pointerdown' &&
          event.target instanceof Element &&
          !!event.target.closest('.canvas .stage'),
      );
    };
    const events = ['pointerdown', 'pointerup', 'pointercancel'];
    for (const type of events) this.document.addEventListener(type, press, true);
    inject(DestroyRef).onDestroy(() => {
      for (const type of events) this.document.removeEventListener(type, press, true);
    });
    afterRenderEffect(() => {
      this.viewTick();
      this.inspectorOpen();
      const host = this.host.nativeElement;
      const sheet = this.narrow() ? host.querySelector('aside.inspector') : null;
      const view = host.querySelector('sc-house-view-3d, sc-house-plan-view');
      this.sheetCover.set(
        sheet && view
          ? Math.max(0, Math.round(view.getBoundingClientRect().bottom - sheet.getBoundingClientRect().top))
          : 0,
      );
    });

    effect(() => {
      const projectId = this.projectId();
      const versionId = this.versionId();
      untracked(() => {
        this.lastCapture = null;
        void this.store.load(projectId, versionId);
        if (!this.myItems.loaded()) void this.myItems.load();
      });
    });

    // "Furnish and decorate" on a room: its floor, with the room selected, once.
    effect(() => {
      const roomId = this.roomId();
      const room = this.store.rooms().find((r) => r.id === roomId);
      if (!room || this.framedRoom === room.id) return;
      untracked(() => {
        this.framedRoom = room.id;
        this.store.setLevel(room.floorLevel);
        this.store.select({ kind: 'room', roomId: room.id });
      });
    });

    // After a save, once every model shows, the version's thumbnail is refreshed (at most every 30 s).
    effect(() => {
      this.store.lastSavedAt();
      const ready = this.view3d()?.modelsReady() ?? false;
      if (ready) untracked(() => void this.captureThumbnail(false));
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
    void this.captureThumbnail(true);
    return saved;
  }

  private captureThumbnail(leaving: boolean): Promise<void> {
    if (this.capturing) return this.capturing;
    const savedAt = this.store.lastSavedAt();
    const view = this.view3d();
    if (
      !this.store.versionId() ||
      !view?.modelsReady() ||
      !shouldCaptureThumbnail(savedAt, this.lastCapture, Date.now(), leaving)
    ) {
      return Promise.resolve();
    }
    const render = view.renderThumbnail();
    if (!render) return Promise.resolve();
    this.lastCapture = { at: Date.now(), savedAt };
    this.capturing = render
      .then((image) => this.store.uploadThumbnail(image))
      .catch(() => (this.lastCapture = null))
      .then(() => undefined)
      .finally(() => (this.capturing = null));
    return this.capturing;
  }

  // ---- Selection ----

  protected select(selection: HouseEditorSelection | null): void {
    this.ringClosed.set(null);
    if (selection?.kind === 'wall') {
      // A wall that was removed is selected by the opening it left.
      const { roomId, wallId } = selection;
      const room = this.store.rooms().find((r) => r.id === roomId);
      const open = room ? openWallOf(room.geometry, wallId) : null;
      if (open) selection = { kind: 'opening', roomId, openingId: open.id };
    }
    this.draggedKey.set(null);
    // A room clicked while something in it is selected deselects first, as in the room planner.
    const s = this.store.selection();
    if (selection?.kind === 'room' && s && s.kind !== 'room') {
      this.store.select(null);
      return;
    }
    this.store.select(selection);
    const doc = this.store.doc();
    if (selection && doc)
      this.announce(`${houseRingName(selection, doc, this.store.catalogueById())} selected.`);
  }

  protected deselect(): void {
    this.store.select(null);
  }

  protected onPlanSelection(roomId: string, selection: { kind: string; id: string } | null): void {
    if (!selection) this.store.select(null);
    else if (selection.kind === 'opening')
      this.store.select({ kind: 'opening', roomId, openingId: selection.id });
    else if (selection.kind === 'wall')
      this.store.select({ kind: 'wall', roomId, wallId: selection.id, interior: false });
  }

  protected onPagePointer(event: PointerEvent): void {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (!this.ring() || target.closest('sc-action-ring, .canvas .stage')) return;
    this.ringClosed.set(this.selectionKey());
  }

  protected onRingAction(action: RingActionId): void {
    const s = this.store.selection();
    if (!s) return;
    if (action === 'close') {
      this.ringClosed.set(this.selectionKey());
      return;
    }
    switch (s.kind) {
      case 'item': {
        const item = this.store.selectedItem();
        if (!item) return;
        if (action === 'rotate') this.store.rotateItemBy(s.roomId, s.itemId, 15);
        else if (action === 'duplicate') this.store.duplicateItem(s.roomId, s.itemId);
        else if (action === 'lock') this.store.toggleItemLock(s.roomId, s.itemId);
        else if (action === 'delete') this.removeItem(s.roomId, s.itemId);
        return;
      }
      case 'room':
        if (action === 'rotate') this.turnSelected();
        else if (action === 'size') this.focusInspector();
        else if (action === 'paint') this.openFinishes('paint', null);
        else if (action === 'delete') void this.removeSelected();
        return;
      case 'wall':
        if (action === 'paint') this.openFinishes('paint', s.wallId);
        else if (action === 'delete') void this.removeSelected();
        else if (action === 'add-door')
          this.addOpening(s.roomId, s.wallId, { type: 'door', style: 'single' });
        else if (action === 'add-window')
          this.addOpening(s.roomId, s.wallId, { type: 'window', style: 'casement' });
        return;
      case 'opening':
        if (action === 'delete') void this.removeSelected();
        return;
      case 'stair':
      case 'roof':
        if (action === 'rotate') this.turnSelected();
        else if (action === 'delete') void this.removeSelected();
        return;
      case 'garden':
      case 'height':
        if (action === 'delete') void this.removeSelected();
        return;
      case 'plot':
        return;
    }
  }

  private focusInspector(): void {
    afterNextRender(
      () =>
        this.host.nativeElement
          .querySelector<HTMLElement>('aside.inspector input, aside.inspector select')
          ?.focus(),
      {
        injector: this.injector,
      },
    );
  }

  // ---- Gestures from the views ----

  protected onGesture(g: HousePlanGesture): void {
    switch (g.kind) {
      case 'item': {
        const closed = !this.inspectorOpen();
        this.store.dragItem(g.roomId, g.itemId, g.centre, g.phase);
        // It may have a new id, in another room.
        if (closed) this.draggedKey.set(this.selectionKey());
        break;
      }
      case 'rotate':
        this.store.rotateItemTo(g.roomId, g.itemId, g.degrees, g.phase, g.free);
        break;
      case 'room':
        this.store.dragRoom(g.roomId, g.dx, g.dy, g.phase);
        if (g.phase === 'end') this.announce(this.store.notice() ?? 'Room moved.');
        break;
      case 'wall':
        this.store.dragWall(g.roomId, g.wallId, g.offsetMm, g.phase);
        if (g.phase === 'end') this.announce(this.store.notice() ?? 'Wall moved.');
        break;
      case 'inside-wall':
        this.dragInsideWall(g);
        break;
      case 'plot-corner':
        this.store.dragPlotCorner(g.index, g.at, g.phase);
        break;
      case 'plot-side':
        this.store.dragPlotSide(g.index, g.byMm, g.phase);
        break;
      case 'height':
        this.store.dragHeightPoint(g.id, g.at, g.phase);
        break;
      case 'garden':
        this.store.dragGardenShape(g.gardenKind, g.id, g.dx, g.dy, g.phase);
        if (g.phase === 'end') this.announce(this.store.notice() ?? 'Moved.');
        break;
      case 'stair': {
        const placed = this.store.dragStair(g.stairId, { x: g.x, y: g.y }, g.phase);
        if (placed?.ok) this.stairPlaced(placed, 'Stair moved.');
        break;
      }
    }
  }

  // ---- Rooms ----

  protected createRoom(choice: NewRoomChoice): void {
    const name = choice.name ?? this.nextRoomName();
    const rect = buildGeometry(
      { kind: 'rectangle', widthMm: choice.widthMm, depthMm: choice.lengthMm },
      this.defaultCeiling(),
    );
    const geometry =
      choice.shape === 'rectangle' ? rect : (applyRoomShape(rect, choice.shape)?.geometry ?? rect);
    const id = this.store.addRoom(name, geometry, this.newRoomSpot(geometry));
    if (id) {
      this.announce(`${name} added. Drag it into place, or type its name and size in the side bar.`);
      if (this.narrow()) this.panel.set(null);
    }
  }

  /** "Room 3" and so on: the first number no room has yet. */
  private nextRoomName(): string {
    const taken = new Set(this.store.rooms().map((r) => r.name));
    let n = this.store.rooms().length + 1;
    while (taken.has(`Room ${n}`)) n++;
    return `Room ${n}`;
  }

  /**
   * East of the floor's rooms, level with the selected room (or the first), where it can't overlap anything. The
   * first room of a new floor goes over the middle of the floor below (or above), so the house stacks.
   */
  private newRoomSpot(geometry: {
    corners: readonly Point[];
    walls: readonly { thicknessMm: number }[];
  }): Point {
    const rooms = this.store.roomsOnLevel();
    const size = roomSize(geometry as never);
    const thickness = Math.max(0, ...geometry.walls.map((w) => w.thicknessMm));
    if (rooms.length === 0) {
      const level = this.store.level();
      const near = this.store.rooms().filter((r) => r.floorLevel === level - 1);
      const neighbours = near.length ? near : this.store.rooms().filter((r) => r.floorLevel === level + 1);
      if (neighbours.length === 0) return { x: 0, y: 0 };
      const points = neighbours.flatMap(placedPolygon);
      const xs = points.map((p) => p.x);
      const ys = points.map((p) => p.y);
      return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
    }
    const all = rooms.flatMap(placedPolygon);
    const maxX = Math.max(...all.map((p) => p.x));
    const anchor = this.store.selectedRoom() ?? rooms[0];
    const minY = Math.min(...placedPolygon(anchor).map((p) => p.y));
    return { x: maxX + thickness + size.widthMm / 2 + 2 * thickness, y: minY + size.lengthMm / 2 };
  }

  protected openWizard(): void {
    this.wizardOpen.set(true);
    this.wizardDialog()?.nativeElement.showModal();
  }

  protected useWizardRoom(result: WizardResult): void {
    this.wizardDialog()?.nativeElement.close();
    const id = this.store.addRoom(
      result.name,
      result.geometry,
      this.newRoomSpot(result.geometry),
      result.scene,
    );
    if (id) this.announce(`${result.name} added.`);
  }

  protected renameRoom(name: string): void {
    const room = this.store.selectedRoom();
    if (room && this.store.renameRoom(room.id, name)) this.announce(`Renamed ${name.trim()}.`);
  }

  protected moveRoomToFloor(level: number): void {
    const room = this.store.selectedRoom();
    if (room && this.store.moveRoomTo(room.id, room.x, room.y, level)) {
      this.store.setLevel(level);
      this.store.select({ kind: 'room', roomId: room.id });
      this.announce(
        `${room.name} moved to ${this.store.floors().find((f) => f.level === level)?.name ?? 'that floor'}.`,
      );
    }
  }

  protected resizeRoom(axis: 'width' | 'length', sizeMm: number): void {
    const room = this.store.selectedRoom();
    if (!room) return;
    if (this.store.editRoom(room.id, (g) => trySetRoomSize(g, axis, sizeMm))) {
      this.announce(this.store.notice() ?? 'Room resized.');
    } else if (!this.store.notice()) {
      this.store.say(
        `The room cannot be ${formatLength(sizeMm, this.units())} ${axis === 'width' ? 'wide' : 'long'}: walls would cross.`,
      );
    }
  }

  protected setRoomCeiling(mm: number): void {
    const room = this.store.selectedRoom();
    if (room) this.store.editRoom(room.id, (g) => setCeilingHeight(g, mm));
  }

  protected onRoomEdited(roomId: string, edit: GeometryEdit): void {
    if (!this.store.editRoom(roomId, () => edit.geometry, edit.mergeKey) && !this.store.notice()) {
      this.store.say('That does not fit: doors and windows must stay on their wall and not overlap.');
    }
  }

  /**
   * Where a door or window from Build goes: the selected wall, the room something is selected in, or the floor's only
   * room. Null when none of those says which room is meant.
   */
  protected readonly openingTarget = computed(() => {
    const s = this.store.selection();
    const onLevel = this.store.roomsOnLevel();
    const selected = s && 'roomId' in s ? onLevel.find((r) => r.id === s.roomId) : undefined;
    const room = selected ?? (onLevel.length === 1 ? onLevel[0] : undefined);
    if (!room) return null;
    const wall = s?.kind === 'wall' ? room.geometry.walls.findIndex((w) => w.id === s.wallId) : -1;
    return {
      roomId: room.id,
      wallId: wall >= 0 ? room.geometry.walls[wall].id : null,
      name: wall >= 0 ? `on wall ${wall + 1} of ${room.name}` : `in ${room.name}`,
    };
  });

  protected buildOpening(choice: OpeningChoice): void {
    const target = this.openingTarget();
    if (!target) {
      this.store.say('Select the wall or room it belongs to first, then press it again.');
      return;
    }
    this.addOpening(target.roomId, target.wallId, choice);
    if (this.narrow()) this.panel.set(null);
  }

  private addOpening(roomId: string, wallId: string | null, choice: OpeningChoice): void {
    const room = this.store.rooms().find((r) => r.id === roomId);
    const result = room ? addOpeningAnywhere(room.geometry, choice.type, choice.style, wallId) : null;
    if (!room || !result) {
      const what = choice.type === 'passage' ? 'an archway' : `a ${choice.type}`;
      this.store.say(`There is no space for ${what} in ${room?.name ?? 'this room'}.`);
      return;
    }
    const added = result.geometry.openings.find((o) => o.id === result.openingId);
    const middle = added ? added.offsetMm + added.widthMm / 2 : 0;
    const open =
      this.store
        .openStretches()
        .get(roomId)
        ?.get(added?.wallId ?? '') ?? [];
    if (open.some((s) => middle >= s.from && middle <= s.to)) {
      this.store.say('That part of the wall was removed from the room next to it. Put the wall back first.');
      return;
    }
    if (this.store.editRoom(roomId, () => result.geometry)) {
      this.store.select({ kind: 'opening', roomId, openingId: result.openingId });
      this.announce(`${added ? openingName(added) : 'Opening'} added to ${room.name}.`);
    }
  }

  protected turnSelected(): void {
    const s = this.store.selection();
    if (s?.kind === 'room') this.store.turnRoom(s.roomId);
    else if (s?.kind === 'stair') {
      this.turnStair(1);
    } else if (s?.kind === 'roof') {
      const rf = this.store.selectedRoof();
      if (rf)
        this.store.updateRoof({ ...rf, rotationDeg: ((rf.rotationDeg + 90) % 360) as 0 | 90 | 180 | 270 });
    }
  }

  protected async removeSelected(): Promise<void> {
    const s = this.store.selection();
    if (s?.kind === 'room') {
      const room = this.store.selectedRoom();
      const items = room ? (this.store.doc()?.scenes[room.id]?.items.length ?? 0) : 0;
      this.confirmText.set(
        `${room?.name ?? 'The room'} and ${items === 1 ? 'its 1 item' : `its ${items} items`} will be removed from every version of the house when it saves, with its photos. Press Ctrl+Z before then to bring it back.`,
      );
      if (await this.confirmDelete().ask()) {
        this.store.removeRoom(s.roomId);
        this.announce(`${room?.name ?? 'Room'} deleted.`);
      }
    } else if (s?.kind === 'opening') {
      if (this.removeOpeningOf(s.roomId, s.openingId)) this.store.select(null);
    } else if (s?.kind === 'wall') {
      const w = this.insideWall();
      if (w && this.store.editRoom(w.room.id, (g) => removeInteriorWall(g, w.wall.id))) {
        this.store.select(null);
        this.announce(`${w.name} removed. Press Ctrl+Z to undo.`);
      } else if (!w) {
        this.removeWall(s.roomId, s.wallId);
      }
    } else if (s?.kind === 'stair') {
      this.store.removeStair(s.stairId);
      this.announce('Stair deleted. Press Ctrl+Z to undo.');
    } else if (s?.kind === 'roof') {
      this.store.removeRoof(s.roofId);
      this.announce('Roof deleted. Press Ctrl+Z to undo.');
    } else if (s?.kind === 'garden') {
      this.store.removeGardenShape(s.gardenKind, s.id);
      this.announce('Deleted. Press Ctrl+Z to undo.');
    } else if (s?.kind === 'height') {
      this.store.removeHeightPoint(s.id);
      this.announce('Height point removed. Press Ctrl+Z to undo.');
    }
  }

  /** Removes a door or window, or puts a removed wall back; says why when it can't. */
  private removeOpeningOf(roomId: string, openingId: string): boolean {
    const room = this.store.rooms().find((r) => r.id === roomId);
    const o = room?.geometry.openings.find((x) => x.id === openingId);
    if (!room || !o) return false;
    const label = openingLabel(room.geometry, o);
    if (!this.store.editRoom(roomId, (g) => removeOpening(g, openingId))) {
      if (!this.store.notice()) {
        this.store.say(`${label} can't be removed while the room's shape has a problem.`);
      }
      return false;
    }
    if (isOpenWall(room.geometry, o)) {
      this.store.say(`${this.ownWallName(room, o.wallId)} is back.`);
    } else {
      this.announce(`${openingName(o)} removed. Press Ctrl+Z to undo.`);
    }
    return true;
  }

  private ownWallName(room: HouseRoom, wallId: string): string {
    return `Wall ${room.geometry.walls.findIndex((w) => w.id === wallId) + 1} of ${room.name}`;
  }

  /**
   * Removes one of a room's own walls. The rooms on its two sides become one (ADR-165); an outside wall leaves the room
   * open there, its place still on the plan and on the floor, to put the wall back.
   */
  protected removeWall(roomId: string, wallId: string): void {
    const room = this.store.rooms().find((r) => r.id === roomId);
    if (!room) return;
    const openings = () => this.store.rooms().reduce((n, r) => n + r.geometry.openings.length, 0);
    const before = openings();
    const done = this.store.removeWall(roomId, wallId);
    if (!done) return;
    if (done.merged) {
      const { roomId: into, names } = done.merged;
      this.store.select({ kind: 'room', roomId: into });
      const name = this.store.rooms().find((r) => r.id === into)?.name ?? room.name;
      const others = names.length > 0 ? names.join(' and ') : 'the room next to it';
      this.store.say(
        `The wall is removed: ${others} and ${name} are now one room, ${name}. Undo splits them again.`,
      );
      return;
    }
    this.store.select(null);
    // The removed wall itself counts as one opening more.
    const lost = before - (openings() - 1);
    this.store.say(
      `${this.ownWallName(room, wallId)} is removed${lost > 0 ? ', with the doors and windows in it' : ''}. ` +
        (done.apart
          ? `The rooms are open to each other but stay separate, because ${done.apart}. `
          : 'The room is open there. ') +
        'Undo brings it back, or select its line on the floor and press Put the wall back.',
    );
  }

  /** The selected room's doors, windows and removed walls, with those its neighbours have on shared walls. */
  protected readonly roomOpenings = computed((): OpeningRow[] => {
    const room = this.store.selectedRoom();
    if (!room) return [];
    const rooms = this.store.rooms().filter((r) => r.floorLevel === room.floorLevel);
    const rows = new Map<string, OpeningRow>();
    for (const piece of wallPieces(rooms)) {
      if (piece.roomId !== room.id && piece.other?.roomId !== room.id) continue;
      for (const { roomId, openingId } of [...(piece.open ? [piece.open] : []), ...piece.openings]) {
        const owner = rooms.find((r) => r.id === roomId);
        const o = owner?.geometry.openings.find((x) => x.id === openingId);
        if (!owner || !o) continue;
        const removed = isOpenWall(owner.geometry, o);
        const wall = `wall ${owner.geometry.walls.findIndex((w) => w.id === o.wallId) + 1}`;
        const where = owner.id === room.id ? wall : `${wall} of ${owner.name}`;
        const key = `${roomId}/${openingId}`;
        rows.set(key, { key, name: removed ? `Removed ${where}` : `${openingName(o)} in ${where}`, removed });
      }
    }
    return [...rows.values()];
  });

  protected pickOpening(key: string): void {
    const [roomId, openingId] = key.split('/');
    this.select({ kind: 'opening', roomId, openingId });
  }

  /** Removed from the room's list: the room stays selected. */
  protected removeListed(key: string): void {
    const [roomId, openingId] = key.split('/');
    this.removeOpeningOf(roomId, openingId);
  }

  // ---- Walls inside a room (PLAN section 24.2) ----

  /** Draws walls on the plan: each second click makes one, and the next starts there. */
  protected startWalls(): void {
    if (this.store.roomsOnLevel().length === 0) {
      this.store.say('Add a room to this floor first: walls are drawn inside a room.');
      return;
    }
    this.store.select(null);
    this.view.set('plan');
    this.draft.set([]);
    this.tool.set({ kind: 'wall' });
    if (this.narrow()) this.panel.set(null);
    this.announce(this.drawing()?.prompt ?? '');
  }

  private drawWallTo(p: Point): void {
    const from = this.draft().at(-1);
    const room = roomForWall(this.store.roomsOnLevel(), from ?? null, p);
    if (!from) {
      if (room) this.draft.set([p]);
      else this.store.say('Start inside a room.');
      return;
    }
    // The second half of a double click, which ends the drawing.
    if (distance(from, p) < GEOMETRY_LIMITS.minWallLengthMm) return;
    if (!room || !lineInRoom(room, from, p)) {
      this.store.say('A wall has to stay inside one room. Click again inside the room it starts in.');
      return;
    }
    if (
      this.store.editRoom(
        room.id,
        (g) => addInteriorWall(g, toRoom(room, from), toRoom(room, p))?.geometry ?? null,
      )
    ) {
      this.store.dismissNotice();
      this.draft.set([p]);
      this.announce(
        `Wall of ${formatLength(Math.round(distance(from, p)), this.units())} added to ${room.name}.`,
      );
    } else {
      this.store.say(`${room.name} can't take another wall there.`);
    }
  }

  /** One wall in the middle of the room, selected so it can be moved and sized. */
  protected addWall(): void {
    const target = this.openingTarget();
    if (!target) {
      this.store.say('Select the room it belongs to first, then press it again.');
      return;
    }
    let wallId: string | null = null;
    const added = this.store.editRoom(target.roomId, (g) => {
      const result = addInteriorWallInMiddle(g);
      wallId = result?.wallId ?? null;
      return result?.geometry ?? null;
    });
    if (!added || !wallId) {
      this.store.say("This room can't take another wall.");
      return;
    }
    this.store.select({ kind: 'wall', roomId: target.roomId, wallId, interior: true });
    if (this.narrow()) this.panel.set(null);
    this.announce(`${this.insideWall()?.name ?? 'Wall'} added. Drag it on the plan, or type its length.`);
  }

  /** Applies a change to the selected inside wall, unless it would leave its room. */
  private changeInsideWall(change: (g: RoomGeometry, wallId: string) => RoomGeometry | null): void {
    const w = this.insideWall();
    if (!w) return;
    const next = change(w.room.geometry, w.wall.id);
    if (!next || !this.wallFits(w.room, next, w.wall.id)) {
      this.store.say('That would take the wall outside its room.');
      return;
    }
    this.store.editRoom(w.room.id, () => next);
  }

  private wallFits(room: HouseRoom, geometry: RoomGeometry, wallId: string): boolean {
    const wall = interiorWall(geometry, wallId);
    return !!wall && lineInRoom(room, toHouse(room, wall.from), toHouse(room, wall.to));
  }

  protected setInsideWallLength(lengthMm: number): void {
    this.changeInsideWall((g, id) => setInteriorWallLength(g, id, lengthMm));
  }

  protected setInsideWallThickness(thicknessMm: number): void {
    this.changeInsideWall((g, id) => setInteriorWallThickness(g, id, thicknessMm));
  }

  /** The room as it was when the drag began: every step moves the wall from there, as one undo step. */
  private insideDrag: { readonly key: string; readonly base: RoomGeometry } | null = null;
  private insideDrags = 0;

  private dragInsideWall(g: Extract<HousePlanGesture, { kind: 'inside-wall' }>): void {
    const room = this.store.rooms().find((r) => r.id === g.roomId);
    if (!room) return;
    this.insideDrag ??= { key: `inside:${g.wallId}:${++this.insideDrags}`, base: room.geometry };
    const { key, base } = this.insideDrag;
    this.store.setGesture(g.phase === 'move');
    const d = rotatePoint({ x: g.dx, y: g.dy }, -room.rotationDeg);
    const next = moveInteriorWall(base, g.wallId, d.x, d.y);
    // A step past the room's walls leaves it where it last fitted.
    if (next && this.wallFits(room, next, g.wallId)) this.store.editRoom(room.id, () => next, key);
    if (g.phase === 'end') {
      this.insideDrag = null;
      this.announce('Wall moved.');
    }
  }

  // ---- Outdoors (PLAN section 21) ----

  /** What the plan is drawing for the running tool. */
  protected readonly drawing = computed((): PlanDrawing | null => {
    const t = this.tool();
    if (!t) return null;
    switch (t.kind) {
      case 'wall':
        return {
          mode: 'wall',
          prompt: 'Click where a wall starts, then where it ends. The next one starts there',
        };
      case 'surface':
        return t.shape === 'rectangle'
          ? { mode: 'point', prompt: 'Click where the surface goes (4 × 3 m; change it in the side bar)' }
          : { mode: 'outline', prompt: 'Click the corners of the surface, then Done' };
      case 'path':
        return { mode: 'line', prompt: 'Click along the middle of the path, then Done' };
      case 'fence':
        return { mode: 'line', prompt: 'Click along the fence line, then Done' };
      case 'pool':
        return t.shape === 'outline'
          ? { mode: 'outline', prompt: 'Click the corners of the pool, then Done' }
          : { mode: 'point', prompt: `Click where the ${t.poolKind} goes` };
      case 'cover-area':
        return { mode: 'outline', prompt: 'Click the corners of the area, then Done' };
      case 'rocky-area':
        return { mode: 'outline', prompt: 'Click round the rocky area, then Done' };
      case 'trace-plot':
        return { mode: 'outline', prompt: "Click the plot's corners on the floor plan, then Done" };
      case 'height-point':
        return { mode: 'point', prompt: 'Click to add height points; press Done when finished' };
      case 'hill':
        return { mode: 'point', prompt: `Click the middle of the ${t.heightMm < 0 ? 'hollow' : 'hill'}` };
      case 'flatten':
        return { mode: 'point', prompt: 'Click the middle of the area to flatten' };
    }
  });

  protected readonly minDraft = computed(() => (this.drawing()?.mode === 'outline' ? 3 : 2));

  /**
   * The ground floor's plan image to trace the plot on: the stored image of a Phase 13 plan with its scale set, the
   * newest if there are several (PLAN section 21.2). Loaded when Outdoor first opens; nothing is uploaded.
   */
  protected readonly plotTracePlan = signal<FloorPlanResponse | null>(null);
  private plansLoaded = false;
  protected readonly backdrop = computed((): PlanBackdrop | null => {
    const plan = this.plotTracePlan();
    const href = plan ? this.resolveMedia(plan.url) : null;
    return plan && href && plan.mmPerPixel
      ? {
          href,
          widthPx: plan.width,
          heightPx: plan.height,
          rotation: plan.rotation,
          mmPerPixel: plan.mmPerPixel,
        }
      : null;
  });

  private async loadTracePlan(): Promise<void> {
    if (this.plansLoaded) return;
    this.plansLoaded = true;
    try {
      const plans = await this.api.listFloorPlans(this.projectId());
      const usable = plans
        .filter((p) => p.floorLevel === 0 && p.mmPerPixel)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      this.plotTracePlan.set(usable[0] ?? null);
    } catch {
      // Tracing is optional: without the list the plot is typed or dragged.
      this.plansLoaded = false;
    }
  }

  /** Starts an Outdoor tool: the ground floor's plan, nothing selected, the panel out of the way on a phone. */
  protected startTool(tool: OutdoorTool): void {
    const plot = this.store.plot();
    if (tool.kind === 'fence' && tool.roundPlot) {
      if (!plot) return;
      const ring =
        plot.outline.length < OUTDOOR_LIMITS.maxLinePoints
          ? [...plot.outline, plot.outline[0]]
          : plot.outline;
      if (
        this.store.addGardenShape('fences', {
          style: tool.style,
          points: ring,
          heightMm: tool.heightMm,
          colour: '#FFFFFF',
          gates: [],
        })
      ) {
        this.announce('A fence round the plot. Select it to add a gate.');
      }
      return;
    }
    this.store.select(null);
    if (this.store.level() !== 0) this.store.setLevel(0);
    this.view.set('plan');
    this.draft.set([]);
    this.tool.set(tool);
    if (this.narrow()) this.panel.set(null);
    this.announce(this.drawing()?.prompt ?? '');
  }

  protected cancelTool(): void {
    this.tool.set(null);
    this.draft.set([]);
  }

  protected onDrawPoint(p: Point): void {
    const tool = this.tool();
    if (!tool) return;
    if (tool.kind === 'wall') {
      this.drawWallTo(p);
      return;
    }
    if (this.drawing()?.mode === 'point') {
      this.applyPoint(tool, p);
      return;
    }
    if (this.draft().length < OUTDOOR_LIMITS.maxLinePoints) this.draft.set([...this.draft(), p]);
  }

  protected finishTool(): void {
    const tool = this.tool();
    const points = this.draft();
    if (tool?.kind === 'wall') {
      this.cancelTool();
      return;
    }
    if (!tool || points.length < this.minDraft()) return;
    let done: boolean;
    switch (tool.kind) {
      case 'surface':
        done = !!this.store.addGardenShape('surfaces', {
          material: tool.material,
          outline: points,
          raisedMm: 0,
          edging: tool.material === 'soil',
        });
        break;
      case 'path':
        done = !!this.store.addGardenShape('paths', {
          material: tool.material,
          points,
          widthMm: tool.widthMm,
        });
        break;
      case 'fence':
        done = !!this.store.addGardenShape('fences', {
          style: tool.style,
          points,
          heightMm: tool.heightMm,
          colour: '#FFFFFF',
          gates: [],
        });
        break;
      case 'pool':
        done = !!this.store.addGardenShape(
          'pools',
          this.newPool(tool.poolKind, 'outline', centroidOf(points), points),
        );
        break;
      case 'cover-area':
        done = !!this.store.addCoverArea(tool.cover, points);
        break;
      case 'trace-plot':
        done = this.store.setPlotOutline(points);
        if (done) this.announce('Plot traced. Press Ctrl+Z to undo.');
        break;
      case 'rocky-area': {
        const n = this.store.addRockyArea(points);
        done = n > 0;
        if (done) this.announce(`${n} rocks scattered. Press Ctrl+Z to undo.`);
        break;
      }
      default:
        return;
    }
    // A refused shape keeps its points so the user can fix them; the store says why.
    if (done) this.cancelTool();
  }

  private applyPoint(tool: OutdoorTool, p: Point): void {
    switch (tool.kind) {
      case 'surface':
        if (
          this.store.addGardenShape('surfaces', {
            material: tool.material,
            outline: rectangle(p.x - 2000, p.y - 1500, p.x + 2000, p.y + 1500),
            raisedMm: 0,
            edging: tool.material === 'soil',
          })
        )
          this.cancelTool();
        return;
      case 'pool':
        if (this.store.addGardenShape('pools', this.newPool(tool.poolKind, tool.shape, p, [])))
          this.cancelTool();
        return;
      case 'height-point':
        // Stays on: each click adds another point until Done.
        this.store.addHeightPoint(p, tool.heightMm);
        this.store.select(null);
        return;
      case 'hill':
        this.store.addHill(p, tool.radiusMm, tool.heightMm);
        this.cancelTool();
        this.announce(tool.heightMm < 0 ? 'Hollow made.' : 'Hill made.');
        return;
      case 'flatten':
        this.store.flattenArea(p, tool.radiusMm, tool.heightMm);
        this.cancelTool();
        this.announce('Area flattened.');
        return;
      default:
        return;
    }
  }

  /** A new pool or pond at `at`: water at the ground there on a slope (PLAN section 21.3). */
  private newPool(
    kind: 'pool' | 'pond',
    shape: 'rectangle' | 'rounded' | 'oval' | 'outline',
    at: Point,
    outline: readonly Point[],
  ): Omit<GardenPool, 'id'> {
    const pond = kind === 'pond';
    return {
      kind,
      shape,
      x: Math.round(at.x),
      y: Math.round(at.y),
      widthMm: pond ? 2000 : 4000,
      lengthMm: pond ? 3000 : 8000,
      rotationDeg: 0,
      outline,
      depthMm: pond ? 800 : 1500,
      deepEndMm: null,
      surroundMm: pond ? 0 : 1000,
      surround: 'paving-sandstone',
      rimMm: this.store.groundHeight(at),
    };
  }

  protected setPlotSize(widthMm: number, depthMm: number): void {
    if (this.store.setPlotSize(widthMm, depthMm)) this.announce('Plot resized.');
  }

  protected editPlot(): void {
    this.store.selectOutdoors({ kind: 'plot' });
    this.view.set('plan');
    if (this.narrow()) this.panel.set(null);
  }

  protected setGroundMode(mode: 'flat' | 'sloped'): void {
    this.store.setGroundMode(mode);
    this.announce(mode === 'flat' ? 'Flat ground.' : 'Sloped ground: Outdoor → Ground has the tools.');
  }

  protected tilt(towardsDeg: number, gradient: number): void {
    this.store.tiltPlot(towardsDeg, gradient);
    this.announce('Plot tilted.');
  }

  protected changeShape(change: GardenShapeChange): void {
    this.store.updateGardenShape(change.shape.kind, change.shape.element as never, change.mergeKey);
  }

  /** A copy 0.5 m to the south-east, selected. */
  protected duplicateShape(): void {
    const o = this.outdoorSelection();
    if (!o?.shape) return;
    const { kind, element } = o.shape;
    // The store gives the copy its own id.
    const moved: Record<string, unknown> = { ...moveGardenElement(kind, element as never, 500, -500) };
    delete moved['id'];
    // A fence's gates need ids of their own too: ids are unique across the garden.
    if (kind === 'fences') {
      const used = new Set((this.store.garden()?.fences ?? []).flatMap((f) => f.gates.map((g) => g.id)));
      let n = 1;
      moved['gates'] = (element as GardenFence).gates.map((g) => {
        while (used.has(`ga${n}`)) n++;
        used.add(`ga${n}`);
        return { ...g, id: `ga${n}` };
      });
    }
    if (this.store.addGardenShape(kind, moved as never)) this.announce('Duplicated.');
  }

  // ---- Floors, stairs and roofs ----

  protected setLevel(level: number): void {
    this.store.setLevel(level);
    // A wall started on the other floor doesn't carry over.
    if (this.tool()?.kind === 'wall') this.draft.set([]);
    this.announce(`${this.floor()?.name ?? 'Floor'}.`);
  }

  protected addFloor(where: 'above' | 'below'): void {
    this.store.addFloor(where);
    this.announce(`${this.floor()?.name ?? 'A floor'} added.`);
  }

  /** From Build's Stairs: a floor to climb to, staying on this one, where the stair stands. */
  protected addFloorAboveStairs(): void {
    const level = this.store.level();
    this.store.addFloor('above');
    this.store.setLevel(level);
    this.announce('A floor above added. It needs a room for the stair to arrive in.');
  }

  protected onFloorKey(event: KeyboardEvent): void {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    const floors = this.floorsTopDown();
    const index = floors.findIndex((f) => f.level === this.store.level());
    const next = floors[(index + (event.key === 'ArrowDown' ? 1 : -1) + floors.length) % floors.length];
    this.setLevel(next.level);
    queueMicrotask(() => document.getElementById(`sc-floor-${next.level}`)?.focus());
  }

  private floorName(level: number): string {
    return this.store.floors().find((f) => f.level === level)?.name ?? 'the floor above';
  }

  /** In (or up to) the selected room, or else the first where it fits, with a landing above when nothing is there. */
  protected addStair(type: StairType): void {
    const from = this.store.level();
    const answer = this.store.addStair(type);
    if (!answer) return;
    if (answer.kind === 'added') {
      const { level } = answer.stair;
      const climb = `from ${this.floorName(level)} up to ${this.floorName(level + 1)}`;
      // The walkthrough doesn't show what is selected.
      if (this.view() === 'walk') this.view.set('orbit');
      if (this.narrow()) this.panel.set(null);
      this.announce(`Stair added in ${answer.room.name}, ${climb}. Drag it to move it.`);
      const said = [
        answer.landing ? this.landingAdded(answer.landing) : null,
        level !== from ? `You're now on ${this.floorName(level)}, where the stair starts.` : null,
      ].filter(Boolean);
      if (said.length) this.store.say(`Stair added in ${answer.room.name}. ${said.join(' ')}`);
      return;
    }
    const start = this.floorName(answer.level);
    const { offer, why } = answer;
    if (why === 'no-room') {
      this.store.say(`A stair starts inside a room, and ${start} has none yet.`);
      this.suggest(`Add a room to ${start}`, () => {
        this.setLevel(answer.level);
        this.createRoom({ name: null, shape: 'rectangle', widthMm: 4000, lengthMm: 4000 });
      });
      return;
    }
    const notice =
      why === 'does-not-fit'
        ? `There is no space for ${A_STAIR[type]} in the rooms on ${start}.`
        : (answer.reason ?? 'The stair could not be added.');
    this.store.say(why === 'does-not-fit' && !offer ? `${notice} Make a room bigger first.` : notice);
    if (offer) this.suggest(`Add ${A_STAIR[offer]} instead`, () => this.addStair(offer));
  }

  private landingAdded(landing: HouseRoom): string {
    return `${landing.name} was added on ${this.floorName(landing.floorLevel)} for it to arrive in.`;
  }

  /** What happened to a stair that found its place; a landing added for it is said over the view. */
  private stairPlaced(placed: StairPlacement & { ok: true }, done: string): void {
    this.announce(done);
    if (placed.landing) this.store.say(`${done} ${this.landingAdded(placed.landing)}`);
  }

  protected changeStair(stair: HouseStair): void {
    const placed = this.store.updateStair(stair);
    if (placed?.ok) this.stairPlaced(placed, 'Stair changed.');
  }

  protected turnStair(by: 1 | -1): void {
    const stair = this.store.selectedStair();
    const placed = stair && this.store.turnStair(stair.id, by);
    if (placed?.ok) this.stairPlaced(placed, 'Stair turned.');
  }

  /** Puts a button in the message now showing. */
  private suggest(label: string, run: () => void): void {
    const notice = this.store.notice();
    if (notice) this.suggested.set({ notice, label, run });
  }

  protected coverHouse(type: RoofType): void {
    this.store.coverHouse(type);
    if (!this.store.notice()) this.announce('Roof added.');
  }

  // ---- Furniture and finishes ----

  protected addItem(catalogueItemId: string, at?: Point): void {
    const added = this.store.addItem(catalogueItemId, at);
    if (!added) return;
    this.myItems.touchRecent(catalogueItemId);
    if (this.narrow()) this.panel.set(null);
    this.announce(`Added ${this.store.catalogueById().get(catalogueItemId)?.name ?? 'the item'}.`);
  }

  protected onDrop(event: { catalogueItemId: string; at: Point | null }): void {
    this.addItem(event.catalogueItemId, event.at ?? undefined);
  }

  protected resize(roomId: string, itemId: string, size: Partial<SceneDimensions>): void {
    this.store.resizeItem(roomId, itemId, size);
  }

  /** The side bar's turn is the item's in its room; the store turns in the house (a garden item's are the same). */
  protected setItemRotation(roomId: string, itemId: string, degrees: number): void {
    const room = this.store.rooms().find((r) => r.id === roomId);
    if (roomId === GARDEN) this.store.rotateItemTo(roomId, itemId, degrees, 'end', true);
    else if (room) this.store.rotateItemTo(roomId, itemId, degrees + room.rotationDeg, 'end', true);
  }

  protected removeItem(roomId: string, itemId: string): void {
    const item = this.store.selectedItem();
    if (item?.locked) {
      this.store.say('It is locked in place. Unlock it first, then delete it.');
      return;
    }
    const name = item ? (item.label ?? this.store.catalogueById().get(item.catalogueItemId)?.name) : null;
    this.store.removeItem(roomId, itemId);
    this.announce(`Deleted ${name ?? 'the item'}. Press Ctrl+Z to undo.`);
  }

  protected paint(wallId: string | null, finish: WallFinish): void {
    const id = this.finishRoomId();
    if (id) this.store.paintWall(id, wallId, finish);
    else this.store.paintFloor(finish);
  }

  protected setFlooring(materialId: string, rotationDeg?: number): void {
    const id = this.finishRoomId();
    if (id) this.store.setFlooring(id, materialId, rotationDeg);
  }

  protected setCeiling(colour: string): void {
    const id = this.finishRoomId();
    if (id) this.store.setCeiling(id, colour);
  }

  private openFinishes(tab: FinishTab, wallId: string | null): void {
    this.panel.set('finishes');
    this.railFocus.set('finishes');
    this.finishTab.set(tab);
    afterNextRender(() => this.finishesPanel()?.selectWall(wallId), { injector: this.injector });
  }

  protected toggleFavourite(itemId: string): void {
    const name = this.store.catalogueById().get(itemId)?.name ?? 'The item';
    const on = !this.myItems.favouriteIds().has(itemId);
    void this.myItems.toggleFavourite(itemId).then((done) => {
      if (done) this.announce(on ? `${name} added to favourites.` : `${name} removed from favourites.`);
    });
  }

  // ---- Versions ----

  protected async openVersion(id: string): Promise<void> {
    if (!(await this.store.openVersion(id))) {
      this.announce('Save or resolve the changes before opening another version.');
    } else {
      this.announce(`Opened ${this.store.versionName()}.`);
    }
  }

  protected openVersionDialog(mode: 'new' | 'rename'): void {
    this.versionMode.set(mode);
    this.versionName.set(
      mode === 'rename'
        ? (this.store.versionName() ?? '')
        : `Proposal ${String.fromCharCode(64 + this.store.versions().length)}`,
    );
    this.versionCopy.set(true);
    this.versionDialog()?.nativeElement.showModal();
  }

  protected async submitVersion(): Promise<void> {
    const name = this.versionName().trim();
    const mode = this.versionMode();
    if (!name || !mode) return;
    this.versionDialog()?.nativeElement.close();
    if (mode === 'new') {
      if (await this.store.createVersion(name, this.versionCopy())) this.announce(`Opened ${name}.`);
    } else {
      const id = this.store.versionId();
      if (id && (await this.store.renameVersion(id, name))) this.announce(`Renamed ${name}.`);
    }
  }

  /** The current state against the open version, or against the first proposal when the current state is open. */
  protected async openCompare(): Promise<void> {
    const versions = this.store.versions();
    const current = versions.find((v) => v.isCurrentState) ?? versions[0];
    const open = this.store.versionId();
    const other = open && open !== current?.id ? open : versions.find((v) => v.id !== current?.id)?.id;
    if (!current || !other) return;
    await this.store.flush();
    this.compare.emit({ a: current.id, b: other });
  }

  protected async deleteVersion(): Promise<void> {
    const id = this.store.versionId();
    if (!id || this.store.isCurrentState()) return;
    this.confirmText.set(
      `${this.store.versionName()} and its furniture and finishes will be deleted. This can't be undone.`,
    );
    if (await this.confirmDelete().ask()) {
      if (await this.store.deleteVersion(id)) this.announce('Version deleted.');
    }
  }

  // ---- Export ----

  protected openExport(): void {
    const house = this.store.doc();
    if (!house) return;
    this.exportDialog().open({
      kind: 'house',
      projectName: this.store.projectName() ?? 'House',
      versionName: this.store.versionName() ?? '',
      house,
      units: this.units(),
      lookup: furnitureLookup(this.store.catalogueById(), this.resolveMedia),
      itemName: (item) => item.label ?? this.store.catalogueById().get(item.catalogueItemId)?.name ?? 'Item',
      wallTextureUrls: this.textureUrls(),
    });
  }

  protected async exportView(): Promise<void> {
    const render = this.view() === 'plan' ? this.planView()?.exportImage(2) : this.view3d()?.exportImage(2);
    if (!render) return;
    this.exporting.set(true);
    try {
      const image = await render;
      const name = exportFileName([
        this.store.projectName(),
        this.store.versionName(),
        this.view() === 'plan' ? (this.floor()?.name ?? 'plan') : null,
      ]);
      const result = await this.saver.save(image, name);
      if (result === 'saved') this.announce(`Saved ${name}.`);
    } catch {
      this.store.reportError('The image could not be exported. Please try again.');
    } finally {
      this.exporting.set(false);
    }
  }

  // ---- Menus, panels and keys ----

  protected toggleMenu(menu: ToolbarMenu): void {
    this.menu.set(this.menu() === menu ? null : menu);
  }

  /** Closes the open menu, with the focus back on its button. */
  protected closeMenu(): void {
    const was = this.menu();
    this.menu.set(null);
    if (was) this.document.getElementById(`sc-menu-${was}`)?.focus();
  }

  protected togglePanel(panel: HousePanel): void {
    this.railFocus.set(panel);
    if (this.panel() === panel) {
      this.closePanel();
      return;
    }
    this.panel.set(panel);
    if (panel === 'outdoor') void this.loadTracePlan();
    if (this.narrow()) this.store.select(null);
  }

  protected closePanel(): void {
    const was = this.panel();
    this.panel.set(null);
    if (was) queueMicrotask(() => document.getElementById(`sc-rail-${was}`)?.focus());
  }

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
    if (event.defaultPrevented) return;
    if (event.key === 'Escape' && this.menu()) {
      event.preventDefault();
      this.closeMenu();
      return;
    }
    const target = event.target;
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (keyBelongsToControl(target, key)) return;
    const s = this.store.selection();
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
      } else if (key === 'd' && s?.kind === 'item') {
        event.preventDefault();
        this.store.duplicateItem(s.roomId, s.itemId);
      }
      return;
    }
    if (key === 'escape' && this.tool()) {
      this.cancelTool();
      return;
    }
    if (key === 'enter' && this.tool() && this.drawing()?.mode !== 'point') {
      event.preventDefault();
      this.finishTool();
      return;
    }
    if (key === 'escape' && s) {
      this.store.select(null);
      return;
    }
    if (isDeleteKey(key) && s) {
      event.preventDefault();
      if (this.view() === 'walk') this.store.say('Go to 3D or Plan to delete things.');
      else if (s.kind === 'item') this.removeItem(s.roomId, s.itemId);
      else if (s.kind === 'plot') {
        this.store.say("The plot itself can't be deleted. Select something on it to delete that.");
      } else void this.removeSelected();
      return;
    }
    if (this.view() === 'walk') return;
    const inCanvas = target instanceof Element && target.closest('.canvas') !== null;
    if (s?.kind === 'stair' && inCanvas && (key === 'q' || key === 'e')) {
      event.preventDefault();
      this.turnStair(key === 'q' ? 1 : -1);
      return;
    }
    if (s?.kind !== 'item') return;
    if ((key === 'q' || key === 'e') && inCanvas) {
      event.preventDefault();
      this.store.rotateItemBy(s.roomId, s.itemId, key === 'q' ? 15 : -15);
    } else if (key === 'l' && inCanvas) {
      this.store.toggleItemLock(s.roomId, s.itemId);
    } else if (key.startsWith('arrow')) {
      event.preventDefault();
      const step = event.shiftKey ? NUDGE_FAR_MM : NUDGE_MM;
      const dx = key === 'arrowleft' ? -step : key === 'arrowright' ? step : 0;
      const dy = key === 'arrowup' ? step : key === 'arrowdown' ? -step : 0;
      this.store.nudgeItem(s.roomId, s.itemId, dx, dy);
    }
  }

  protected onBeforeUnload(event: BeforeUnloadEvent): void {
    if (this.store.dirty() || this.store.saving()) event.preventDefault();
  }

  protected text(event: Event): string {
    return (event.target as HTMLInputElement | HTMLSelectElement).value;
  }

  protected checked(event: Event): boolean {
    return (event.target as HTMLInputElement).checked;
  }

  private announce(text: string): void {
    this.announcement.set('');
    queueMicrotask(() => this.announcement.set(text));
  }
}
