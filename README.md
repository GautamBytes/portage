# Portage

Portage moves a project board and a user-declared workflow rule across independently hosted Open Agentic Web (WWAW Profile 0.2) peers.

## Live public HTTPS links

- **Portage Workbench (Origin 1, GitHub Pages):** https://gautambytes.github.io/portage/
- **Portage Profile 0.2 Manifest:** https://gautambytes.github.io/portage/agent-manifest.json
- **Pre-loaded Rejector Peer (Origin 2, CORS `*`):** https://raw.githubusercontent.com/GautamBytes/portage/main/peers/flatboard-rejector/public/agent-manifest.json
- **Live YouTrack Cloud Peer (Origin 3, paste on Screen 2):** https://portage-youtrack-peer.onrender.com/agent-manifest.json
- **Static Profile 0.2 Preview Peer (optional Gist origin):** https://gist.githubusercontent.com/GautamBytes/0c67cd23697e36bf677cf16e825f9f48/raw/agent-manifest.json
- **Public Adapter Contract:** https://gautambytes.github.io/portage/contracts/portage-contract.v1.json

> **Verified live Cloud proof:** Connecting `https://portage-youtrack-peer.onrender.com/agent-manifest.json` on Screen 2 provisions an isolated project on real hosted JetBrains YouTrack Cloud (`https://gautambytes-portage.youtrack.cloud`) using a least-privileged `Project Creator`-only token (global guest remains disabled), freezes Portage's import session to read-only (HTTP 403), and opens a signed-out bounded Screen 3 proof view where only YouTrack's native `Issue.onChange` workflow can move `Ship Checkout v2.4` to `Ready`.

## Architecture

- `packages/contract/` holds the domain model, Trello boundary parser, schema-only privacy filter, `ImportSession` read-only freeze state machine, Profile 0.2 validators, and `portage-contract.v1.json`.
- `fixtures/trello-release-board.json` is a sanitized Trello export with a release card, two review checklist items, and a linked blocker card.
- `apps/workbench/` serves Portage Screens 1 and 2, `/agent-manifest.json`, `/portage.network.json`, the browser-executed Profile 0.2 runtime, and the rate-limited no-key default router.
- `peers/flatboard-rejector/` is a separately hosted Profile 0.2 peer that preserves cards and blocks the user-declared release rule.
- `peers/youtrack-peer/` is a separately hosted Profile 0.2 peer connected at runtime by URL. It compiles a `@jetbrains/youtrack-scripting-api` `Issue.onChange` rule and installs it onto isolated JetBrains YouTrack projects via `@jetbrains/youtrack-apps-tools` (`youtrack-app app validate`, `upload`, `attach`, `enable`).
- `apps/reference-destination/` is a visibly labelled `LOCAL_SANDBOX_FIXTURE` destination fallback used only when `YOUTRACK_URL` and `YOUTRACK_TOKEN` are unset.
- `drivers/youtrack-live.mjs`, `scripts/setup-local-youtrack.mjs`, `scripts/spike-youtrack.mjs`, `scripts/verify-live-youtrack-e2e.mjs`, and `scripts/cleanup-youtrack-sandboxes.mjs` manage and verify the live JetBrains YouTrack 2026.2 backend.
- `starter-adapter/` and `conformance/` package the public adapter contract, starter peer, and runnable conformance checks.
- `render.yaml`, `deploy/`, `docs/DEMO_SCRIPT.md`, and `docs/SUBMISSION_CHECKLIST.md` provide one-click public hosting and demo assets.

## Run locally with real JetBrains YouTrack 2026.2

```bash
# 1. Start an isolated local YouTrack 2026.2 instance (headless, no wizard)
docker run --rm -v /tmp/portage-yt/data:/opt/youtrack/data -v /tmp/portage-yt/conf:/opt/youtrack/conf -v /tmp/portage-yt/logs:/opt/youtrack/logs -v /tmp/portage-yt/backups:/opt/youtrack/backups jetbrains/youtrack:2026.2.19912 configure --base-url=http://127.0.0.1:8088 -J-Ddisable.configuration.wizard.on.clean.install=true
docker run -d --name portage-youtrack -p 127.0.0.1:8088:8080 -v /tmp/portage-yt/data:/opt/youtrack/data -v /tmp/portage-yt/conf:/opt/youtrack/conf -v /tmp/portage-yt/logs:/opt/youtrack/logs -v /tmp/portage-yt/backups:/opt/youtrack/backups jetbrains/youtrack:2026.2.19912 run

# 2. Provision non-admin scoped portage-adapter service account + guest read/update role
npm run setup:youtrack

# 3. Start Portage multi-origin stack in YOUTRACK_LIVE mode
YOUTRACK_URL=http://127.0.0.1:8088 YOUTRACK_TOKEN=$(cat /tmp/portage-service-token.txt) npm run dev
```

Open `http://127.0.0.1:4100`. On Screen 2, paste `http://127.0.0.1:4102/agent-manifest.json`.

## Verify

```bash
npm test
npm run conformance
node conformance/test-external-peer.mjs http://127.0.0.1:4102
YOUTRACK_URL=http://127.0.0.1:8088 YOUTRACK_TOKEN=$(cat /tmp/portage-service-token.txt) npm run spike:youtrack
YOUTRACK_URL=http://127.0.0.1:8088 YOUTRACK_TOKEN=$(cat /tmp/portage-service-token.txt) npm run verify:youtrack:e2e
```

## Public live YouTrack deployment (2 manual steps requiring owner sign-in)

1. Create a free JetBrains YouTrack Cloud instance (Free Forever, up to 10 users, full custom workflows and apps) and run `node scripts/setup-local-youtrack.mjs` against it to create the scoped non-admin `portage-adapter` token.
2. Deploy `render.yaml` on Render (free tier web services) with server-only `YOUTRACK_URL` and `YOUTRACK_TOKEN` on `portage-youtrack-peer`. Paste `https://portage-youtrack-peer.onrender.com/agent-manifest.json` into Portage Screen 2.
