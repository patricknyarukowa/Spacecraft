import { NavigationCancel, NavigationEnd, NavigationError, type Router } from '@angular/router';
import { filter, take } from 'rxjs';

/**
 * Reads `key=value` pairs from the URL fragment of an email link, then removes the fragment from the address bar
 * and history. Tokens travel in the fragment because browsers never send it to servers, proxies or analytics, and
 * never include it in the Referer header (ADR-049).
 *
 * The router writes the navigated URL (fragment included) to history only after the routed component has been
 * created, so while a navigation is in flight the fragment is removed once it settles; otherwise immediately.
 */
export function takeLinkFragment(router: Router): Map<string, string> {
  const params = new Map<string, string>();
  const hash = window.location.hash;
  const fragment = hash.startsWith('#') ? hash.slice(1) : hash;
  for (const pair of fragment.split('&')) {
    const eq = pair.indexOf('=');
    if (eq > 0) {
      try {
        params.set(pair.slice(0, eq), decodeURIComponent(pair.slice(eq + 1)));
      } catch {
        // Malformed escape sequence: ignore the pair; the page reports the link as invalid.
      }
    }
  }

  if (fragment) {
    const strip = () => history.replaceState(history.state, '', location.pathname + location.search);
    if (router.currentNavigation()) {
      router.events
        .pipe(
          filter(
            (e) =>
              e instanceof NavigationEnd || e instanceof NavigationCancel || e instanceof NavigationError,
          ),
          take(1),
        )
        .subscribe(strip);
    } else {
      strip();
    }
  }
  return params;
}
