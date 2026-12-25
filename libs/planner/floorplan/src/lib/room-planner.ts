import {
  ChangeDetectionStrategy,
  Component,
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
  LucideLayoutTemplate,
  LucidePencil,
  LucideRedo2,
  LucideSave,
  LucideUndo2,
} from '@lucide/angular';
import {
  geometryFromPoints,
  openWall,
  withFreshIds,
  type LengthUnits,
  type Point,
} from '@spacecraft/planner/engine';
import { ProjectsApi } from '@spacecraft/projects/state';
import type { PhotoResponse, RoomTemplateResponse } from '@spacecraft/shared/models';
import { Alert, Button, ConfirmDialog } from '@spacecraft/shared/ui';
import { GeometryEditor, type EditorMode, type GeometryEdit } from './geometry-editor';
import { PhotoReferencePanel } from './photo-reference-panel';
import { PlanInspector } from './plan-inspector';
import { RoomPlanStore, type PlanSelection } from './room-plan.store';
import { RoomPreview } from './room-preview';
import { TexturePicker } from './texture-picker';

type Panel = 'properties' | 'photos';
type View = 'plan' | '3d';

/**
 * The room modelling workspace (Phase 5): the floor-plan editor or the 3D view, a side panel with the selection's
 * properties and the room's photos, and a toolbar with undo/redo, drawing, templates, units and save. The host page
 * provides {@link RoomPlanStore} (so it can show the room's name) and sets `roomId`.
 */
@Component({
  selector: 'sc-room-planner',
  imports: [
    Alert,
    Button,
    ConfirmDialog,
    GeometryEditor,
    PhotoReferencePanel,
    PlanInspector,
    RoomPreview,
    TexturePicker,
    LucideBox,
    LucideLayoutTemplate,
    LucidePencil,
    LucideRedo2,
    LucideSave,
    LucideUndo2,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './room-planner.scss',
  host: {
    '(keydown)': 'onKey($event)',
    '(window:beforeunload)': 'onBeforeUnload($event)',
  },
  template: `
    @if (store.geometry(); as geometry) {
      <div class="toolbar" role="toolbar" aria-label="Floor plan tools">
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
            [attr.aria-checked]="view() === 'plan'"
            (click)="view.set('plan')"
          >
            Plan
          </button>
          <button
            class="segment"
            type="button"
            role="radio"
            [attr.aria-checked]="view() === '3d'"
            (click)="show3d()"
          >
            <svg lucideBox aria-hidden="true"></svg> 3D
          </button>
        </div>

        @if (view() === 'plan') {
          <div class="toolbar__group">
            <button
              scButton="secondary"
              size="sm"
              type="button"
              [attr.aria-pressed]="mode() === 'draw'"
              (click)="toggleDraw()"
            >
              <svg lucidePencil aria-hidden="true"></svg>
              {{ mode() === 'draw' ? 'Cancel drawing' : 'Draw outline' }}
            </button>
            <label class="select-label">
              <svg lucideLayoutTemplate aria-hidden="true"></svg>
              <span class="sc-visually-hidden">Start from a template</span>
              <select
                class="toolbar__select"
                [disabled]="templates().length === 0"
                (change)="onTemplate($event)"
              >
                <option value="">Templates…</option>
                @for (t of templates(); track t.id) {
                  <option [value]="t.id">{{ t.name }}</option>
                }
              </select>
            </label>
          </div>
        }

        <label class="select-label">
          <span class="sc-visually-hidden">Units</span>
          <select class="toolbar__select" [value]="store.units()" (change)="onUnits($event)">
            <option value="metric">Metric (m)</option>
            <option value="imperial">Imperial (ft, in)</option>
          </select>
        </label>

        <div class="toolbar__save">
          <span class="save-state sc-muted" aria-live="polite">{{ saveState() }}</span>
          <button
            scButton
            size="sm"
            type="button"
            [disabled]="!store.dirty() || store.saving() || store.problems().length > 0"
            (click)="save()"
          >
            <svg lucideSave aria-hidden="true"></svg> Save plan
          </button>
        </div>
      </div>

      @if (store.conflict()) {
        <sc-alert tone="info">
          Someone saved this room's plan since you opened it.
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
      @if (tagging()) {
        <sc-alert tone="info">
          Select the wall this photo shows on the plan.
          <button scButton="ghost" size="sm" type="button" (click)="tagging.set(null)">Cancel</button>
        </sc-alert>
      }

      <div class="workspace">
        <div class="canvas">
          @if (view() === 'plan') {
            <sc-geometry-editor
              class="editor"
              [geometry]="geometry"
              [selection]="store.selection()"
              [units]="store.units()"
              [mode]="mode()"
              [tagging]="!!tagging()"
              (edited)="onEdit($event)"
              (gestureEnded)="store.endGesture()"
              (selected)="onSelect($event)"
              (drawn)="onDrawn($event)"
              (drawCancelled)="mode.set('select')"
            />
          } @else {
            <sc-room-preview class="editor" [geometry]="geometry" [textureUrls]="textureUrls()" />
          }
          @if (store.problems().length > 0) {
            <div class="problems" role="status" aria-live="polite">
              <p class="problems__title">Fix before saving:</p>
              <ul>
                @for (p of store.problems().slice(0, 4); track $index) {
                  <li>{{ p }}</li>
                }
              </ul>
            </div>
          }
        </div>

        <aside class="side" aria-label="Plan details">
          <div class="tabs" role="tablist" aria-label="Panels">
            <button
              id="sc-tab-properties"
              class="tab"
              type="button"
              role="tab"
              aria-controls="sc-panel-properties"
              [attr.aria-selected]="panel() === 'properties'"
              [attr.tabindex]="panel() === 'properties' ? 0 : -1"
              (click)="panel.set('properties')"
              (keydown)="onTabKey($event)"
            >
              Properties
            </button>
            <button
              id="sc-tab-photos"
              class="tab"
              type="button"
              role="tab"
              aria-controls="sc-panel-photos"
              [attr.aria-selected]="panel() === 'photos'"
              [attr.tabindex]="panel() === 'photos' ? 0 : -1"
              (click)="panel.set('photos')"
              (keydown)="onTabKey($event)"
            >
              Photos ({{ store.photos().length }})
            </button>
          </div>
          @if (panel() === 'properties') {
            <div id="sc-panel-properties" role="tabpanel" aria-labelledby="sc-tab-properties" class="panel">
              <sc-plan-inspector
                [geometry]="geometry"
                [selection]="store.selection()"
                [units]="store.units()"
                [wallLabels]="store.wallLabels()"
                [textures]="store.textureByWall()"
                [message]="message()"
                (edited)="onEdit($event)"
                (selected)="store.select($event)"
                (wallRemoved)="removeWall($event)"
                (said)="message.set($event)"
              />
            </div>
          } @else {
            <div id="sc-panel-photos" role="tabpanel" aria-labelledby="sc-tab-photos" class="panel">
              <sc-photo-reference-panel
                [photos]="store.photos()"
                [walls]="savedWalls()"
                [textures]="store.textures()"
                [dirty]="store.dirty()"
                [taggingPhotoId]="tagging()"
                (tagged)="store.tagPhoto($event.photoId, $event.wallId)"
                (tagByClick)="startTagging($event)"
                (texture)="pickTexture($event)"
                (removeTexture)="store.deleteTexture($event)"
                (expired)="refreshMedia()"
              />
            </div>
          }
        </aside>
      </div>

      <sc-confirm-dialog #confirmLoss heading="Save and clear photo links?" confirmLabel="Save plan">
        <p>{{ lossText() }}</p>
      </sc-confirm-dialog>
      <sc-confirm-dialog #confirmReplace heading="Replace the outline?" confirmLabel="Replace">
        <p>The current walls, doors and windows are replaced. You can undo this until you leave the page.</p>
      </sc-confirm-dialog>
      <sc-texture-picker #picker [walls]="savedWalls()" [resolveUrl]="resolveMedia" />
    }
  `,
})
export class RoomPlanner {
  readonly roomId = input.required<string>();

  protected readonly store = inject(RoomPlanStore);
  private readonly api = inject(ProjectsApi);
  protected readonly view = signal<View>('plan');
  protected readonly mode = signal<EditorMode>('select');
  protected readonly panel = signal<Panel>('properties');
  protected readonly tagging = signal<string | null>(null);
  protected readonly message = signal<string | null>(null);
  protected readonly templates = signal<readonly RoomTemplateResponse[]>([]);
  protected readonly justSaved = signal(false);
  private readonly confirmLoss = viewChild<ConfirmDialog>('confirmLoss');
  private readonly confirmReplace = viewChild<ConfirmDialog>('confirmReplace');
  private readonly picker = viewChild<TexturePicker>('picker');
  private lastRefresh = 0;

  protected readonly resolveMedia = (path: string): string | null => this.api.mediaUrl(path);

  protected readonly savedWalls = computed(() => {
    const labels = this.store.wallLabels();
    return (this.store.saved()?.walls ?? []).map((w, i) => ({
      id: w.id,
      label: labels.get(w.id) ?? `Wall ${i + 1}`,
    }));
  });

  protected readonly textureUrls = computed(() => {
    const walls = new Set(this.store.geometry()?.walls.map((w) => w.id) ?? []);
    const urls = new Map<string, string>();
    for (const t of this.store.textures()) {
      const url = this.api.mediaUrl(t.url);
      if (url && walls.has(t.wallId)) urls.set(t.wallId, url);
    }
    return urls;
  });

  protected readonly saveState = computed(() => {
    if (this.store.saving()) return 'Saving…';
    if (this.store.dirty()) return 'Unsaved changes';
    return this.justSaved() ? 'Saved' : 'All changes saved';
  });

  protected readonly lossText = computed(() => {
    const { walls, tags, textures } = this.store.lossOnSave();
    const parts = [
      tags > 0 ? `${tags} photo tag${tags === 1 ? '' : 's'}` : null,
      textures > 0 ? `${textures} wall texture${textures === 1 ? '' : 's'}` : null,
    ].filter(Boolean);
    return `${walls === 1 ? 'A wall you removed has' : 'Walls you removed have'} ${parts.join(' and ')}. Saving clears ${parts.length > 1 || tags + textures > 1 ? 'them' : 'it'}; the photos themselves are kept.`;
  });

  constructor() {
    effect(() => {
      const id = this.roomId();
      untracked(() => void this.store.load(id));
    });
    this.api.listTemplates().then(
      (t) => this.templates.set(t),
      () => undefined,
    );
  }

  /** For the route guard: true when leaving would lose edits. */
  hasUnsavedChanges(): boolean {
    return this.store.dirty();
  }

  protected onEdit(edit: GeometryEdit): void {
    this.justSaved.set(false);
    this.store.apply(edit.geometry, edit.mergeKey);
  }

  protected onSelect(selection: PlanSelection): void {
    const photoId = this.tagging();
    if (photoId && selection?.kind === 'wall') {
      this.tagging.set(null);
      void this.store.tagPhoto(photoId, selection.id);
      this.panel.set('photos');
      return;
    }
    this.message.set(null);
    this.store.select(selection);
    if (selection) this.panel.set('properties');
  }

  protected toggleDraw(): void {
    this.mode.update((m) => (m === 'draw' ? 'select' : 'draw'));
    this.store.select(null);
  }

  protected async onDrawn(points: Point[]): Promise<void> {
    const current = this.store.geometry();
    const saved = this.store.saved();
    if (!current || !saved) return;
    this.mode.set('select');
    this.store.apply(withFreshIds(geometryFromPoints(points, current), saved));
    this.store.select(null);
  }

  protected async onTemplate(event: Event): Promise<void> {
    const select = event.target as HTMLSelectElement;
    const template = this.templates().find((t) => t.id === select.value);
    select.value = '';
    const current = this.store.geometry();
    const saved = this.store.saved();
    if (!template || !current || !saved) return;
    if (!(await this.confirmReplace()?.ask())) return;
    this.store.apply(withFreshIds(template.geometry, saved));
    this.store.select(null);
  }

  protected onUnits(event: Event): void {
    this.store.setUnits((event.target as HTMLSelectElement).value as LengthUnits);
  }

  /** The room opens on that side; its place on the plan stays, dashed, to put the wall back. */
  protected removeWall(wallId: string): void {
    const geometry = this.store.geometry();
    const next = geometry ? openWall(geometry, wallId) : null;
    if (!next) return;
    const name = this.store.wallLabels().get(wallId) ?? 'The wall';
    this.onEdit({ geometry: next.geometry, mergeKey: null });
    this.store.select(null);
    this.message.set(`${name} is removed. Undo, or the dashed line on the plan, brings it back.`);
  }

  protected show3d(): void {
    this.mode.set('select');
    this.tagging.set(null);
    this.view.set('3d');
  }

  protected async save(): Promise<void> {
    const loss = this.store.lossOnSave();
    if (loss.tags + loss.textures > 0 && !(await this.confirmLoss()?.ask())) return;
    if (await this.store.save()) this.justSaved.set(true);
  }

  protected startTagging(photoId: string | null): void {
    this.tagging.set(photoId);
    if (photoId) {
      this.view.set('plan');
      this.mode.set('select');
    }
  }

  protected async pickTexture(photo: PhotoResponse): Promise<void> {
    const existing = this.store.textures().find((t) => t.photoId === photo.id);
    const choice = await this.picker()?.open(
      photo,
      existing?.wallId ?? photo.wallTag ?? null,
      existing?.corners,
    );
    if (choice) await this.store.createTexture(photo.id, choice.wallId, choice.corners);
  }

  protected refreshMedia(): void {
    // Signed links last five minutes; don't hammer the API if an image keeps failing.
    const now = Date.now();
    if (now - this.lastRefresh < 30_000) return;
    this.lastRefresh = now;
    void this.store.refreshMedia();
  }

  protected onTabKey(event: KeyboardEvent): void {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const next: Panel = this.panel() === 'properties' ? 'photos' : 'properties';
    this.panel.set(next);
    queueMicrotask(() => document.getElementById(`sc-tab-${next}`)?.focus());
  }

  protected onKey(event: KeyboardEvent): void {
    const target = event.target as HTMLElement | null;
    if (target && /^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName)) return;
    const mod = event.ctrlKey || event.metaKey;
    if (!mod) {
      if (event.key === 'Escape' && this.tagging()) this.tagging.set(null);
      return;
    }
    const key = event.key.toLowerCase();
    if (key === 'z' && !event.shiftKey) {
      event.preventDefault();
      this.store.undo();
    } else if ((key === 'z' && event.shiftKey) || key === 'y') {
      event.preventDefault();
      this.store.redo();
    } else if (key === 's') {
      event.preventDefault();
      if (this.store.dirty() && this.store.problems().length === 0) void this.save();
    }
  }

  protected onBeforeUnload(event: BeforeUnloadEvent): void {
    if (this.store.dirty()) event.preventDefault();
  }
}
