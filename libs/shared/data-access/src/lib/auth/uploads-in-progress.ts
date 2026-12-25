import { Injectable } from '@angular/core';

/**
 * Uploads being sent from this tab. The idle sign-out waits for them (ADR-160), so a slow upload isn't cut off. It knows
 * nothing about sessions, so the stores both apps share can use it without starting the web's idle watch.
 */
@Injectable({ providedIn: 'root' })
export class UploadsInProgress {
  private count = 0;

  running(): boolean {
    return this.count > 0;
  }

  /** Notes that an upload started; call the result once when it ends. Calling it again does nothing. */
  begin(): () => void {
    this.count++;
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      this.count--;
    };
  }
}
