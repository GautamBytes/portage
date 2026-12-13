# Portage Demo Read-Aloud Script (Under 2 Minutes)

Target pacing: 105 to 115 seconds. Record silent browser footage first, then lay your own voice over these four beats.

## Beat 1 (0:00 to 0:25) — Screen 1: Source board and user-declared rule

"Most migration tools copy cards and silently drop how your team actually works. This is Portage, built on Open Agentic Web Profile 0.2. On Screen 1, I load a sanitized Trello release board directly in the browser with no API key and no login. Here is the release card, Ship Checkout v2.4, its two review checklist items, and its linked EUR tax blocker. Because Trello exports do not contain automations, I explicitly declare the rule that must survive: move the release card to Ready only when every review item is complete and the linked blocker closes. Notice the schema preview on the bottom right: zero private card text ever leaves the browser during negotiation."

## Beat 2 (0:25 to 0:55) — Screen 2: Refusal and runtime URL hot-plug

"On Screen 2, our first destination peer, FlatBoard Lite, loads over CORS from a separate origin. It preserves all five cards, flattens checklists into text, and explicitly blocks the release rule so approval stays disabled. Now I connect a separately hosted destination peer by pasting its public Profile 0.2 manifest URL at runtime with zero changes to Portage. Portage asks my explicit consent before contacting the new origin, sends schema metadata only, and shows the peer's proposal inline: checklists become native subtasks, the card URL becomes a depends-on link, and the rule compiles into a native JetBrains YouTrack Issue.onChange workflow."

## Beat 3 (0:55 to 1:15) — Approve, isolate, freeze, and close Portage

"I click Approve and Commit once. The peer creates a fresh isolated YouTrack project, installs and attaches the native rule programmatically, and immediately freezes Portage's import session to read-only. Clicking Verify 403 proves the old session rejects any further writes. Now I open Screen 3 in a new tab and close Portage completely."

## Beat 4 (1:15 to 1:55) — Screen 3: Bounded native YouTrack proof and readback

"Portage is closed. I am on the bounded proof view backed by real hosted JetBrains YouTrack Cloud, with global guest access kept off. First, clicking Verify Release-Card Mutation Blocked returns HTTP 403, proving this view cannot touch the release card directly. First negative control: I mark both review subtasks Done while leaving the blocker In Progress. YouTrack reads back Ship Checkout v2.4 still in In Review. Second negative control: I reopen one subtask and close the blocker. Still In Review. Finally, I close the last subtask. YouTrack's own native workflow moves Ship Checkout v2.4 to Ready, confirmed live in the independent read-only readback JSON along with all five cards, two subtasks, and live YouTrack links."
