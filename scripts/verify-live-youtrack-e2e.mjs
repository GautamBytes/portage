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

async function triggerProof(triggerUrl, issueId, state) {
  const res = await fetch(triggerUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ issueId, state })
  });
  return { status: res.status, data: await res.json() };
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

    // Close Portage Workbench and Rejector completely before running Screen 3 proof triggers.
    await closeServer(workbenchServer);
    await closeServer(rejectorServer);

    let callerDown = false;
    try {
      await fetch(`${workbenchOrigin}/health`);
    } catch {
      callerDown = true;
    }
    assert.equal(callerDown, true, 'Portage caller must be unreachable after shutdown');

    // Guard checks: release card and arbitrary issue IDs must return HTTP 403.
    assert.equal((await triggerProof(receipt.proofTriggerUrl, receipt.releaseCard.id, 'Done')).status, 403);
    assert.equal((await triggerProof(receipt.proofTriggerUrl, 'DEMO-1', 'Done')).status, 403);

    const [sub1, sub2] = receipt.releaseCard.subtaskIds;
    const [blocker] = receipt.releaseCard.blockerIds;

    // Incomplete Case A: subtasks Done, blocker In Progress -> stays In Review.
    assert.equal((await triggerProof(receipt.proofTriggerUrl, sub1, 'Done')).status, 200);
    const afterSubtasks = await triggerProof(receipt.proofTriggerUrl, sub2, 'Done');
    assert.equal(afterSubtasks.data.observedReleaseState, 'In Review', 'Subtasks-only must remain In Review');

    // Incomplete Case B: reset sub2, close blocker -> stays In Review.
    assert.equal((await triggerProof(receipt.proofTriggerUrl, sub2, 'In Progress')).status, 200);
    const afterBlockerOnly = await triggerProof(receipt.proofTriggerUrl, blocker, 'Done');
    assert.equal(afterBlockerOnly.data.observedReleaseState, 'In Review', 'Blocker-only must remain In Review');

    // Complete both -> moves natively to Ready inside YouTrack in <10s.
    const afterComplete = await triggerProof(receipt.proofTriggerUrl, sub2, 'Done');
    assert.equal(afterComplete.data.observedReleaseState, 'Ready', 'Both conditions complete must move natively to Ready');
    assert.ok(afterComplete.data.roundTripMs < 10000, `Transition exceeded 10s (${afterComplete.data.roundTripMs}ms)`);

    const rb = await (await fetch(receipt.readbackUrl)).json();
    assert.equal(rb.releaseCard.state, 'Ready');

    console.log(
      JSON.stringify(
        {
          status: 'PASS',
          backendMode: 'YOUTRACK_LIVE',
          projectShortName: receipt.workspaceId,
          releaseIssueId: receipt.releaseCard.id,
          sessionFreeze403: true,
          portageCallerClosed: true,
          releaseCardMutationBlocked403: true,
          arbitraryIssueIdBlocked403: true,
          incompleteSubtasksOnlyStayedInReview: true,
          incompleteBlockerOnlyStayedInReview: true,
          finalNativeState: rb.releaseCard.state,
          nativeRoundTripMs: afterComplete.data.roundTripMs,
          counts: rb.counts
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
