# planner-three

Three.js rendering for the planner (`@spacecraft/planner/three`): `buildRoom` turns RoomGeometry v1 into a 3D shell
(walls with opening holes, interior faces for paint and photo textures, floor and ceiling) and `SceneHost` owns one
WebGL canvas with orbit controls, rendering on demand and disposing every GPU resource.

It is a separate library from `planner-engine` so it can be imported **dynamically only** (`await import(...)`):
Three.js must stay out of the landing, auth and dashboard bundles (CLAUDE.md section 5). No Angular here.

```powershell
npx nx run-many -t lint,test -p planner-three
```
