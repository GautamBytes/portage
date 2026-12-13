# Open Agentic Web Challenge Submission Checklist

Deadline: **January 11, 2027 at 9:30 p.m. IST** (8:00 a.m. PT / 16:00 UTC).

## Mandatory Devpost deliverables

- [ ] **Public live URL** for Portage Workbench (`https://...`) conforming to WWAW Profile 0.2 (`/agent-manifest.json`, `/portage.network.json`, browser runtime, zero-key judge path).
- [ ] **Public open-source repository** (MIT licensed, zero secrets or tokens committed).
- [ ] **Original human-written English description** on Devpost (contest rules explicitly prohibit AI-generated submission copy; write features, architecture, and Profile 0.2 interoperability in your own words).
- [ ] **Under-2-minute public YouTube demo video** with Gautam narrating the live browser flow:
  1. 0:00 to 0:25: Screen 1 sanitized Trello board, user-declared rule + blocker toggle, schema-only payload preview.
  2. 0:25 to 0:55: Screen 2 FlatBoard Rejector blocking the rule, paste separately hosted YouTrack Peer URL, approve Cross-Origin Consent Dialog, view Preserved/Translated badges and compiled native rule.
  3. 0:55 to 1:15: Approve & Commit to isolated YouTrack project, click Verify 403 Write Rejection, open Screen 3 in new tab, close Portage tab.
  4. 1:15 to 2:00: In real JetBrains YouTrack (no login), prove subtasks-only stays In Review, blocker-only stays In Review, both complete moves natively to Ready under 1 second, and show independent read-only readback JSON.
- [ ] **Clear screenshots** of Screen 1, Screen 2 (side-by-side Rejector vs. connected Peer + Consent Dialog), and Screen 3 (real YouTrack project + readback).
- [ ] **Reusable community contribution callout**: Link `packages/contract/portage-contract.v1.json`, `starter-adapter/`, and `conformance/test-external-peer.mjs`.

## Human verification still pending

- [ ] **3 first-time testers** run the live URL unassisted (<90 seconds) and explain both the refusal and the native proof.
- [ ] **Outside contributor test**: one external developer builds and hosts a minimal peer strictly from `starter-adapter/README.md` and passes `node conformance/test-external-peer.mjs <URL>` with zero Portage changes (or report explicitly in submission if not yet completed).
