import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
  viewChildren,
} from '@angular/core';
import { LucideArrowLeftRight, LucideBox, LucideDownload, LucideMap } from '@lucide/angular';
import type { HouseDocument } from '@spacecraft/planner/engine';
import { ProjectsApi } from '@spacecraft/projects/state';
import { ApiError } from '@spacecraft/shared/data-access';
import type {
  CatalogueItemResponse,
  HouseResponse,
  HouseVersionResponse,
  WallTextureResponse,
} from '@spacecraft/shared/models';
import { Alert, Button } from '@spacecraft/shared/ui';
import type { CompareLayout, CompareSide } from './design-compare-3d';
import type { CompareMode, ComparePair } from './design-compare';
import { houseDocumentOf } from './house-editor.store';
import { houseDifferences } from './house-differences';
import { HousePlanView } from './house-plan-view';
import { type HouseCameraPose, HouseView3d } from './house-view-3d';
import { exportFileName, IMAGE_SAVER, joinImages } from './image-export';

interface CompareSideData {
  readonly id: string;
  readonly name: string;
  readonly doc: HouseDocument;
}

const SHOW = { showAbove: false, walls: 'cut', showRoofs: false } as const;

/**
 * Two versions of a house compared (PLAN section 20.4): one floor at a time, in 3D with the two cameras kept in step,
 * or as plans; side by side (stacked on a phone) or one at a time with a toggle; and what differs, grouped by room.
 * Read-only. The host page sets `projectId`, `a` and `b` (house version ids) and moves to the pair in `picked`.
 */
@Component({
  selector: 'sc-house-compare',
  imports: [
    Alert,
    Button,
    HousePlanView,
    HouseView3d,
    LucideArrowLeftRight,
    LucideBox,
    LucideDownload,
    LucideMap,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './design-compare.scss',
  styles: `
    .stage__view--hidden {
      visibility: hidden;
    }
    .views {
      position: absolute;
      inset: 0;
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 2px;
    }
    .views > * {
      position: relative;
      min-width: 0;
      min-height: 0;
    }
    .stage--portrait .views {
      grid-template-columns: 1fr;
      grid-template-rows: 1fr 1fr;
    }
    .stage--single .views {
      grid-template-columns: 1fr;
      grid-template-rows: 1fr;
    }
    .stage--single .views > * {
      grid-area: 1 / 1;
    }
    .group {
      margin-block-end: var(--sc-space-4);
    }
    .group__title {
      margin: 0 0 var(--sc-space-1);
      font-size: var(--sc-text-base, 1rem);
    }
    .group__same {
      margin: 0;
    }
  `,
  template: `
    @if (notFound()) {
      <sc-alert tone="info">One of these versions no longer exists, or the link is wrong.</sc-alert>
    } @else if (error(); as error) {
      <sc-alert tone="danger">{{ error }}</sc-alert>
    }

    @if (pair(); as pair) {
      <div class="bar" role="toolbar" aria-label="Compare tools">
        <div class="pickers">
          <label class="picker">
            <span class="picker__label">First version</span>
            <select class="picker__select" [value]="pair.a.id" (change)="pick('a', $event)">
              @for (v of house()?.versions ?? []; track v.id) {
                <option [value]="v.id" [selected]="v.id === pair.a.id">{{ v.name }}</option>
              }
            </select>
          </label>
          <button
            scButton="ghost"
            size="sm"
            type="button"
            aria-label="Swap the versions"
            title="Swap the versions"
            (click)="swap()"
          >
            <svg lucideArrowLeftRight aria-hidden="true"></svg>
          </button>
          <label class="picker">
            <span class="picker__label">Second version</span>
            <select class="picker__select" [value]="pair.b.id" (change)="pick('b', $event)">
              @for (v of house()?.versions ?? []; track v.id) {
                <option [value]="v.id" [selected]="v.id === pair.b.id">{{ v.name }}</option>
              }
            </select>
          </label>
          @if (floors().length > 1) {
            <label class="picker">
              <span class="picker__label">Floor</span>
              <select
                class="picker__select"
                data-testid="compare-floor"
                [value]="level()"
                (change)="setLevel($event)"
              >
                @for (f of floors(); track f.level) {
                  <option [value]="f.level" [selected]="f.level === level()">{{ f.name }}</option>
                }
              </select>
            </label>
          }
        </div>

        <div class="segments" role="radiogroup" aria-label="View">
          <button
            class="segment"
            type="button"
            role="radio"
            [attr.aria-checked]="effectiveMode() === '3d'"
            [disabled]="noWebGl()"
            (click)="mode.set('3d')"
          >
            <svg lucideBox aria-hidden="true"></svg> 3D
          </button>
          <button
            class="segment"
            type="button"
            role="radio"
            [attr.aria-checked]="effectiveMode() === 'plan'"
            (click)="mode.set('plan')"
          >
            <svg lucideMap aria-hidden="true"></svg> Plan
          </button>
        </div>

        <div class="segments" role="radiogroup" aria-label="Layout">
          <button
            class="segment"
            type="button"
            role="radio"
            [attr.aria-checked]="layout() === 'split'"
            (click)="layout.set('split')"
          >
            Side by side
          </button>
          <button
            class="segment"
            type="button"
            role="radio"
            [attr.aria-checked]="layout() === 'toggle'"
            (click)="layout.set('toggle')"
          >
            One at a time
          </button>
        </div>

        @if (layout() === 'toggle') {
          <button scButton="secondary" size="sm" type="button" (click)="flip()">
            Show {{ (shown() === 'a' ? pair.b : pair.a).name }}
          </button>
        }

        <button
          scButton="ghost"
          size="sm"
          type="button"
          class="bar__export"
          [disabled]="exporting()"
          (click)="exportView()"
        >
          <svg lucideDownload aria-hidden="true"></svg> Export image
        </button>
      </div>

      <div
        #stage
        class="stage"
        [class.stage--portrait]="portrait()"
        [class.stage--single]="layout() === 'toggle'"
      >
        <div class="views">
          @for (side of sides; track side) {
            @let data = side === 'a' ? pair.a : pair.b;
            @if (effectiveMode() === '3d') {
              <!-- Both stay drawn in "one at a time", the hidden one under the shown one, so the cameras stay in step. -->
              <sc-house-view-3d
                [class.stage__view--hidden]="!isVisible(side)"
                [attr.aria-hidden]="!isVisible(side)"
                [attr.data-side]="side"
                [house]="data.doc"
                [catalogue]="catalogue()"
                [level]="level()"
                [show]="show"
                [interactive]="false"
                [textureUrls]="textureUrls()"
                [resolveUrl]="resolveMedia"
                [description]="
                  data.name +
                  ' in 3D, ' +
                  floorName() +
                  '. Drag to orbit both views, scroll or pinch to zoom.'
                "
                (cameraMoved)="follow(side, $event)"
                (unsupported)="noWebGl.set(true)"
              />
            } @else if (isVisible(side)) {
              <sc-house-plan-view
                [house]="data.doc"
                [level]="level()"
                [catalogue]="catalogue()"
                [interactive]="false"
                [description]="'Plan of ' + floorName() + ' in ' + data.name"
              />
            }
          }
        </div>
        <div class="labels" aria-hidden="true">
          @for (side of visibleSides(); track side) {
            <span class="label" [class.label--b]="side === 'b' && layout() === 'split'">{{
              side === 'a' ? pair.a.name : pair.b.name
            }}</span>
          }
        </div>
      </div>
      <p class="sc-visually-hidden" aria-live="polite">{{ announcement() }}</p>

      <section class="differences" aria-labelledby="differences-title">
        <h2 id="differences-title" class="differences__title">What differs</h2>
        @for (group of differences(); track group.id) {
          <section class="group" [attr.aria-labelledby]="'differs-' + group.id">
            <h3 class="group__title" [id]="'differs-' + group.id">{{ group.title }}</h3>
            @if (group.rows.length === 0) {
              <p class="sc-muted group__same">The same in both.</p>
            } @else {
              <table class="table">
                <thead>
                  <tr>
                    <th scope="col"><span class="sc-visually-hidden">Aspect</span></th>
                    <th scope="col">{{ pair.a.name }}</th>
                    <th scope="col">{{ pair.b.name }}</th>
                  </tr>
                </thead>
                <tbody>
                  @for (row of group.rows; track row.label) {
                    <tr class="differs">
                      <th scope="row">{{ row.label }}</th>
                      <td>{{ row.a }}</td>
                      <td>{{ row.b }}</td>
                    </tr>
                  }
                </tbody>
              </table>
            }
          </section>
        }
      </section>
    } @else if (loading()) {
      <p class="sc-muted">Loading the versions…</p>
    }
  `,
})
export class HouseCompare {
  readonly projectId = input.required<string>();
  readonly a = input.required<string>();
  readonly b = input.required<string>();
  readonly picked = output<ComparePair>();

  private readonly api = inject(ProjectsApi);
  private readonly saver = inject(IMAGE_SAVER);
  protected readonly sides: readonly CompareSide[] = ['a', 'b'];
  protected readonly show = SHOW;
  protected readonly mode = signal<CompareMode>('3d');
  protected readonly layout = signal<CompareLayout>('split');
  protected readonly shown = signal<CompareSide>('a');
  protected readonly level = signal(0);
  protected readonly noWebGl = signal(false);
  protected readonly portrait = signal(false);
  protected readonly loading = signal(false);
  protected readonly notFound = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly exporting = signal(false);
  protected readonly announcement = signal('');
  protected readonly house = signal<HouseResponse | null>(null);
  protected readonly pair = signal<{ readonly a: CompareSideData; readonly b: CompareSideData } | null>(null);
  protected readonly catalogue = signal<ReadonlyMap<string, CatalogueItemResponse>>(new Map());
  private readonly textures = signal<readonly { roomId: string; list: readonly WallTextureResponse[] }[]>([]);
  private readonly stage = viewChild<ElementRef<HTMLElement>>('stage');
  private readonly views3d = viewChildren(HouseView3d);
  private readonly plans = viewChildren(HousePlanView);
  private loadId = 0;

  protected readonly resolveMedia = (path: string): string | null => this.api.mediaUrl(path);
  protected readonly effectiveMode = computed<CompareMode>(() => (this.noWebGl() ? 'plan' : this.mode()));
  protected readonly visibleSides = computed<CompareSide[]>(() =>
    this.layout() === 'toggle' ? [this.shown()] : ['a', 'b'],
  );
  protected readonly floors = computed(() =>
    [...(this.pair()?.a.doc.layout.floors ?? [])].sort((x, y) => y.level - x.level),
  );
  protected readonly floorName = computed(
    () => this.floors().find((f) => f.level === this.level())?.name ?? 'this floor',
  );

  protected readonly textureUrls = computed(() => {
    const out = new Map<string, Map<string, string>>();
    for (const { roomId, list } of this.textures()) {
      const urls = new Map<string, string>();
      for (const t of list) {
        const url = this.api.mediaUrl(t.url);
        if (url) urls.set(t.wallId, url);
      }
      if (urls.size) out.set(roomId, urls);
    }
    return out;
  });

  protected readonly differences = computed(() => {
    const pair = this.pair();
    if (!pair) return [];
    const photoWalls = new Map(
      [...this.textureUrls()].map(([roomId, urls]) => [roomId, new Set(urls.keys())]),
    );
    return houseDifferences(pair.a.doc, pair.b.doc, this.catalogue(), photoWalls);
  });

  constructor() {
    effect(() => {
      const projectId = this.projectId();
      const a = this.a();
      const b = this.b();
      untracked(() => void this.load(projectId, a, b));
    });

    const observer = globalThis.ResizeObserver
      ? new ResizeObserver(([entry]) => {
          const box = entry?.contentRect;
          if (box) this.portrait.set(box.height > box.width);
        })
      : null;
    effect((onCleanup) => {
      const stage = this.stage()?.nativeElement;
      if (!observer || !stage) return;
      observer.observe(stage);
      onCleanup(() => observer.unobserve(stage));
    });
    inject(DestroyRef).onDestroy(() => observer?.disconnect());
  }

  protected isVisible(side: CompareSide): boolean {
    return this.layout() === 'split' || this.shown() === side;
  }

  private async load(projectId: string, a: string, b: string): Promise<void> {
    const id = ++this.loadId;
    this.loading.set(true);
    this.error.set(null);
    this.notFound.set(false);
    try {
      const [house, first, second] = await Promise.all([
        this.api.getHouse(projectId),
        this.api.getHouseVersion(a),
        this.api.getHouseVersion(b),
      ]);
      if (first.projectId !== projectId || second.projectId !== projectId) {
        throw new Error('These versions belong to different houses, so they cannot be compared.');
      }
      const textures = await Promise.all(
        house.rooms.map(async (r) => ({ roomId: r.id, list: await this.api.listWallTextures(r.id) })),
      );
      if (id !== this.loadId) return;
      this.house.set(house);
      this.textures.set(textures);
      this.catalogue.set(new Map([...first.catalogue, ...second.catalogue].map((c) => [c.id, c])));
      this.pair.set({ a: sideOf(house, first), b: sideOf(house, second) });
      if (!house.layout.floors.some((f) => f.level === this.level())) this.level.set(0);
    } catch (error) {
      if (id !== this.loadId) return;
      if (error instanceof ApiError && error.status === 404) {
        this.notFound.set(true);
        this.pair.set(null);
      } else {
        this.error.set(
          error instanceof ApiError
            ? error.userMessage
            : error instanceof Error
              ? error.message
              : 'The versions could not be loaded.',
        );
      }
    } finally {
      if (id === this.loadId) this.loading.set(false);
    }
  }

  /** One view's camera moved: the other one goes to the same place. */
  protected follow(side: CompareSide, pose: HouseCameraPose): void {
    for (const view of this.views3d()) {
      if (view !== this.viewOf(side)) view.setCameraPose(pose);
    }
  }

  private viewOf(side: CompareSide): HouseView3d | undefined {
    return this.views3d()[side === 'a' ? 0 : 1];
  }

  protected setLevel(event: Event): void {
    this.level.set(Number((event.target as HTMLSelectElement).value));
    this.announce(`Showing ${this.floorName()}.`);
  }

  protected pick(side: CompareSide, event: Event): void {
    const id = (event.target as HTMLSelectElement).value;
    const pair = this.pair();
    if (!pair) return;
    this.picked.emit(side === 'a' ? { a: id, b: pair.b.id } : { a: pair.a.id, b: id });
  }

  protected swap(): void {
    const pair = this.pair();
    if (pair) this.picked.emit({ a: pair.b.id, b: pair.a.id });
  }

  protected flip(): void {
    this.shown.set(this.shown() === 'a' ? 'b' : 'a');
    const pair = this.pair();
    if (pair) this.announce(`Showing ${(this.shown() === 'a' ? pair.a : pair.b).name}.`);
  }

  /** What is on screen as one PNG: both versions side by side (or stacked), or the one shown. */
  protected async exportView(): Promise<void> {
    const pair = this.pair();
    if (!pair) return;
    this.exporting.set(true);
    try {
      const parts = (
        await Promise.all(
          this.visibleSides().map((side) =>
            this.effectiveMode() === '3d'
              ? this.viewOf(side)?.exportImage(2)
              : this.plans()[this.layout() === 'toggle' ? 0 : side === 'a' ? 0 : 1]?.exportImage(2),
          ),
        )
      ).filter((p): p is Blob => !!p);
      if (parts.length === 0) return;
      const image =
        parts.length > 1 ? await joinImages(parts, this.portrait() ? 'column' : 'row', '#faf8f5') : parts[0];
      const names =
        this.layout() === 'toggle'
          ? [this.house()?.projectName ?? 'house', (this.shown() === 'a' ? pair.a : pair.b).name]
          : [this.house()?.projectName ?? 'house', pair.a.name, 'vs', pair.b.name];
      const name = exportFileName([
        ...names,
        this.floorName(),
        this.effectiveMode() === 'plan' ? 'plan' : null,
      ]);
      if ((await this.saver.save(image, name)) === 'saved') this.announce(`Saved ${name}.`);
    } catch {
      this.error.set('The image could not be exported. Please try again.');
    } finally {
      this.exporting.set(false);
    }
  }

  private announce(text: string): void {
    this.announcement.set('');
    queueMicrotask(() => this.announcement.set(text));
  }
}

function sideOf(house: HouseResponse, version: HouseVersionResponse): CompareSideData {
  return { id: version.id, name: version.name, doc: houseDocumentOf(house, version) };
}
