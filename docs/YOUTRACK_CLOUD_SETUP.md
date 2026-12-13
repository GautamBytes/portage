# YouTrack Cloud + Render Least-Privileged Setup Runbook

Use this zero-admin-token flow on `https://gautambytes-portage.youtrack.cloud`. Never create an admin token for Render, never paste personal owner tokens into environment variables, and never grant `System Admin` to the adapter account.

## Step 1 — Create least-privileged `portage-adapter` service account and token (YouTrack UI)

1. Open **Administration -> Access Management -> Users -> New user** and create `portage-adapter` (name: `Portage Scoped Adapter`).
2. Under **Roles**, grant **Project Creator** and **Project Admin** only. Do **not** grant `System Admin`, `User Creator`, or `Low-level Admin Write`.
3. Still on `portage-adapter`'s user page, open **Account Security -> Tokens -> New token**.
   - Name: `portage-render-peer`
   - Scope: **YouTrack** only (do **not** select `Hub`).
   - Click **Create token** and copy the token directly into Render (Step 3). Never commit it or save it in the repo.
4. Open **Administration -> Access Management -> Users -> guest**:
   - Ensure `guest` is **not banned** (enabled).
   - Assign the **Contributor** role so anonymous judges can view imported issues, flip subtask and blocker `State`, and open read-only readback JSON without logging in, while admin project creation stays blocked (`HTTP 401/403`).

## Step 2 — Deploy the Render Free draft service (`portage-youtrack-peer`)

In Render **New Web Service** (`portage-youtrack-peer`, Free `$0` plan, Public Git Repository `https://github.com/GautamBytes/portage`, branch `main`):

- Build Command: `npm install @jetbrains/youtrack-apps-tools --no-save --no-audit --no-fund`
- Start Command: `node peers/youtrack-peer/server.mjs`
- Health Check Path: `/health`
- Environment Variables:
  - `YOUTRACK_URL` = `https://gautambytes-portage.youtrack.cloud`
  - `YOUTRACK_TOKEN` = `<scoped portage-adapter token from Step 1>` (secret, server-only)
- Click **Deploy Web Service**.

## Step 3 — Run read-only preflight, then full public E2E verification

1. Read-only preflight (zero writes, confirms CORS, Profile 0.2, `YOUTRACK_LIVE`, `youtrack-app` binary, and guest admin block):
   ```bash
   PEER_URL=https://portage-youtrack-peer.onrender.com node scripts/verify-public-e2e.mjs --preflight
   ```
2. Full public E2E proof (3 isolated Cloud projects, HTTP 403 session freeze, both incomplete negative controls staying `In Review`, and native transition to `Ready` under 10 seconds via anonymous judge requests):
   ```bash
   PEER_URL=https://portage-youtrack-peer.onrender.com npm run verify:public:e2e
   ```
3. Clean-browser proof: open `https://gautambytes.github.io/portage/` in an incognito browser, paste `https://portage-youtrack-peer.onrender.com/agent-manifest.json` on Screen 2, approve Cross-Origin Consent, commit one isolated project, click **Verify 403 Write Rejection**, open Screen 3 in a new tab, close the Portage tab, and flip subtasks and blocker directly inside `https://gautambytes-portage.youtrack.cloud`.
