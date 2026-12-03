import { describe, expect, it } from 'vitest';
import { exportFileName, shouldCaptureThumbnail, standaloneSvg, THUMBNAIL_INTERVAL_MS } from './image-export';

describe('exportFileName', () => {
  it('builds a short, safe name from the room and design', () => {
    expect(exportFileName(['Main bedroom', 'Proposal A'])).toBe('main-bedroom-proposal-a.png');
    expect(exportFileName(['../../etc/passwd', 'a\\b:c*?"<>|'])).toBe('etc-passwd-a-b-c.png');
    expect(exportFileName(['Küche', 'Entwurf 2', null, 'plan'])).toBe('küche-entwurf-2-plan.png');
    expect(exportFileName(['', null, '***'])).toBe('spacecraft.png');
    expect(exportFileName(['x'.repeat(50), 'y'.repeat(50)]).length).toBeLessThanOrEqual(84);
  });
});

describe('shouldCaptureThumbnail', () => {
  const t0 = 1_000_000;

  it('captures after the first save, then at most every 30 seconds', () => {
    expect(shouldCaptureThumbnail(null, null, t0)).toBe(false);
    expect(shouldCaptureThumbnail(t0, null, t0)).toBe(true);

    const last = { at: t0, savedAt: t0 };
    expect(shouldCaptureThumbnail(t0 + 5_000, last, t0 + 5_000)).toBe(false);
    expect(shouldCaptureThumbnail(t0 + 40_000, last, t0 + THUMBNAIL_INTERVAL_MS)).toBe(true);
  });

  it('captures on leaving when a save is not shown yet, and never twice for the same save', () => {
    const last = { at: t0, savedAt: t0 };
    expect(shouldCaptureThumbnail(t0 + 5_000, last, t0 + 6_000, true)).toBe(true);
    expect(shouldCaptureThumbnail(t0, last, t0 + 60_000, true)).toBe(false);
  });
});

describe('standaloneSvg', () => {
  it('copies the drawing styles as presentation attributes, drops classes and fixes the size', () => {
    const host = document.createElement('div');
    host.innerHTML =
      '<style>.wall { stroke: rgb(30, 30, 30); stroke-width: 120px; fill: none; }</style>' +
      '<svg viewBox="0 0 10 10"><path class="wall" d="M0 0L10 0"/><text>Sofa &amp; "chair"</text></svg>';
    document.body.appendChild(host);
    const svg = host.querySelector('svg') as SVGSVGElement;

    const text = standaloneSvg(svg, 640, 400);

    const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
    const root = doc.documentElement;
    expect(root.getAttribute('width')).toBe('640');
    expect(root.getAttribute('height')).toBe('400');
    expect(root.namespaceURI).toBe('http://www.w3.org/2000/svg');
    expect(doc.querySelector('parsererror')).toBeNull();
    const path = doc.querySelector('path');
    expect(path?.hasAttribute('class')).toBe(false);
    // Presentation attributes, not a style attribute: the CSP blocks inline styles (style-src-attr).
    expect(path?.hasAttribute('style')).toBe(false);
    expect(path?.getAttribute('stroke')).toBe('rgb(30, 30, 30)');
    expect(path?.getAttribute('stroke-width')).toBe('120px');
    expect(path?.getAttribute('fill')).toBe('none');
    expect(doc.querySelector('text')?.textContent).toBe('Sofa & "chair"');
    // The on-screen drawing is untouched.
    expect(svg.querySelector('path')?.getAttribute('class')).toBe('wall');
    host.remove();
  });
});
