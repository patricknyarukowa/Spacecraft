import type { EnvironmentProviders, Provider } from '@angular/core';
import { provideLucideConfig } from '@lucide/angular';

/**
 * Icon defaults (1.5 px stroke, 20 px). Provided on each lazy route tree, never in `app.config.ts`: `@lucide/angular`
 * is a single module, and importing it from eager code puts every icon used anywhere into the initial bundle (ADR-085).
 */
export function provideIcons(): Provider | EnvironmentProviders {
  return provideLucideConfig({ strokeWidth: 1.5, size: 20 });
}
