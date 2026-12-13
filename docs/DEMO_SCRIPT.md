# Portage Recording Aid (1m 48s Silent Cut, 242 Spoken Words)

Adapt these cues in your own words over `docs/media/portage-silent-demo-cut.mp4` (1280x720, 30 fps H.264, 108 s, silent, no music). Pace is 134 WPM across 8 beats matching `docs/screenshots/public-cloud/`.

### 0:00 to 0:22 — `01-screen1-board-and-rule.png` (22s)
> Most migration tools copy cards and drop team rules. Portage runs in the browser on Open Agentic Web Profile 0.2. This Trello release should move to Ready only when both review items and the blocker close. Portage shares only schema details during negotiation.

### 0:22 to 0:34 — `02-screen2-consent-dialog.png` (12s)
> On Screen 2, FlatBoard Lite loads cross-origin and blocks the rule. Now I paste a separately hosted peer URL at runtime, and Portage asks consent first.

### 0:34 to 0:48 — `03-screen2-compare-live-peer.png` (14s)
> YouTrack Native Workflow Peer responds in YOUTRACK_LIVE mode. FlatBoard blocks the rule, while this peer translates checklists to subtasks, preserves the blocker link, and compiles a native YouTrack workflow.

### 0:48 to 1:03 — `04-screen2-commit-freeze-403.png` (15s)
> After checking the compiled rule code, I approve one isolated Cloud commit. Portage freezes the old import session read-only, confirmed by Verify 403 Write Rejection. Next, I open Screen 3 and close Portage.

### 1:03 to 1:14 — `05-screen3-release-guard-403.png` (11s)
> Portage is closed. This signed-out view reads live YouTrack Cloud data. It lets me complete tasks, but a direct edit to the release card returns 403.

### 1:14 to 1:24 — `06-screen3-incomplete-subtasks-in-review.png` (10s)
> First incomplete check: both review subtasks are Done while the blocker stays In Progress. Real YouTrack reads back Ship Checkout v2.4 still In Review.

### 1:24 to 1:34 — `07-screen3-incomplete-blocker-in-review.png` (10s)
> Second incomplete check: I reopen one subtask and close the blocker. YouTrack still keeps Ship Checkout v2.4 in In Review.

### 1:34 to 1:48 — `08-screen3-native-ready-readback.png` (14s)
> Finally, I close the last subtask. YouTrack's native workflow moves the release to Ready. In this run it takes under a second, and the live readback shows five cards, two subtasks, and the blocker link.
