# Public multi-origin deployment guide

Portage requires separate public HTTPS origins so judges can test real cross-origin Profile 0.2 discovery, CORS consent, and runtime URL connection without hardcoded destinations.

## Required origins

1. **Portage Workbench (`apps/workbench/server.mjs`)** on `https://portage.<domain>` (Screens 1 and 2, `/agent-manifest.json`, `/portage.network.json`, `/api/router/propose`).
2. **FlatBoard Rejector (`peers/flatboard-rejector/server.mjs`)** on `https://flatboard.<domain>` (known rejector peer with CORS `*`). Set `FLATBOARD_ORIGIN=https://flatboard.<domain>` on Workbench.
3. **YouTrack Native Peer (`peers/youtrack-peer/server.mjs`)** on `https://yt-peer.<domain>` (not hardcoded in Workbench; judge pastes `https://yt-peer.<domain>/agent-manifest.json` at runtime). Install `@jetbrains/youtrack-apps-tools` in the peer container and supply server-only `YOUTRACK_URL` and `YOUTRACK_TOKEN`.
4. **Disposable JetBrains YouTrack 2026.2** on `https://youtrack.<domain>` configured with `configure --base-url=https://youtrack.<domain> -J-Ddisable.configuration.wizard.on.clean.install=true`, then run `node scripts/setup-local-youtrack.mjs` once to create the non-admin `portage-adapter` account (`project-creator` + `project-admin`) and enable `guest` Contributor access.

## Operational hygiene

- Never place `YOUTRACK_TOKEN` or `PORTAGE_LLM_API_KEY` inside client assets or public manifests.
- Schedule `node scripts/cleanup-youtrack-sandboxes.mjs` (e.g. hourly cron) to purge old `PG*` disposable projects.
- Built-in rate limiting enforces 60 req/min on `/api/router/propose` and 20 commits/min on `/api/adapter/commit`.
