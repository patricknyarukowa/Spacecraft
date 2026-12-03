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
import { ProjectsApi } from '@spacecraft/projects/state';
import { ApiError } from '@spacecraft/shared/data-access';
import type {
  DesignResponse,
  DesignSummary,
  RoomResponse,
  WallTextureResponse,
} from '@spacecraft/shared/models';
import { Alert, Button } from '@spacecraft/shared/ui';
import {
  DesignCompare3d,
  type CompareDesignInput,
  type CompareLayout,
  type CompareSide,
} from './design-compare-3d';
import { designDifferences } from './design-differences';
import { DesignPlanView } from './design-plan-view';
import { exportFileName, IMAGE_SAVER, joinImages } from './image-export';

export type CompareMode = '3d' | 'plan';

/** The pair the user picked; the host page puts it in the URL. */
export interface ComparePair {
  readonly a: string;
  readonly b: string;
}

/**
 * Two designs of one room compared (CLAUDE.md section 5, PLAN section 7.5): in 3D through one linked camera, or as
 * plans, side by side (stacked on a phone) or one at a time with a toggle, plus a line-by-line summary of what
 * differs. Read-only. The host page sets `a` and `b` (design ids) and moves to the pair in `picked`.
 */
@Component({
  selector: 'sc-design-compare',
  imports: [
    Alert,
    Button,
    DesignCompare3d,
    DesignPlanView,
    LucideArrowLeftRight,
    LucideBox,
    LucideDownload,
    LucideMap,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './design-compare.scss',
  template: `
    @if (notFound()) {
      <sc-alert tone="info">One of these designs no longer exists, or the link is wrong.</sc-alert>
    } @else if (error(); as error) {
      <sc-alert tone="danger">{{ error }}</sc-alert>
    }

    @if (pair(); as pair) {
      <div class="bar" role="toolbar" aria-label="Compare tools">
        <div class="pickers">
          <label class="picker">
            <span class="picker__label">First design</span>
            <select class="picker__select" [value]="pair.a.id" (change)="pick('a', $event)">
              @for (d of designs(); track d.id) {
                <option [value]="d.id" [selected]="d.id === pair.a.id">{{ d.name }}</option>
              }
            </select>
          </label>
          <button
            scButton="ghost"
            size="sm"
            type="button"
            aria-label="Swap the designs"
            title="Swap the designs"
            (click)="swap()"
          >
            <svg lucideArrowLeftRight aria-hidden="true"></svg>
          </button>
          <label class="picker">
            <span class="picker__label">Second design</span>
            <select class="picker__select" [value]="pair.b.id" (change)="pick('b', $event)">
              @for (d of designs(); track d.id) {
                <option [value]="d.id" [selected]="d.id === pair.b.id">{{ d.name }}</option>
              }
            </select>
          </label>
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
        @if (effectiveMode() === '3d') {
          <sc-design-compare-3d
            class="stage__view"
            [geometry]="pair.room.geometry"
            [a]="pair.inA"
            [b]="pair.inB"
            [layout]="layout()"
            [shown]="shown()"
            [textureUrls]="textureUrls()"
            [resolveUrl]="resolveMedia"
            [label]="label3d()"
            (unsupported)="noWebGl.set(true)"
          />
        } @else {
          <div class="plans">
            @for (side of visibleSides(); track side) {
              <sc-design-plan-view
                class="plans__view"
                [geometry]="pair.room.geometry"
                [scene]="side === 'a' ? pair.a.scene : pair.b.scene"
                [catalogue]="side === 'a' ? pair.inA.catalogue : pair.inB.catalogue"
                [interactive]="false"
                [label]="'Plan of ' + (side === 'a' ? pair.a.name : pair.b.name)"
              />
            }
          </div>
        }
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
        <table class="table">
          <thead>
            <tr>
              <th scope="col"><span class="sc-visually-hidden">Aspect</span></th>
              <th scope="col">{{ pair.a.name }}</th>
              <th scope="col">{{ pair.b.name }}</th>
            </tr>
          </thead>
          <tbody>
            @for (row of differences(); track row.label) {
              <tr [class.differs]="row.differs">
                <th scope="row">
                  {{ row.label }}
                  @if (row.differs) {
                    <span class="sc-visually-hidden">(different)</span>
                  }
                </th>
                <td>{{ row.a }}</td>
                <td>{{ row.b }}</td>
              </tr>
            }
          </tbody>
        </table>
      </section>
    } @else if (loading()) {
      <p class="sc-muted">Loading the designs…</p>
    }
  `,
})
export class DesignCompare {
  readonly a = input.required<string>();
  readonly b = input.required<string>();
  readonly picked = output<ComparePair>();

  private readonly api = inject(ProjectsApi);
  private readonly saver = inject(IMAGE_SAVER);
  protected readonly mode = signal<CompareMode>('3d');
  protected readonly layout = signal<CompareLayout>('split');
  protected readonly shown = signal<CompareSide>('a');
  protected readonly noWebGl = signal(false);
  protected readonly portrait = signal(false);
  protected readonly loading = signal(false);
  protected readonly notFound = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly exporting = signal(false);
  protected readonly announcement = signal('');
  protected readonly designs = signal<readonly DesignSummary[]>([]);
  private readonly textures = signal<readonly WallTextureResponse[]>([]);
  protected readonly pair = signal<{
    readonly room: RoomResponse;
    readonly a: DesignResponse;
    readonly b: DesignResponse;
    readonly inA: CompareDesignInput;
    readonly inB: CompareDesignInput;
  } | null>(null);
  private readonly stage = viewChild<ElementRef<HTMLElement>>('stage');
  private readonly view3d = viewChild(DesignCompare3d);
  private readonly plans = viewChildren(DesignPlanView);
  private loadId = 0;

  protected readonly resolveMedia = (path: string): string | null => this.api.mediaUrl(path);
  protected readonly effectiveMode = computed<CompareMode>(() => (this.noWebGl() ? 'plan' : this.mode()));
  protected readonly visibleSides = computed<CompareSide[]>(() =>
    this.layout() === 'toggle' ? [this.shown()] : ['a', 'b'],
  );

  protected readonly differences = computed(() => {
    const pair = this.pair();
    if (!pair) return [];
    const names = new Map([...pair.inA.catalogue, ...pair.inB.catalogue]);
    return designDifferences(pair.a.scene, pair.b.scene, names, new Set(this.textureUrls().keys()));
  });

  protected readonly textureUrls = computed(() => {
    const walls = new Set(this.pair()?.room.geometry.walls.map((w) => w.id) ?? []);
    const urls = new Map<string, string>();
    for (const t of this.textures()) {
      const url = this.api.mediaUrl(t.url);
      if (url && walls.has(t.wallId)) urls.set(t.wallId, url);
    }
    return urls;
  });

  protected readonly label3d = computed(() => {
    const pair = this.pair();
    if (!pair) return '';
    const where = this.portrait() ? 'above' : 'left';
    return this.layout() === 'toggle'
      ? `${(this.shown() === 'a' ? pair.a : pair.b).name} in 3D. Drag to orbit, scroll or pinch to zoom.`
      : `${pair.a.name} (${where}) and ${pair.b.name} in 3D, seen from the same place. Drag to orbit both, scroll or pinch to zoom.`;
  });

  constructor() {
    effect(() => {
      const a = this.a();
      const b = this.b();
      untracked(() => void this.load(a, b));
    });

    // Side by side on a landscape stage, stacked on a portrait one (as the 3D view splits it).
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

  private async load(a: string, b: string): Promise<void> {
    const id = ++this.loadId;
    this.loading.set(true);
    this.error.set(null);
    this.notFound.set(false);
    try {
      const [first, second] = await Promise.all([this.api.getDesign(a), this.api.getDesign(b)]);
      if (first.roomId !== second.roomId) {
        throw new Error('These designs belong to different rooms, so they cannot be compared.');
      }
      const [room, designs, textures] = await Promise.all([
        this.api.getRoom(first.roomId),
        this.api.listDesigns(first.roomId),
        this.api.listWallTextures(first.roomId),
      ]);
      if (id !== this.loadId) return;
      this.designs.set(designs);
      this.textures.set(textures);
      this.pair.set({ room, a: first, b: second, inA: compareInput(first), inB: compareInput(second) });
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
              : 'The designs could not be loaded.',
        );
      }
    } finally {
      if (id === this.loadId) this.loading.set(false);
    }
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

  /** What is on screen as one PNG: both designs side by side (or stacked), or the one shown. */
  protected async exportView(): Promise<void> {
    const pair = this.pair();
    if (!pair) return;
    this.exporting.set(true);
    try {
      let image: Blob | null;
      if (this.effectiveMode() === '3d') {
        image = (await this.view3d()?.exportImage(2)) ?? null;
      } else {
        const parts = await Promise.all(this.plans().map((p) => p.exportImage(2)));
        image =
          parts.length > 1
            ? await joinImages(parts, this.portrait() ? 'column' : 'row', '#faf8f5')
            : (parts[0] ?? null);
      }
      if (!image) return;
      const names =
        this.layout() === 'toggle'
          ? [pair.room.name, (this.shown() === 'a' ? pair.a : pair.b).name]
          : [pair.room.name, pair.a.name, 'vs', pair.b.name];
      const name = exportFileName([...names, this.effectiveMode() === 'plan' ? 'plan' : null]);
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

function compareInput(design: DesignResponse): CompareDesignInput {
  return { scene: design.scene, catalogue: new Map(design.catalogue.map((c) => [c.id, c])) };
}
