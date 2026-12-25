import { inject } from '@angular/core';
import { Router, type CanDeactivateFn } from '@angular/router';

/** Set as the navigation's `info` when the session has ended and the page must go, whatever it still holds. */
export const SIGNED_OUT = 'signed-out';

/**
 * Wraps a leave guard so it can't hold up a sign-out: by then the page has had its chance to save, and a "Leave without
 * saving?" question would keep the work on screen of a computer nobody is sitting at.
 */
export function unlessSignedOut<T>(guard: CanDeactivateFn<T>): CanDeactivateFn<T> {
  return (...args) => inject(Router).currentNavigation()?.extras.info === SIGNED_OUT || guard(...args);
}

/** What the routed pages offer for saving; typed here because the planner libraries must stay out of this bundle. */
interface SaveablePage {
  flush?(): Promise<boolean>;
  canLeave?(): Promise<boolean>;
  hasUnsavedChanges?(): boolean;
}

/**
 * Saves the open page's work if it can. False when something stays unsaved: the manually saved floor plan, a save that
 * failed, or photos still uploading.
 */
export async function savePage(page: object | null): Promise<boolean> {
  const saveable: SaveablePage = page ?? {};
  const saved = await (saveable.flush?.() ?? saveable.canLeave?.() ?? true);
  return saved && !saveable.hasUnsavedChanges?.();
}
