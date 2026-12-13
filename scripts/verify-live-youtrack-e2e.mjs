import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseTrelloExport,
  buildUserRuleSpec,
  toSchemaMetadata,
  toDesignatedCommitPayload
} from '../packages/contract/domain.mjs';
import { createWorkbenchServer } from '../apps/workbench/server.mjs';
import { createFlatBoardServer } from '../peers/flatboard-rejector/server.mjs';
import { createYouTrackPeerServer } from '../peers/youtrack-peer/server.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function listenEphemeral(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve(`http://127.0.0.1:${server.address().port}`);
    });
  });
}

function closeServer(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

async function anonymousYouTrackSetState(baseUrl, issueId, stateName) {
  const t0 = performance.now();
  const res = await fetch(
    `${baseUrl}/api/issues/${issueId}?fields=idReadable,customFields(name,value(name))`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        customFields: [
          {
            name: 'State',
            $type: 'StateIssueCustomField',
            value: { name: stateName }
          }
        ]
      })
    }
  );
  assert.equal(res.status, 200, `Anonymous guest flip on ${issueId} must succeed (HTTP ${res.status})`);
  return { ms: Number((performance.now() - t0).toFixed(2)) };
}

async function anonymousYouTrackReadIssue(readbackUrl) {
  const res = await fetch(readbackUrl, { headers: { Accept: 'application/json' } });
  assert.equal(res.status, 200, `Anonymous readback must succeed (HTTP ${res.status})`);
  const data = await res.json();
  const stateField = (data.customFields || []).find((f) => f.name === 'State');
  return { data, stateName: stateField?.value?.name || null };
}

async function main() {
  const youtrackUrl = process.env.YOUTRACK_URL;
  const youtrackToken = process.env.YOUTRACK_TOKEN;
  if (!youtrackUrl || !youtrackToken) {
    throw new Error('Set YOUTRACK_URL and YOUTRACK_TOKEN to run the live YouTrack E2E proof.');
  }

  const rawTrello = JSON.parse(
    fs.readFileSync(path.join(rootDir, 'fixtures/trello-release-board.json'), 'utf8')
  );
  const board = parseTrelloExport(rawTrello);
  const ruleSpec = buildUserRuleSpec(board, { requireLinkedBlockerClosed: true });
  const schemaMetadata = toSchemaMetadata(board, ruleSpec);

  const rejectorServer = createFlatBoardServer({ port: 0 });
  const rejectorOrigin = await listenEphemeral(rejectorServer);

  const peerServer = createYouTrackPeerServer({
    port: 0,
    youtrackUrl,
    youtrackToken,
    backendMode: 'YOUTRACK_LIVE'
  });
  const peerOrigin = await listenEphemeral(peerServer);

  const workbenchServer = createWorkbenchServer({ port: 0, rejectorOrigin });
  const workbenchOrigin = await listenEphemeral(workbenchServer);

  try {
    const manifest = await (await fetch(`${peerOrigin}/agent-manifest.json`)).json();
    assert.equal(manifest.portage_adapter.backend_mode, 'YOUTRACK_LIVE');

    const proposal = await (
      await fetch(`${peerOrigin}/api/adapter/propose`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ schemaMetadata })
      })
    ).json();
    assert.equal(proposal.canApproveCommit, true);
    assert.equal(proposal.backendMode, 'YOUTRACK_LIVE');

    const commitRes = await fetch(`${peerOrigin}/api/adapter/commit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: proposal.sessionId,
        approved: true,
        commitPayload: toDesignatedCommitPayload(board, ruleSpec)
      })
    });
    assert.equal(commitRes.status, 200);
    const receipt = await commitRes.json();
    assert.equal(receipt.backendMode, 'YOUTRACK_LIVE');
    assert.equal(receipt.sessionState, 'committed_readonly');

    const freezeProbe = await fetch(receipt.writeEndpointForFreezeTest, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ probe: true })
    });
    assert.equal(freezeProbe.status, 403, 'Committed session must reject writes with HTTP 403');

    // Close Portage Workbench, Rejector, AND YouTrack Peer completely before destination mutations.
    await closeServer(workbenchServer);
    await closeServer(rejectorServer);
    await closeServer(peerServer);

    let callerDown = false;
    try {
      await fetch(`${workbenchOrigin}/health`);
    } catch {
      callerDown = true;
    }
    assert.equal(callerDown, true, 'Portage caller must be unreachable after shutdown');

    const [sub1, sub2] = receipt.releaseCard.subtaskIds;
    const [blocker] = receipt.releaseCard.blockerIds;

    // Incomplete Case A (anonymous judge): subtasks Done, blocker In Progress -> stays In Review.
    await anonymousYouTrackSetState(youtrackUrl, sub1, 'Done');
    await anonymousYouTrackSetState(youtrackUrl, sub2, 'Done');
    const afterSubtasks = await anonymousYouTrackReadIssue(receipt.readbackUrl);
    assert.equal(afterSubtasks.stateName, 'In Review', 'Subtasks-only must remain In Review');

    // Incomplete Case B (anonymous judge): reset sub2, close blocker -> stays In Review.
    await anonymousYouTrackSetState(youtrackUrl, sub2, 'In Progress');
    await anonymousYouTrackSetState(youtrackUrl, blocker, 'Done');
    const afterBlockerOnly = await anonymousYouTrackReadIssue(receipt.readbackUrl);
    assert.equal(afterBlockerOnly.stateName, 'In Review', 'Blocker-only must remain In Review');

    // Complete both conditions (anonymous judge) -> moves natively to Ready in <10s.
    const t0 = performance.now();
    await anonymousYouTrackSetState(youtrackUrl, sub2, 'Done');
    const afterComplete = await anonymousYouTrackReadIssue(receipt.readbackUrl);
    const transitionMs = Number((performance.now() - t0).toFixed(2));
    assert.equal(afterComplete.stateName, 'Ready', 'Both conditions complete must move natively to Ready');
    assert.ok(transitionMs < 10000, `Transition exceeded 10s (${transitionMs}ms)`);

    console.log(
      JSON.stringify(
        {
          status: 'PASS',
          backendMode: 'YOUTRACK_LIVE',
          projectShortName: receipt.workspaceId,
          releaseIssueId: receipt.releaseCard.id,
          sessionFreeze403: true,
          portageCallerClosed: true,
          anonymousJudgeMutationsAndReadback: true,
          incompleteSubtasksOnlyStayedInReview: true,
          incompleteBlockerOnlyStayedInReview: true,
          finalNativeState: afterComplete.stateName,
          nativeTransitionMs: transitionMs,
          counts: receipt.counts
        },
        null,
        2
      )
    );
  } finally {
    try { await closeServer(workbenchServer); } catch {}
    try { await closeServer(rejectorServer); } catch {}
    try { await closeServer(peerServer); } catch {}
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
