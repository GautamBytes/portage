# YouTrack Cloud + Render Public Live Wiring Runbook

Follow these exact steps right after setting the initial owner password on `https://gautambytes-portage.youtrack.cloud`.

## Step 1 — Create least-privileged `portage-adapter` token and enable guest verification

Choose either Option A (1-command script) or Option B (YouTrack Cloud UI):

### Option A (1-command script using a temporary setup token)

1. In `https://gautambytes-portage.youtrack.cloud`, open **Avatar -> Profile -> Account Security -> Tokens -> New token**.
2. Create a temporary setup token with **YouTrack** and **Hub** scopes.
3. Run locally:
   ```bash
   YOUTRACK_URL=https://gautambytes-portage.youtrack.cloud \
   YOUTRACK_ADMIN_TOKEN='<temporary-setup-token>' \
   node scripts/setup-youtrack-cloud.mjs
   ```
4. Immediately **delete/revoke** the temporary setup token in your Profile. The script writes the least-privileged `portage-adapter` token (`Project Creator` + `Project Admin` only, no `System Admin`) to `/tmp/portage-cloud-service-token.txt` and enables `guest` (`Contributor`) for zero-login judge verification.

### Option B (YouTrack Cloud UI only, zero temporary admin tokens)

1. Go to **Administration -> Access Management -> Users -> New user**, create `portage-adapter`, assign **Project Creator** and **Project Admin** roles only (never `System Admin`).
2. Open `portage-adapter`'s profile (**Account Security -> Tokens -> New token**), scope strictly to **YouTrack**, and copy the token.
3. Open **Administration -> Access Management -> Users -> guest**, click **Unban** (or enable guest access), and assign the **Contributor** role so anonymous judges can view issues and flip `State` without logging in while admin routes stay `403`.

## Step 2 — Deploy the Render draft service (`portage-youtrack-peer`)

1. In your open Render **New Web Service** draft (`portage-youtrack-peer`, Free \$0 plan, repo `https://github.com/GautamBytes/portage`, branch `main`):
   - Confirm Build Command: `npm install @jetbrains/youtrack-apps-tools --no-save --no-audit --no-fund`
   - Confirm Start Command: `node peers/youtrack-peer/server.mjs`
   - Confirm Health Check Path: `/health`
   - Confirm env var `YOUTRACK_URL=https://gautambytes-portage.youtrack.cloud`
   - Add secret env var `YOUTRACK_TOKEN=<scoped portage-adapter token>`
2. Click **Deploy Web Service** and wait for `GET https://portage-youtrack-peer.onrender.com/health` to return `"backendMode": "YOUTRACK_LIVE"` and `"youtrackAppBinAvailable": true`.

## Step 3 — Run the real public E2E proof (3 isolated Cloud projects)

```bash
PEER_URL=https://portage-youtrack-peer.onrender.com npm run verify:public:e2e
```

Then run one clean-browser pass at `https://gautambytes.github.io/portage/` pasting `https://portage-youtrack-peer.onrender.com/agent-manifest.json` on Screen 2, approving one commit, verifying HTTP 403 freeze, closing the Portage tab, and flipping subtasks + blocker in real `https://gautambytes-portage.youtrack.cloud`.
