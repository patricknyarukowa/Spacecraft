import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { FenceStyle, RoofType, RoomShape, StairType } from '@spacecraft/planner/engine';

export type BuildIconName =
  | `shape:${RoomShape}`
  | `stair:${StairType}`
  | `roof:${RoofType}`
  | `fence:${FenceStyle}`
  | 'size'
  | 'draw-wall'
  | 'add-wall'
  | 'plot'
  | 'ground'
  | 'path'
  | 'fence'
  | 'pool:rectangle'
  | 'pool:rounded'
  | 'pool:oval'
  | 'pool:outline'
  | 'pond';

interface Drawing {
  /** Filled and outlined. */
  readonly solid?: string;
  /** Outlines only: treads, ridges, rails. */
  readonly lines?: string;
  /** Dashed outlines. */
  readonly dashed?: string;
}

const HOUSE = 'M13 27h22v11H13z';

/** Our own drawings on a 48 x 48 square: rooms and stairs from above, roofs and fences from the front. */
const DRAWINGS: Record<BuildIconName, Drawing> = {
  'shape:rectangle': { solid: 'M8 13h32v22H8z' },
  'shape:l': { solid: 'M9 9h14v15h16v15H9z' },
  'shape:t': { solid: 'M8 10h32v13H31v16H17V23H8z' },
  'shape:u': { solid: 'M8 10h11v15h10V10h11v28H8z' },
  'shape:cut-corner': { solid: 'M8 11h21l11 11v15H8z' },
  'shape:angled': { solid: 'M8 18 40 10v28H8z' },
  size: { solid: 'M15 9h25v22H15z', lines: 'M15 38h25M15 35.5v5M40 35.5v5M9 9v22M6.500 9h5M6.500 31h5' },
  'draw-wall': {
    solid: 'M22 9h5v18h-5z',
    lines: 'M8 9h32v30H8zM24.500 39v-3',
    dashed: 'M24.500 27v9',
  },
  'add-wall': { solid: 'M15 21h18v6H15z', lines: 'M8 9h32v30H8z' },
  'stair:straight': { solid: 'M6 17h36v14H6z', lines: 'M12 17v14M18 17v14M24 17v14M30 17v14M36 17v14' },
  'stair:l': {
    solid: 'M8 8h12v20h20v12H8z',
    lines: 'M8 13h12M8 18h12M8 23h12M8 28h12v12M25 28v12M30 28v12M35 28v12',
  },
  'stair:u': {
    solid: 'M8 9h32v30H8z',
    lines: 'M24 18v21M8 18h32M8 23h32M8 28h32M8 33h32',
  },
  'stair:spiral': {
    solid: 'M24 8a16 16 0 1 0 0 32a16 16 0 1 0 0-32z',
    lines:
      'M24 24V8M24 24l11.300-11.300M24 24h16M24 24l11.300 11.300M24 24v16M24 24 12.700 35.300M24 24H8M24 24 12.700 12.700',
  },
  'roof:flat': { solid: 'M8 21h32v6H8z', lines: HOUSE },
  'roof:shed': { solid: 'M9 27V21L39 12v15z', lines: HOUSE },
  'roof:gable': { solid: 'M8 27 24 11l16 16z', lines: HOUSE },
  'roof:hip': { solid: 'M8 27 17 14h14l9 13z', lines: `${HOUSE}M17 14l4 13M31 14l-4 13` },
  'roof:pyramid': { solid: 'M8 27 24 10l16 17z', lines: `${HOUSE}M24 10l5 17` },
  'fence:picket': {
    solid: 'M9 17l3-4 3 4v20H9zM21 17l3-4 3 4v20h-6zM33 17l3-4 3 4v20h-6z',
    lines: 'M6 22h36M6 31h36',
  },
  'fence:panel': { solid: 'M7 14h34v22H7z', lines: 'M15.500 14v22M24 14v22M32.500 14v22' },
  'fence:post-and-rail': { solid: 'M8 12h5v26H8zM35 12h5v26h-5z', lines: 'M13 18h22M13 25h22M13 32h22' },
  'fence:wire': {
    lines: 'M9 11v27M39 11v27M9 15l30 18M9 33l30-18M9 15h30M9 33h30M9 24l15-9 15 9-15 9z',
  },
  'fence:brick-wall': {
    solid: 'M7 14h34v21H7z',
    lines: 'M7 21h34M7 28h34M18 14v7M30 14v7M12.500 21v7M24 21v7M35.500 21v7M18 28v7M30 28v7',
  },
  'fence:stone-wall': {
    solid: 'M7 35V20l5-5 9 1 7-2 8 2 5 5v14z',
    lines: 'M7 26l8-2 7 3 9-3 10 2M15 24l2-8.500M22 27l-2 8M31 24l-1-9.500M31 24l3 11',
  },
  'fence:hedge': {
    solid: 'M7 37V23a5 5 0 0 1 7-5a6 6 0 0 1 10-2a6 6 0 0 1 10 2a5 5 0 0 1 7 5v14z',
    lines: 'M14 26h3M24 23h3M32 27h3M20 31h3M29 32h3',
  },
  plot: { dashed: 'M7 9h34v30H7z', solid: 'M16 18h16v12H16z' },
  ground: { solid: 'M5 37 17 17l8 11 5-6 13 15z' },
  path: { solid: 'M15 41c0-12 14-10 13-19-.500-5-5-7-5-14h7c0 6 5 8 5.500 14C36 32 24 32 24 41z' },
  fence: {
    solid: 'M9 17l3-4 3 4v20H9zM21 17l3-4 3 4v20h-6zM33 17l3-4 3 4v20h-6z',
    lines: 'M6 22h36M6 31h36',
  },
  'pool:rectangle': {
    solid: 'M7 13h34v22H7z',
    lines: 'M13 21c3-3 5 3 8 0s5 3 8 0M19 28c3-3 5 3 8 0s5 3 8 0',
  },
  'pool:rounded': {
    solid: 'M16 13h16a9 9 0 0 1 9 9v4a9 9 0 0 1-9 9H16a9 9 0 0 1-9-9v-4a9 9 0 0 1 9-9z',
    lines: 'M14 21c3-3 5 3 8 0s5 3 8 0M19 28c3-3 5 3 8 0s5 3 8 0',
  },
  'pool:oval': {
    solid: 'M24 12c10 0 17 5 17 12s-7 12-17 12S7 31 7 24s7-12 17-12z',
    lines: 'M14 21c3-3 5 3 8 0s5 3 8 0M18 28c3-3 5 3 8 0s5 3 8 0',
  },
  'pool:outline': { dashed: 'M8 15l15-5 17 8-4 18-20 3z', lines: 'M16 24c3-3 5 3 8 0s5 3 8 0' },
  pond: {
    solid: 'M12 16c6-7 15-2 20-1 9 2 11 12 5 17-6 6-12 0-18 3C10 39 3 26 12 16z',
    lines: 'M15 24c3-3 5 3 8 0s5 3 8 0',
  },
};

/** A tile's drawing in the rail panels (ADR-157). Decorative: the tile's label names it. */
@Component({
  selector: 'sc-build-icon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host {
      display: block;
    }
    svg {
      display: block;
      width: 100%;
      height: 100%;
      fill: none;
      stroke: var(--sc-color-text);
      stroke-width: 1.5;
      stroke-linejoin: round;
      stroke-linecap: round;
    }
    .solid {
      fill: var(--sc-color-surface);
    }
    .dashed {
      stroke-dasharray: 3 3;
    }
  `,
  template: `
    @let d = drawing();
    <svg viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      @if (d.dashed) {
        <path class="dashed" [attr.d]="d.dashed" />
      }
      @if (d.solid) {
        <path class="solid" [attr.d]="d.solid" />
      }
      @if (d.lines) {
        <path [attr.d]="d.lines" />
      }
    </svg>
  `,
})
export class BuildIcon {
  readonly name = input.required<BuildIconName>();
  protected readonly drawing = computed(() => DRAWINGS[this.name()]);
}
