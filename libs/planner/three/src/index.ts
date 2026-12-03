// Three.js rendering for the planner. Import this entry point dynamically (`await import(...)`) so Three.js stays
// out of the landing, auth and dashboard bundles (CLAUDE.md section 5, performance).
export * from './lib/room-builder';
export * from './lib/scene-host';
