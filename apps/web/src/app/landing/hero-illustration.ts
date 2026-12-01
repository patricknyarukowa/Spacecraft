import { ChangeDetectionStrategy, Component } from '@angular/core';

/**
 * Original axonometric line illustration of a living room with a painted feature wall and a dimension
 * line: a lightweight stand-in for the hero render until real renders exist (no external assets).
 */
@Component({
  selector: 'sc-hero-illustration',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <svg
      viewBox="60 0 500 490"
      role="img"
      aria-labelledby="hero-art-title"
      class="art"
      stroke-linejoin="round"
      stroke-linecap="round"
    >
      <title id="hero-art-title">
        A living room modelled in 3D, with a sage feature wall and its measured length.
      </title>

      <!-- floor -->
      <polygon class="floor" points="300,220 525.2,350 317.4,470 92.2,340" />
      <g class="planks">
        <line x1="265.4" y1="240" x2="490.6" y2="370" />
        <line x1="230.7" y1="260" x2="455.9" y2="390" />
        <line x1="196.1" y1="280" x2="421.3" y2="410" />
        <line x1="161.4" y1="300" x2="386.6" y2="430" />
        <line x1="126.8" y1="320" x2="352" y2="450" />
      </g>

      <!-- walls -->
      <polygon class="wall-left" points="300,220 92.2,340 92.2,140 300,20" />
      <polygon class="wall-feature" points="300,220 525.2,350 525.2,150 300,20" />

      <!-- window (left wall) -->
      <polygon class="window" points="248,160 161.4,210 161.4,130 248,80" />
      <line class="line" x1="204.7" y1="185" x2="204.7" y2="105" />
      <line class="line" x1="248" y1="120" x2="161.4" y2="170" />

      <!-- framed print (feature wall) -->
      <polygon class="print" points="377.9,155 447.2,195 447.2,145 377.9,105" />
      <polygon class="print-inner" points="386.6,152 438.5,182 438.5,152 386.6,122" />

      <!-- rug -->
      <polygon class="rug" points="256.7,295 403.9,380 300,440 152.8,355" />

      <!-- sofa -->
      <polygon class="sofa-top" points="291.3,250 412.6,320 473.2,285 352,215" />
      <polygon class="sofa-front" points="291.3,285 412.6,355 412.6,320 291.3,250" />
      <polygon class="sofa-side" points="412.6,355 473.2,320 473.2,285 412.6,320" />
      <polygon class="sofa-back-top" points="334.6,185 455.9,255 473.2,245 352,175" />
      <polygon class="sofa-back-front" points="334.6,225 455.9,295 455.9,255 334.6,185" />
      <polygon class="sofa-side" points="455.9,295 473.2,285 473.2,245 455.9,255" />

      <!-- coffee table -->
      <line class="line" x1="230.7" y1="334" x2="230.7" y2="360" />
      <line class="line" x1="300" y1="374" x2="300" y2="400" />
      <line class="line" x1="343.3" y1="349" x2="343.3" y2="375" />
      <polygon class="table-edge" points="230.7,334 300,374 343.3,349 343.3,345 300,370 230.7,330" />
      <polygon class="table-top" points="274,305 343.3,345 300,370 230.7,330" />

      <!-- floor lamp -->
      <line class="line" x1="152.8" y1="335" x2="152.8" y2="190" />
      <ellipse class="line-fill" cx="152.8" cy="335" rx="12" ry="5" />
      <polygon class="shade" points="140,190 165.6,190 160,165 145.6,165" />

      <!-- plant -->
      <polygon class="pot" points="472,330 492,330 489,352 475,352" />
      <circle class="leaf" cx="482" cy="312" r="14" />
      <circle class="leaf leaf--dark" cx="472" cy="302" r="10" />
      <circle class="leaf" cx="492" cy="298" r="9" />

      <!-- dimension line along the right floor edge -->
      <g class="dimension">
        <line x1="538.2" y1="357.5" x2="330.4" y2="477.5" />
        <line x1="533.9" y1="350" x2="542.5" y2="365" />
        <line x1="326.1" y1="470" x2="334.7" y2="485" />
        <text x="446" y="408" transform="rotate(-30 446 408)" text-anchor="middle">4.10 m</text>
      </g>
    </svg>
  `,
  styles: `
    :host {
      display: block;
    }
    .art {
      width: 100%;
      height: auto;
      overflow: visible;
    }
    polygon,
    ellipse,
    circle {
      stroke: var(--sc-color-text);
      stroke-opacity: 0.55;
      stroke-width: 1.25;
    }
    .floor {
      fill: #e9dfcf;
    }
    .planks line {
      stroke: #b9a98f;
      stroke-width: 1;
      stroke-opacity: 0.5;
    }
    .wall-left {
      fill: #f3f0eb;
    }
    .wall-feature {
      fill: var(--sc-color-accent);
    }
    .window {
      fill: #fdfcfa;
    }
    .print {
      fill: var(--sc-color-bg);
    }
    .print-inner {
      fill: #d9c3a5;
      stroke-opacity: 0.25;
    }
    .rug {
      fill: #f4efe6;
    }
    .sofa-top,
    .sofa-back-top {
      fill: #e3d9ca;
    }
    .sofa-front,
    .sofa-back-front {
      fill: #d6cab8;
    }
    .sofa-side {
      fill: #c8bba7;
    }
    .table-top {
      fill: #ffffff;
    }
    .table-edge {
      fill: #ddd3c4;
    }
    .shade {
      fill: #f7f1e6;
    }
    .pot {
      fill: #c9a98b;
    }
    .leaf {
      fill: #6f8670;
      stroke-opacity: 0.35;
    }
    .leaf--dark {
      fill: #4f6250;
    }
    .line {
      stroke: var(--sc-color-text);
      stroke-opacity: 0.55;
      stroke-width: 1.25;
      fill: none;
    }
    .line-fill {
      fill: #ddd3c4;
    }
    .dimension line {
      stroke: var(--sc-color-accent-strong);
      stroke-width: 1.25;
    }
    .dimension text {
      fill: var(--sc-color-accent-strong);
      font-family: var(--sc-font-sans);
      font-size: 13px;
      font-weight: 500;
      letter-spacing: 0.04em;
    }
  `,
})
export class HeroIllustration {}
