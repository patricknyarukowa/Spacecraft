import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import type { TutorialArt } from './tutorial';

/**
 * Line drawings for the photo tutorial, drawn for Spacecraft in the design tokens (ADR-115): one stroke colour for
 * the scene, the accent for what the step is about, and the danger colour for "don't". Decorative to assistive
 * technology except for the label passed in.
 */
@Component({
  selector: 'sc-tutorial-art',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'sc-tutorial-art' },
  styles: `
    :host {
      display: block;
      color: var(--sc-color-text-muted, #6b6560);
    }
    svg {
      display: block;
      width: 100%;
      height: auto;
    }
    .s {
      fill: none;
      stroke: currentColor;
      stroke-width: 2;
      stroke-linecap: round;
      stroke-linejoin: round;
    }
    .a {
      fill: none;
      stroke: var(--sc-color-accent-strong, #5f735f);
      stroke-width: 2.5;
      stroke-linecap: round;
      stroke-linejoin: round;
    }
    .af {
      fill: var(--sc-color-accent-strong, #5f735f);
      opacity: 0.15;
    }
    .x {
      fill: none;
      stroke: var(--sc-color-danger, #b3402a);
      stroke-width: 3;
      stroke-linecap: round;
    }
    .t {
      fill: currentColor;
      font: 600 12px var(--sc-font-sans, sans-serif);
    }
  `,
  template: `
    <svg viewBox="0 0 320 180" role="img" [attr.aria-label]="label()">
      @switch (art()) {
        @case ('lights') {
          <path class="s" d="M40 160V40h240v120M40 160h240" />
          <path class="s" d="M160 40v18" />
          <path class="a" d="M148 58h24l-6 12h-12z" />
          <path class="a" d="M160 80v10M140 76l-6 8M180 76l6 8" />
          <path class="s" d="M70 70h50v60H70z M95 70v60" />
          <path class="a" d="M70 70c-10 20-10 40 0 60M120 70c10 20 10 40 0 60" />
        }
        @case ('phone-level') {
          <rect class="a" x="100" y="60" width="120" height="64" rx="10" />
          <circle class="s" cx="208" cy="92" r="4" />
          <path class="s" d="M30 92h50M240 92h50" stroke-dasharray="6 6" />
          <path class="s" d="M160 140v26M140 166h40" />
          <text class="t" x="128" y="40">level, chest height</text>
        }
        @case ('whole-wall') {
          <path class="s" d="M20 160h280M20 30h280" />
          <path class="a" d="M180 30v130M300 30v130" />
          <path class="af" d="M180 30h120v130H180z" />
          <circle class="s" cx="50" cy="70" r="10" />
          <path class="s" d="M50 80v45M50 125l-10 35M50 125l10 35M50 95l22 0" />
          <rect class="s" x="72" y="88" width="10" height="14" rx="2" />
          <path class="a" d="M82 95l98-65M82 95l98 65" stroke-dasharray="5 5" />
        }
        @case ('foreground') {
          <rect class="s" x="20" y="30" width="130" height="100" rx="6" />
          <path class="s" d="M20 70h130" />
          <rect class="s" x="30" y="85" width="110" height="45" rx="4" />
          <path class="x" d="M30 145l110-10M30 135l110 10" />
          <rect class="a" x="170" y="30" width="130" height="100" rx="6" />
          <path class="s" d="M170 70h130M260 95h30v35h-30z" />
          <path class="a" d="M220 150l10 10 20-20" />
        }
        @case ('turn') {
          <rect class="s" x="80" y="30" width="160" height="120" />
          <circle class="a" cx="160" cy="90" r="8" />
          <path class="a" d="M160 60a30 30 0 1 1-30 30" />
          <path class="a" d="M124 82l6 8 8-6" />
          <text class="t" x="150" y="24">1</text>
          <text class="t" x="248" y="94">2</text>
          <text class="t" x="150" y="168">3</text>
          <text class="t" x="66" y="94">4</text>
        }
        @case ('door-window') {
          <path class="s" d="M50 150V50h60v100M98 100h4" />
          <path
            class="a"
            d="M36 40h14M36 40v14M124 40h-14M124 40v14M36 160h14M36 160v-14M124 160h-14M124 160v-14"
          />
          <path class="s" d="M200 60h80v60h-80zM240 60v60M200 90h80" />
          <path
            class="a"
            d="M186 46h14M186 46v14M294 46h-14M294 46v14M186 134h14M186 134v-14M294 134h-14M294 134v-14"
          />
        }
        @case ('measure') {
          <rect class="s" x="60" y="30" width="200" height="120" />
          <path class="a" d="M60 165h200M60 158v14M260 158v14" />
          <path class="a" d="M275 30v120M268 30h14M268 150h14" />
          <text class="t" x="138" y="178">length</text>
          <text class="t" x="282" y="94">width</text>
        }
        @case ('good-poor') {
          <rect class="a" x="20" y="30" width="130" height="100" rx="6" />
          <path class="s" d="M20 60h130M20 110h130M60 75h30v35H60z" />
          <path class="a" d="M70 150l10 10 20-20" />
          <rect class="s" x="170" y="30" width="130" height="100" rx="6" />
          <path class="s" d="M200 60h60v40h-60zM205 100v25M255 100v25" />
          <path class="x" d="M225 140l20 20M245 140l-20 20" />
        }
        @case ('original-file') {
          <rect class="a" x="30" y="30" width="110" height="120" rx="6" />
          <text class="t" x="52" y="96">4000 px</text>
          <rect class="s" x="200" y="70" width="70" height="76" rx="6" />
          <text class="t" x="208" y="112">800 px</text>
          <path class="x" d="M200 70l70 76M270 70l-70 76" />
          <path class="s" d="M150 90h40M180 82l10 8-10 8" />
        }
        @case ('no-panorama') {
          <path class="s" d="M20 70q140-40 280 0v50q-140 40-280 0z" />
          <path class="s" d="M60 80v40M120 72v48M200 72v48M260 80v40" />
          <path class="x" d="M120 40l80 120M200 40l-80 120" />
        }
        @case ('assign-walls') {
          <rect class="s" x="190" y="40" width="110" height="100" />
          <path class="a" d="M190 40h110" />
          <rect class="s" x="20" y="30" width="60" height="44" rx="4" />
          <rect class="s" x="20" y="100" width="60" height="44" rx="4" />
          <path class="a" d="M80 52l110-12" stroke-dasharray="5 5" />
          <path class="s" d="M80 122l110 18" stroke-dasharray="5 5" />
          <text class="t" x="230" y="34">Wall 1</text>
          <text class="t" x="230" y="160">Wall 3</text>
        }
      }
    </svg>
  `,
})
export class TutorialArtComponent {
  readonly art = input.required<TutorialArt>();
  readonly label = input.required<string>();
}
