# projects-state

Headless state shared by the web and Android apps (Phase 4): the typed client for projects, rooms and photos,
`@ngrx/signals` SignalStores for the dashboard, a project's rooms and a room's photos, and the photo upload queue
(client-side pre-checks, progress, at most three uploads at a time).

The server enforces ownership, consent, quotas and the image pipeline; the client checks only save a round trip.

Run the tests with `npx nx test projects-state`.
