import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  effect,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import type { RoomGeometry } from '@spacecraft/shared/models';

type SceneHost = import('@spacecraft/planner/three').SceneHost;

/** Wait this long after the last edit before rebuilding the 3D room (a drag emits many edits). */
const REBUILD_DELAY_MS = 120;

/**
 * The room in 3D (orbit view). Three.js is imported dynamically when this component first renders, so it stays out
 * of every other bundle (CLAUDE.md section 5). Without WebGL it says so instead of failing.
 */
@Component({
  selector: 'sc-room-preview',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host {
      position: relative;
      display: block;
      min-height: 240px;
      border-radius: var(--sc-radius-lg);
      overflow: hidden;
      background: var(--sc-color-surface-sunken);
      border: var(--sc-border-width) solid var(--sc-color-border);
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
      padding: var(--sc-space-4);
      text-align: center;
      color: var(--sc-color-text-muted);
    }
  `,
  template: `
    <div
      #stage
      class="stage"
      role="img"
      [attr.aria-label]="'3D view of the room. Drag to orbit, scroll or pinch to zoom.'"
      [attr.data-state]="state()"
    ></div>
    @if (state() === 'loading') {
      <p class="note">Loading the 3D view…</p>
    } @else if (state() === 'unsupported') {
      <p class="note">This device can't show the 3D view (WebGL is not available).</p>
    }
  `,
})
export class RoomPreview {
  readonly geometry = input.required<RoomGeometry>();
  /** Signed texture URLs by wall id. */
  readonly textureUrls = input<ReadonlyMap<string, string>>(new Map());

  protected readonly state = signal<'loading' | 'ready' | 'unsupported'>('loading');
  private readonly stage = viewChild.required<ElementRef<HTMLDivElement>>('stage');
  private readonly host = signal<SceneHost | null>(null);

  constructor() {
    const destroyRef = inject(DestroyRef);
    let destroyed = false;
    destroyRef.onDestroy(() => {
      destroyed = true;
      this.host()?.dispose();
    });

    afterNextRender(async () => {
      try {
        const { SceneHost } = await import('@spacecraft/planner/three');
        if (destroyed) return;
        this.host.set(new SceneHost(this.stage().nativeElement));
        this.state.set('ready');
      } catch {
        this.state.set('unsupported');
      }
    });

    let timer: ReturnType<typeof setTimeout> | undefined;
    destroyRef.onDestroy(() => clearTimeout(timer));
    effect(() => {
      const host = this.host();
      const geometry = this.geometry();
      const urls = this.textureUrls();
      if (!host) return;
      clearTimeout(timer);
      timer = setTimeout(() => void host.setRoom(geometry, { showCeiling: false }, urls), REBUILD_DELAY_MS);
    });
  }

  /** Re-frames the camera on the whole room. */
  reset(): void {
    this.host()?.frameRoom(this.geometry());
  }
}
