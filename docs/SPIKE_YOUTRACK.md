# YouTrack destination spike findings

## Scope

Verify an isolated official JetBrains YouTrack 2026.2 container (`jetbrains/youtrack:2026.2.19912`) running on authorized host Docker (`http://127.0.0.1:8088`). Prove programmatic project provisioning, documented workflow upload and attachment without per-judge admin clicks or a judge key, isolated per-judge state, both incomplete negative controls staying in `In Review`, and native transitions to `Ready` within 10 seconds across 3 repeated runs after Portage closes.

## Pass and fail summary

| Gate check | Status | Measured evidence |
| :--- | :--- | :--- |
| Headless official Docker boot (`jetbrains/youtrack:2026.2.19912`) | PASS | Configured with `configure --base-url=http://127.0.0.1:8088 -J-Ddisable.configuration.wizard.on.clean.install=true` and started with `run`. `/api/config` reported YouTrack `2026.2` build `19912`. |
| Documented programmatic upload and project attachment | PASS | Executed official JetBrains `@jetbrains/youtrack-apps-tools` CLI (`youtrack-app app validate`, `app upload`, `app attach --project <KEY>`, `app enable --project <KEY>`). Zero manual admin clicks and `requirementErrors: []` across all 3 runs. |
| 3 repeated isolated projects, both incomplete cases stay put, full rule moves to `Ready` under 10s | PASS | `npm run spike:youtrack` ran against live `http://127.0.0.1:8088`: Run 1 (`PG5275-1`, 53.2 ms), Run 2 (`PG856E-1`, 30.08 ms), Run 3 (`PG0F29-1`, 26.54 ms). Subtasks-only, blocker-only, and partial states stayed in `In Review`; completing both moved natively to `Ready`. |
| No judge account or key required for verification | PASS | Enabled built-in YouTrack `guest` user with `Contributor` role in the disposable sandbox instance. Anonymous `GET /api/issues/PG5275-1` returned HTTP 200, anonymous `POST /api/issues/PG5275-2` State flip returned HTTP 200, and anonymous `POST /api/admin/projects` returned HTTP 403. |
| Portage caller closed and old import session frozen | PASS | Verified end-to-end in `conformance/run-conformance.mjs` against both `LOCAL_SANDBOX_FIXTURE` and live YouTrack mode (post-commit writes return HTTP 403; Portage Workbench and peers shut down before destination flips). |

## Remaining operational note for public deployment

YouTrack's `youtrack-app` upload and attach flow runs server-side inside `peers/youtrack-peer/` using a server-held `YOUTRACK_TOKEN` (never exposed in client assets or public manifests). Before public deployment, scope the server token to a dedicated service account with `Create Project`, `Update Project`, `Update App Content`, and issue creation permissions rather than global `admin`, and confirm guest role scoping matches the public disposable YouTrack host.

## Fallback fixture labeling

When `YOUTRACK_URL` and `YOUTRACK_TOKEN` are omitted, `peers/youtrack-peer/` visibly labels `backendMode: "LOCAL_SANDBOX_FIXTURE"` in manifests, UI banners, and readback responses and targets `apps/reference-destination/`.
