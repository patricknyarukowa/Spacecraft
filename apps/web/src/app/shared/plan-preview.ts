import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { planOutline } from '@spacecraft/planner/engine';
import type { RoomGeometry } from '@spacecraft/shared/models';

/**
 * Top-down outline of a room with its doors and windows, drawn from geometry with plain attribute bindings
 * (no HTML strings). Decorative unless given a label; the dimensions are also stated in text.
 */
@Component({
  selector: 'sc-plan-preview',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (outline(); as plan) {
      <svg
        class="preview"
        [attr.viewBox]="plan.viewBox"
        preserveAspectRatio="xMidYMid meet"
        [attr.role]="label() ? 'img' : null"
        [attr.aria-label]="label() ? label() + ': ' + size() : null"
        [attr.aria-hidden]="label() ? null : 'true'"
        focusable="false"
      >
        <path class="preview__room" [attr.d]="plan.path" />
        @for (opening of plan.openings; track opening.id) {
          <line
            [class]="opening.type === 'door' ? 'preview__door' : 'preview__window'"
            [attr.x1]="opening.x1"
            [attr.y1]="opening.y1"
            [attr.x2]="opening.x2"
            [attr.y2]="opening.y2"
          />
        }
      </svg>
    }
  `,
  styles: `
    :host {
      display: block;
    }
    .preview {
      display: block;
      width: 100%;
      aspect-ratio: 4 / 3;
      border-radius: var(--sc-radius-md);
      background: var(--sc-color-bg);

      .preview__room {
        fill: var(--sc-color-accent-soft);
        stroke: var(--sc-color-text);
        stroke-linejoin: round;
        vector-effect: non-scaling-stroke;
        stroke-width: 2;
      }

      .preview__door,
      .preview__window {
        vector-effect: non-scaling-stroke;
        stroke-width: 5;
        stroke-linecap: butt;
      }

      .preview__door {
        stroke: var(--sc-color-warning);
      }

      .preview__window {
        stroke: var(--sc-color-accent-strong);
      }
    }
  `,
})
export class PlanPreview {
  readonly geometry = input.required<RoomGeometry | null>();
  readonly label = input<string | null>(null);

  protected readonly outline = computed(() => {
    const geometry = this.geometry();
    return geometry ? planOutline(geometry) : null;
  });

  protected readonly size = computed(() => {
    const plan = this.outline();
    return plan ? `${(plan.widthMm / 1000).toFixed(2)} m by ${(plan.depthMm / 1000).toFixed(2)} m` : '';
  });
}
