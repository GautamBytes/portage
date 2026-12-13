# Portage

Portage moves a project board and a user-declared workflow rule across independently hosted Open Agentic Web (WWAW Profile 0.2) peers.

## Architecture

- `packages/contract/` holds the domain model, Trello boundary parser, schema-only privacy filter, `ImportSession` read-only freeze state machine, Profile 0.2 validators, and `portage-contract.v1.json`.
- `fixtures/trello-release-board.json` is a sanitized Trello export with a release card, two review checklist items, and a linked blocker card.
- `apps/workbench/` serves Portage Screens 1 and 2, `/agent-manifest.json`, `/portage.network.json`, the browser-executed Profile 0.2 runtime, and the rate-limited no-key default router.
- `peers/flatboard-rejector/` is a separately hosted Profile 0.2 peer that preserves cards and blocks the user-declared release rule.
- `peers/youtrack-peer/` is a separately hosted Profile 0.2 peer connected at runtime by URL. It compiles a `@jetbrains/youtrack-scripting-api` `Issue.onChange` rule and installs it onto isolated JetBrains YouTrack projects via `@jetbrains/youtrack-apps-tools` (`youtrack-app app validate`, `upload`, `attach`, `enable`).
- `apps/reference-destination/` is a visibly labelled `LOCAL_SANDBOX_FIXTURE` destination fallback used only when `YOUTRACK_URL` and `YOUTRACK_TOKEN` are unset.
- `drivers/youtrack-live.mjs`, `scripts/setup-local-youtrack.mjs`, `scripts/spike-youtrack.mjs`, `scripts/verify-live-youtrack-e2e.mjs`, and `scripts/cleanup-youtrack-sandboxes.mjs` manage and verify the live JetBrains YouTrack 2026.2 backend.
- `starter-adapter/` and `conformance/` package the public adapter contract, starter peer, and runnable conformance checks.
- `deploy/` holds multi-origin deployment manifests and `docs/SUBMISSION_CHECKLIST.md` tracks final Devpost submission steps.

## Run locally

1. Start all 4 local origins in fallback fixture mode (`LOCAL_SANDBOX_FIXTURE`):
   ```bash
   npm run dev
   ```
2. Or run against a live JetBrains YouTrack 2026.2 instance (`YOUTRACK_LIVE`):
   ```bash
   YOUTRACK_URL=http://127.0.0.1:8088 YOUTRACK_TOKEN=<scoped-token> npm run dev
   ```
3. Open `http://127.0.0.1:4100`. On Screen 2, paste `http://127.0.0.1:4102/agent-manifest.json` to connect the separately hosted peer at runtime after cross-origin consent.

## Verify

```bash
npm test
npm run conformance
node conformance/test-external-peer.mjs http://127.0.0.1:4102
YOUTRACK_URL=http://127.0.0.1:8088 YOUTRACK_TOKEN=<scoped-token> npm run spike:youtrack
YOUTRACK_URL=http://127.0.0.1:8088 YOUTRACK_TOKEN=<scoped-token> npm run verify:youtrack:e2e
```

## Remaining external items

- Independent outside-contributor verification of `starter-adapter/` has not run yet.
- Three first-time human testers have not yet timed the public URL unassisted.
- Public HTTPS deployment, public repository push, and the under-2-minute YouTube demo video remain pending explicit approval.
