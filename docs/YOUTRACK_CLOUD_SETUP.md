# YouTrack Cloud + Render Least-Privileged Setup Runbook

Use this least-privileged flow on `https://gautambytes-portage.youtrack.cloud`. Do **not** unban `guest` or assign any global guest role, never grant `System Admin` to the adapter, and never put owner/admin tokens into Render.

## Step 1 — Dedicated `portage-adapter` service account (YouTrack Cloud)

1. `portage-adapter` holds **solely `Project Creator`** globally (YouTrack automatically grants `Project Admin` only on disposable `PG*` projects created by `portage-adapter`).
2. Mint a permanent token on `portage-adapter`'s **Account Security -> Tokens -> New token** scoped strictly to **YouTrack** only (no `Hub` scope).
3. Leave `guest` **disabled/banned** globally. Portage uses a high-entropy 192-bit bounded proof route (`/proof/<token>`) on `portage-youtrack-peer` that strictly allowlists only the 2 review subtasks and 1 linked blocker of that committed disposable project, blocks direct release-card edits (`HTTP 403`), blocks arbitrary issue IDs (`HTTP 403`), and reads back real native state from YouTrack after Portage closes.

## Step 2 — Deploy the Render Free service (`portage-youtrack-peer`)

In Render **New Web Service** (`portage-youtrack-peer`, Free `$0` plan, Public Git Repository `https://github.com/GautamBytes/portage`, branch `main`):

- Build Command: `npm install @jetbrains/youtrack-apps-tools --no-save --no-audit --no-fund`
- Start Command: `node peers/youtrack-peer/server.mjs`
- Health Check Path: `/health`
- Environment Variables:
  - `YOUTRACK_URL` = `https://gautambytes-portage.youtrack.cloud`
  - `YOUTRACK_TOKEN` = `<scoped YouTrack-only token for portage-adapter>`
- Click **Deploy Web Service**.

## Step 3 — Run read-only preflight, then full public E2E verification

1. Read-only preflight (zero writes, confirms CORS, Profile 0.2, `YOUTRACK_LIVE`, `youtrack-app` binary, and anonymous admin block):
   ```bash
   PEER_URL=https://portage-youtrack-peer.onrender.com node scripts/verify-public-e2e.mjs --preflight
   ```
2. Full public E2E proof (3 isolated Cloud projects, HTTP 403 session freeze, HTTP 403 release-card mutation block, HTTP 403 arbitrary ID block, both incomplete controls staying `In Review`, and native YouTrack Cloud transition to `Ready` under 10 seconds):
   ```bash
   PEER_URL=https://portage-youtrack-peer.onrender.com npm run verify:public:e2e
   ```
3. Clean-browser proof: open `https://gautambytes.github.io/portage/` in an incognito browser, paste `https://portage-youtrack-peer.onrender.com/agent-manifest.json` on Screen 2, approve Cross-Origin Consent, commit one isolated project, click **Verify 403 Write Rejection**, open **Screen 3 in New Tab** (`/proof/<token>`), close the Portage tab, verify **Verify Release-Card Mutation Blocked (403)**, and flip subtasks and blocker through real `https://gautambytes-portage.youtrack.cloud`.
