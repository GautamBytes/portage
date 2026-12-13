# Open Agentic Web Challenge Submission Checklist

Deadline: **January 11, 2027 at 9:30 p.m. IST** (8:00 a.m. PT / 16:00 UTC).

## Verified live public links (`2015db6`)

- **Portage Workbench (Origin 1, GitHub Pages):** https://gautambytes.github.io/portage/
- **Workbench Profile 0.2 Manifest:** https://gautambytes.github.io/portage/agent-manifest.json
- **Pre-loaded Rejector Peer (Origin 2, CORS `*`):** https://raw.githubusercontent.com/GautamBytes/portage/main/peers/flatboard-rejector/public/agent-manifest.json
- **Live YouTrack Cloud Peer (Origin 3, paste on Screen 2):** https://portage-youtrack-peer.onrender.com/agent-manifest.json
- **Hosted Destination (YouTrack Cloud 2026.3):** https://gautambytes-portage.youtrack.cloud (global guest disabled; `portage-adapter` with `Project Creator` only)
- **Public Open-Source Repository (MIT):** https://github.com/GautamBytes/portage
- **Optional Adapter Contract Schema:** https://gautambytes.github.io/portage/contracts/portage-contract.v1.json

## Official Devpost Rules Section 4 submission items

- [ ] **Website URL:** `https://gautambytes.github.io/portage/`
- [ ] **Text description:** Explain Portage's features, architecture, Profile 0.2 cross-origin discovery, and judge reproduction steps clearly in English.
- [ ] **Browser demo video with entrant explaining (Public YouTube link, less than two minutes):** Use the silent `2015db6` production cut (`docs/media/portage-silent-demo-cut.mp4`, 1m 48s) or a fresh screen recording guided by `docs/DEMO_SCRIPT.md`.
- [ ] **Screenshot(s):** Attach selected masked production screenshots from `docs/screenshots/public-cloud/01-screen1-board-and-rule.png` through `08-screen3-native-ready-readback.png`.

## Devpost description draft

Teams can migrate every Trello card and still lose the rules that keep a release moving. Portage checks what a destination can preserve before you approve the import. In the demo, a release can move to Ready only when both review tasks are done and its linked blocker is closed.

Portage runs in the browser on Open Agentic Web Profile 0.2. It discovers a destination from its published manifest and negotiates using schema metadata. FlatBoard can copy the cards but cannot enforce the release rule, so Portage blocks approval. A separately hosted YouTrack peer maps the checklist to native subtasks and the blocker to a dependency. After you approve, it imports the board into an isolated YouTrack Cloud project and installs the release rule there.

Close Portage and finish the remaining tasks in the hosted proof view. Completing just the checklist or just the blocker leaves the release In Review. Completing both moves it to Ready in native YouTrack. The proof view displays the live readback, and the original import session rejects further writes.

## Optional items (not mandatory under Rules Section 4)

- [ ] **Reusable community contribution:** Reference `packages/contract/portage-contract.v1.json`, `starter-adapter/`, and `conformance/test-external-peer.mjs` (and state honestly if an outside contributor test has not been run yet).
- [ ] **Unassisted usability check:** Have 3 first-time users run the public URL unaided (<90 seconds) and explain both the FlatBoard refusal and the YouTrack native proof.

## Exact judge reproduction steps (normal UI controls, zero login, zero API key)

1. Open https://gautambytes.github.io/portage/. Review the sanitized Trello release board (`Ship Checkout v2.4`, 2 review items, linked EUR tax blocker) with **"Also require the linked blocker to close"** checked and inspect the schema-only payload preview.
2. Click **Compare destinations**. Confirm **FlatBoard Lite** (loaded cross-origin from `raw.githubusercontent.com`) blocks the release rule with approval disabled.
3. Paste `https://portage-youtrack-peer.onrender.com/agent-manifest.json` into **"Add separately hosted destination"** and click **Connect URL**. Approve the **Cross-Origin Consent Dialog**.
4. Inspect **YouTrack Native Workflow Peer** (`Backend mode: YOUTRACK_LIVE`), `Preserved`/`Translated` badges, and the expanded `@jetbrains/youtrack-scripting-api` `Issue.onChange` code.
5. Click **Approve & Commit to Isolated Workspace**, confirm the `READ-ONLY` badge and isolated project key (`PGxxxx`), and click **Verify 403 Write Rejection**.
6. Click **Open Screen 3 in New Tab**, then **close the Portage Workbench tab**.
7. On Screen 3 (Bounded Native Proof View backed by real hosted YouTrack Cloud), click **Verify Release-Card Mutation Blocked (403)**.
8. Mark both review subtasks `Done` while keeping the blocker `In Progress` -> YouTrack readback stays `In Review`.
9. Reopen one subtask to `In Progress` and mark the blocker `Done` -> YouTrack readback stays `In Review`.
10. Mark the remaining subtask `Done` -> YouTrack's native workflow transitions `Ship Checkout v2.4` to **`Ready`**, shown in the live transition log and read-only readback JSON.

## Packaged local `2015db6` production media (not uploaded)

- **Silent 1280x720 demo cut (1m 48s):** `docs/media/portage-silent-demo-cut.mp4`
- **Rehearsal outline:** `docs/DEMO_SCRIPT.md`
- **8 masked production screenshots (`PGF0B1`):** `docs/screenshots/public-cloud/01-screen1-board-and-rule.png` through `08-screen3-native-ready-readback.png` (zero proof tokens, session IDs masked, zero editor identifiers)
