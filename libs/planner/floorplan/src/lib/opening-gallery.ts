import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import type { OpeningStyle, OpeningType } from '@spacecraft/planner/engine';

export interface OpeningChoice {
  readonly type: OpeningType;
  readonly style?: OpeningStyle;
}

interface Kind extends OpeningChoice {
  readonly name: string;
}

/** Every door, archway and window there is to add, in the order the menus show them. */
export const OPENING_CHOICES: readonly Kind[] = [
  { name: 'Door', type: 'door', style: 'single' },
  { name: 'Double door', type: 'door', style: 'double' },
  { name: 'Sliding door', type: 'door', style: 'sliding' },
  { name: 'Entry door', type: 'door', style: 'entry' },
  { name: 'Garage door', type: 'door', style: 'garage' },
  { name: 'Doorway', type: 'passage' },
  { name: 'Arched doorway', type: 'passage', style: 'arch' },
  { name: 'Window', type: 'window', style: 'casement' },
  { name: 'Sliding window', type: 'window', style: 'sliding' },
  { name: 'Fixed window', type: 'window', style: 'fixed' },
];

/**
 * Each kind from the front on a 48 x 48 square: the outline, then its panels, glazing and handles. On the plan the
 * windows are all the same thin bar, so a menu of plan symbols didn't tell them apart (ADR-157).
 */
const DRAWINGS: Record<string, { readonly solid: string; readonly lines: string }> = {
  Door: { solid: 'M15 7h18v34H15z', lines: 'M10 41h28M19 11h10v10H19zM19 25h10v12H19zM30.500 23v2' },
  'Double door': {
    solid: 'M9 7h30v34H9z',
    lines: 'M5 41h38M24 7v34M13 11h7v26h-7zM28 11h7v26h-7zM22 23v3M26 23v3',
  },
  'Sliding door': {
    solid: 'M7 8h34v32H7z',
    lines: 'M4 40h40M25 8v32M22 8v32M11 24h7M15.500 21.500 18 24l-2.500 2.500M28 21v6',
  },
  'Entry door': {
    solid: 'M12 7h24v34H12z',
    lines: 'M8 41h32M17 7v34M20.500 12h12v6h-12zM20.500 22h12M20.500 28h12M20.500 34h12M33.500 24v3',
  },
  'Garage door': {
    solid: 'M5 12h38v28H5z',
    lines: 'M5 19h38M5 26h38M5 33h38M14.500 12v7M24 12v7M33.500 12v7',
  },
  Doorway: { solid: 'M15 8h18v33H15z', lines: 'M8 41h7M33 41h7M11 41V4h26v37' },
  'Arched doorway': {
    solid: 'M15 41V17a9 9 0 0 1 18 0v24z',
    lines: 'M8 41h32M11 41V17a13 13 0 0 1 26 0v24',
  },
  Window: {
    solid: 'M9 11h30v25H9z',
    lines: 'M6 39.500h36M24 11v25M12.500 14.500h8v18h-8zM27.500 14.500h8v18h-8zM22 23v3M26 23v3',
  },
  'Sliding window': {
    solid: 'M6 14h36v20H6z',
    lines: 'M4 37.500h40M23 14v20M26 14v20M11 24h7M15.500 21.500 18 24l-2.500 2.500',
  },
  'Fixed window': { solid: 'M8 10h32v27H8z', lines: 'M12 14h24v19H12zM17 27l8-9M22 29l9-10' },
};

/** A door, window or archway seen from the front. Decorative: the label beside it names it. */
@Component({
  selector: 'sc-opening-picture',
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
  `,
  template: `
    @let d = drawing();
    <svg viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <path class="solid" [attr.d]="d.solid" />
      <path [attr.d]="d.lines" />
    </svg>
  `,
})
export class OpeningPicture {
  readonly choice = input.required<OpeningChoice>();
  protected readonly drawing = computed(() => {
    const c = this.choice();
    const kind =
      OPENING_CHOICES.find((k) => k.type === c.type && k.style === c.style) ??
      OPENING_CHOICES.find((k) => k.type === c.type) ??
      OPENING_CHOICES[0];
    return DRAWINGS[kind.name];
  });
}

/**
 * The kinds of door and window to add to a wall (ADR-123), each pictured from the front. Picking one adds it at the
 * middle of the wall's widest free stretch.
 */
@Component({
  selector: 'sc-opening-gallery',
  imports: [OpeningPicture],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host {
      display: block;
    }
    .gallery {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(5.25rem, 1fr));
      gap: var(--sc-space-3, 0.75rem) var(--sc-space-2, 0.5rem);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    button {
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
      width: 100%;
      height: 100%;
      padding: 0;
      border: none;
      border-radius: var(--sc-radius-md, 12px);
      background: none;
      color: var(--sc-color-text);
      font: inherit;
      font-size: var(--sc-text-xs, 0.75rem);
      font-weight: 500;
      line-height: 1.3;
      text-align: center;
      cursor: pointer;
    }
    button:focus-visible {
      outline: none;
      box-shadow: var(--sc-focus-ring);
    }
    sc-opening-picture {
      box-sizing: border-box;
      width: 100%;
      aspect-ratio: 1;
      padding: var(--sc-space-2, 0.5rem);
      border-radius: var(--sc-radius-md, 12px);
      background: var(--sc-color-surface-sunken);
      transition: background-color 150ms ease-out;
    }
    @media (hover: hover) {
      button:hover sc-opening-picture {
        background: var(--sc-color-accent-soft);
      }
    }
    @media (prefers-reduced-motion: reduce) {
      sc-opening-picture {
        transition: none;
      }
    }
  `,
  template: `
    <ul class="gallery" [attr.aria-label]="label()">
      @for (tile of tiles(); track tile.name) {
        <li>
          <button type="button" (click)="chosen.emit(choice(tile))">
            <sc-opening-picture [choice]="tile" />
            {{ tile.name }}
          </button>
        </li>
      }
    </ul>
  `,
})
export class OpeningGallery {
  /** Only these kinds (Build shows doors, windows and archways apart, ADR-134); all of them by default. */
  readonly types = input<readonly OpeningType[] | null>(null);
  readonly label = input('Doors and windows to add');
  readonly chosen = output<OpeningChoice>();
  protected readonly tiles = computed(() => {
    const types = this.types();
    return types ? OPENING_CHOICES.filter((t) => types.includes(t.type)) : OPENING_CHOICES;
  });

  protected choice(tile: Kind): OpeningChoice {
    return tile.style ? { type: tile.type, style: tile.style } : { type: tile.type };
  }
}
