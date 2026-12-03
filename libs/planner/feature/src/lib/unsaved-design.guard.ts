import type { CanDeactivateFn } from '@angular/router';

/** A routed page whose edits are saved automatically, but may still be in flight or unsaveable. */
export interface FlushesChanges {
  /** Saves pending edits; false when they could not be saved. */
  flush(): Promise<boolean>;
}

/**
 * Leaving the planner first saves any pending edits. Only when that fails (a conflict, a problem to fix, or no
 * connection) does it ask, with the browser's own confirm as on the floor-plan page.
 */
export const unsavedDesignGuard: CanDeactivateFn<FlushesChanges> = async (page) =>
  (await page.flush()) ||
  globalThis.confirm('Leave without saving? Your latest changes to the design will be lost.');
