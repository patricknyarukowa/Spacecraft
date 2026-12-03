import type { CanDeactivateFn } from '@angular/router';

/** A routed page that may hold unsaved plan edits. */
export interface HasUnsavedChanges {
  hasUnsavedChanges(): boolean;
}

/**
 * Asks before leaving a page with unsaved plan edits. The browser's own confirm is used deliberately: it is modal,
 * accessible and works the same on web and in the Android WebView. Closing the tab is covered by `beforeunload`.
 */
export const unsavedPlanGuard: CanDeactivateFn<HasUnsavedChanges> = (page) =>
  !page.hasUnsavedChanges() ||
  globalThis.confirm('Leave without saving? Your changes to the plan will be lost.');
