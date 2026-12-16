import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  effect,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import type { PhotoBox } from '@spacecraft/shared/models';
import { cropRegion } from './reconstruction-model';

/** Canvas size in CSS pixels; drawn at the screen's pixel ratio. */
const WIDTH = 112;
const HEIGHT = 84;

/**
 * Where something was found in a photo (ADR-125): the found box and a little around it, drawn on a canvas from the
 * photo thumbnail the user can already see, with the box outlined. No new endpoint and no new copy of the photo;
 * the image is only drawn, never read back, so a cross-origin thumbnail (the Android app) is fine.
 */
@Component({
  selector: 'sc-photo-crop',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <canvas
      #canvas
      [attr.width]="pixels().w"
      [attr.height]="pixels().h"
      role="img"
      [attr.aria-label]="label()"
    >
    </canvas>
  `,
  styles: `
    :host {
      display: block;
      flex: none;
      /* Pages size it with these, so their styles never fight the component's. */
      width: var(--sc-crop-width, ${WIDTH}px);
      height: var(--sc-crop-height, ${HEIGHT}px);
      border-radius: var(--sc-radius-sm, 6px);
      overflow: hidden;
      background: var(--sc-color-bg);
    }
    canvas {
      display: block;
      width: 100%;
      height: 100%;
    }
  `,
})
export class PhotoCropComponent {
  /** The thumbnail's URL, as the app loads it (null: nothing to draw). */
  readonly url = input<string | null>(null);
  readonly box = input.required<PhotoBox>();
  readonly label = input('Where it was seen in the photo');

  private readonly canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('canvas');
  protected readonly pixels = signal({
    w: Math.round(WIDTH * (globalThis.devicePixelRatio || 1)),
    h: Math.round(HEIGHT * (globalThis.devicePixelRatio || 1)),
  });

  constructor() {
    let image: HTMLImageElement | null = null;
    inject(DestroyRef).onDestroy(() => {
      if (image) image.onload = null;
    });
    effect(() => {
      const url = this.url();
      const box = this.box();
      const canvas = this.canvas().nativeElement;
      if (image) image.onload = null;
      if (!url) return;
      image = new Image();
      image.decoding = 'async';
      const current = image;
      current.onload = () => drawCrop(canvas, current, box);
      current.src = url;
    });
  }
}

/** Draws the crop to fill the canvas (centred, cut to its shape) and outlines the found box. */
export function drawCrop(
  canvas: HTMLCanvasElement,
  image: { naturalWidth: number; naturalHeight: number } & CanvasImageSource,
  box: PhotoBox,
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx || !image.naturalWidth || !image.naturalHeight) return;
  const region = cropRegion(box);
  let sx = region.x * image.naturalWidth;
  let sy = region.y * image.naturalHeight;
  let sw = region.w * image.naturalWidth;
  let sh = region.h * image.naturalHeight;
  // Widen the region (within the photo) to the canvas's shape rather than stretch it.
  const target = canvas.width / canvas.height;
  if (sw / sh < target) {
    const grow = sh * target - sw;
    sx = Math.max(0, Math.min(image.naturalWidth - sw - grow, sx - grow / 2));
    sw = Math.min(image.naturalWidth, sw + grow);
  } else {
    const grow = sw / target - sh;
    sy = Math.max(0, Math.min(image.naturalHeight - sh - grow, sy - grow / 2));
    sh = Math.min(image.naturalHeight, sh + grow);
  }
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  const scaleX = canvas.width / sw;
  const scaleY = canvas.height / sh;
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = Math.max(2, canvas.width / 60);
  ctx.strokeRect(
    (box.x * image.naturalWidth - sx) * scaleX,
    (box.y * image.naturalHeight - sy) * scaleY,
    box.w * image.naturalWidth * scaleX,
    box.h * image.naturalHeight * scaleY,
  );
}
