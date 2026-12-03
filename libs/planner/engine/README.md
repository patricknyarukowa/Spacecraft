# planner-engine

Framework-agnostic planner logic (PLAN section 7.5). No Angular: everything here runs in Node under Vitest.

`@spacecraft/planner/engine`: RoomGeometry v1 rules (validation and normalisation, mirroring the server), editing
operations, snapping, parametric room shapes and an undo/redo history.

Three.js rendering lives in the separate `planner-three` library (`@spacecraft/planner/three`), imported dynamically
only. Keeping it a separate Nx project lets everything else import the engine statically (Nx forbids static imports
of a project that is also lazy-loaded).

The validator is tested against the shared cases in `fixtures/room-geometry/cases.json`, which the C# validator
tests use too (ADR-018).
