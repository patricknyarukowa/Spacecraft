/**
 * Reads `key=value` pairs from the URL fragment of an email link, then removes the fragment from the address bar
 * and history. Tokens travel in the fragment because browsers never send it to servers, proxies or analytics, and
 * never include it in the Referer header (ADR-049).
 */
export function takeLinkFragment(
  location: Location = window.location,
  history: History = window.history,
): Map<string, string> {
  const params = new Map<string, string>();
  const fragment = location.hash.startsWith('#') ? location.hash.slice(1) : location.hash;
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
    history.replaceState(history.state, '', location.pathname + location.search);
  }
  return params;
}
