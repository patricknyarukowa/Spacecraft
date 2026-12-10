# projects-reconstruction

Rooms from photos (docs/PLAN.md section 15), shared by the web and Android apps:

- `ReconstructionApi`: typed client for `/rooms/{id}/reconstructions` and `/reconstructions/*`.
- `ReconstructionStore`: one photo job, polled while it runs, plus the review choices.
- Tutorial steps (`TUTORIAL_STEPS`) and their line drawings (`<sc-tutorial-art>`), drawn for Spacecraft (ADR-115).
- Plain-language texts for the photo check's advice codes and the review model (what is kept, swapped or removed).

Each app shows these in its own shell: a dialog and page on the web, Ionic modals and pages on Android.
