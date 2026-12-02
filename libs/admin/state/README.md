# admin-state

Headless state for the admin console (web only, ADR-024): the typed admin API client and `@ngrx/signals`
SignalStores for users, the audit log, catalogue items and room templates.

The server enforces the Admin policy on every endpoint; nothing here is a security boundary.

Run the tests with `npx nx test admin-state`.
