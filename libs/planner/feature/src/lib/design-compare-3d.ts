import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import type { CatalogueItemResponse, RoomGeometry, SceneDocument } from '@spacecraft/shared/models';

type CompareView = import('@spacecraft/planner/three').CompareView;
type FurnitureLookup = import('@spacecraft/planner/three').FurnitureLookup;
export type CompareLayout = 'split' | 'toggle';
export type CompareSide = 'a' | 'b';

/** One side of a comparison: the scene and the catalogue items it places. */
export interface CompareDesignInput {
  readonly scene: SceneDocument;
  readonly catalogue: ReadonlyMap<string, CatalogueItemResponse>;
}

/**
 * Two designs of one room in 3D, drawn by one WebGL context through one camera (PLAN section 7.5): orbiting either
 * half moves both. Three.js loads when this first renders. Without WebGL it reports `unsupported` so the page can
 * fall back to the plans.
 */
@Component({
  selector: 'sc-design-compare-3d',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host {
      position: relative;
      display: block;
      overflow: hidden;
      background: var(--sc-color-surface-sunken);
    }
    .stage {
      position: absolute;
      inset: 0;
    }
    .note {
      position: absolute;
      inset: 0;
      display: grid;
      place-items: center;
      margin: 0;
      color: var(--sc-color-text-muted);
    }
  `,
  template: `
    <div #stage class="stage" role="img" [attr.aria-label]="label()" [attr.data-state]="state()"></div>
    @if (state() === 'loading') {
      <p class="note">Loading the 3D view…</p>
    }
  `,
})
export class DesignCompare3d {
  readonly geometry = input.required<RoomGeometry>();
  readonly a = input.required<CompareDesignInput>();
  readonly b = input.required<CompareDesignInput>();
  readonly layout = input<CompareLayout>('split');
  readonly shown = input<CompareSide>('a');
  readonly textureUrls = input<ReadonlyMap<string, string>>(new Map());
  readonly label = input('Two designs of the room in 3D. Drag to orbit both, scroll or pinch to zoom.');
  /** Turns server-relative media paths into loadable URLs (the Android app needs the API origin). */
  readonly resolveUrl = input<(path: string) => string | null>((path) => path);

  readonly unsupported = output<void>();

  protected readonly state = signal<'loading' | 'ready' | 'unsupported'>('loading');
  private readonly stage = viewChild.required<ElementRef<HTMLDivElement>>('stage');
  private readonly view = signal<CompareView | null>(null);

  constructor() {
    let destroyed = false;
    inject(DestroyRef).onDestroy(() => {
      destroyed = true;
      this.view()?.dispose();
    });

    afterNextRender(async () => {
      try {
        const { CompareView } = await import('@spacecraft/planner/three');
        if (destroyed) return;
        const coarse = globalThis.matchMedia?.('(pointer: coarse)').matches ?? false;
        this.view.set(
          new CompareView(this.stage().nativeElement, {
            lowPower: coarse,
            modelsPending: (count) => {
              this.stage().nativeElement.dataset['models'] = count > 0 ? 'loading' : 'loaded';
            },
          }),
        );
        this.state.set('ready');
      } catch {
        this.state.set('unsupported');
        this.unsupported.emit();
      }
    });

    effect(() => {
      const view = this.view();
      const geometry = this.geometry();
      const urls = this.textureUrls();
      if (view) void view.setRoom(geometry, urls);
    });

    effect(() => {
      const view = this.view();
      if (!view) return;
      const resolve = this.resolveUrl();
      const lookupFor =
        (catalogue: ReadonlyMap<string, CatalogueItemResponse>): FurnitureLookup =>
        (id) => {
          const item = catalogue.get(id);
          return item
            ? {
                modelUrl: item.modelUrl ? resolve(item.modelUrl) : null,
                variants: new Map(item.variants.map((v) => [v.name, v.colourHex])),
              }
            : undefined;
        };
      const a = this.a();
      const b = this.b();
      view.setDesigns(
        { scene: a.scene, lookup: lookupFor(a.catalogue) },
        { scene: b.scene, lookup: lookupFor(b.catalogue) },
      );
    });

    effect(() => this.view()?.setLayout(this.layout(), this.shown()));
  }

  /** What is on screen as a PNG at `scale` times its size (null before the view is ready). */
  exportImage(scale = 2): Promise<Blob> | null {
    return this.view()?.exportImage(scale) ?? null;
  }

  resetCamera(): void {
    this.view()?.frameRoom();
  }
}
