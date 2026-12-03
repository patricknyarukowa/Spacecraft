import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import qrcode from 'qrcode-generator';

/** Modules of white space around the code, as the QR specification asks for. */
const QUIET_ZONE = 4;

/**
 * Draws a QR code as one SVG path from bound attributes (no innerHTML), using qrcode-generator (MIT).
 * Dark modules on a light background, whatever the theme, because some scanners can't read inverted codes.
 */
@Component({
  selector: 'sc-qr-code',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <svg
      role="img"
      [attr.aria-label]="label()"
      [attr.viewBox]="viewBox()"
      shape-rendering="crispEdges"
      xmlns="http://www.w3.org/2000/svg"
    >
      <rect width="100%" height="100%" fill="#fff" />
      <path [attr.d]="path()" fill="#000" />
    </svg>
  `,
  styles: `
    :host {
      display: block;
      width: 12rem;
      max-width: 100%;
    }
    svg {
      display: block;
      width: 100%;
      height: auto;
      border-radius: var(--sc-radius-sm);
    }
  `,
})
export class QrCode {
  readonly value = input.required<string>();
  readonly label = input('QR code');

  private readonly code = computed(() => {
    const code = qrcode(0, 'M');
    code.addData(this.value(), 'Byte');
    code.make();
    return code;
  });

  protected readonly viewBox = computed(() => {
    const size = this.code().getModuleCount() + QUIET_ZONE * 2;
    return `0 0 ${size} ${size}`;
  });

  protected readonly path = computed(() => {
    const code = this.code();
    const count = code.getModuleCount();
    const parts: string[] = [];
    for (let row = 0; row < count; row++) {
      for (let col = 0; col < count; col++) {
        if (code.isDark(row, col)) {
          parts.push(`M${col + QUIET_ZONE} ${row + QUIET_ZONE}h1v1h-1z`);
        }
      }
    }
    return parts.join('');
  });
}
