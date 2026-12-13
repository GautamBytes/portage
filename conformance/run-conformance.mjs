import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseTrelloExport,
  buildUserRuleSpec,
  toSchemaMetadata,
  toDesignatedCommitPayload,
  validateProfile02Manifest,
  validateProfile02Network
} from '../packages/contract/domain.mjs';
import { createWorkbenchServer } from '../apps/workbench/server.mjs';
import { createFlatBoardServer } from '../peers/flatboard-rejector/server.mjs';
import { createYouTrackPeerServer } from '../peers/youtrack-peer/server.mjs';
import { createReferenceDestinationServer } from '../apps/reference-destination/server.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function listenEphemeral(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve(`http://127.0.0.1:${addr.port}`);
    });
  });
}

function closeServer(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

async function verifyManifestAndCors(origin, label) {
  const res = await fetch(`${origin}/agent-manifest.json`);
  assert.equal(res.status, 200, `${label} manifest must return HTTP 200`);
  assert.equal(res.headers.get('access-control-allow-origin'), '*', `${label} manifest must expose CORS header`);
  const manifest = await res.json();
  const check = validateProfile02Manifest(manifest);
  assert.equal(check.valid, true, `${label} manifest invalid: ${check.errors.join(', ')}`);

  const netUrl = new URL(manifest.networks[0].hocon, `${origin}/agent-manifest.json`).toString();
  const netRes = await fetch(netUrl);
  assert.equal(netRes.status, 200, `${label} network JSON must return HTTP 200`);
  assert.equal(netRes.headers.get('access-control-allow-origin'), '*', `${label} network JSON must expose CORS header`);
  const network = await netRes.json();
  const netCheck = validateProfile02Network(network);
  assert.equal(netCheck.valid, true, `${label} network invalid: ${netCheck.errors.join(', ')}`);
  return { manifest, network };
}

async function run() {
  const rawTrello = JSON.parse(
    fs.readFileSync(path.join(rootDir, 'fixtures/trello-release-board.json'), 'utf8')
  );
  const board = parseTrelloExport(rawTrello);
  const ruleNoBlocker = buildUserRuleSpec(board, { requireLinkedBlockerClosed: false });
  const ruleWithBlocker = buildUserRuleSpec(board, { requireLinkedBlockerClosed: true });

  const refDestServer = createReferenceDestinationServer({ port: 0 });
  const refDestOrigin = await listenEphemeral(refDestServer);

  const rejectorServer = createFlatBoardServer({ port: 0 });
  const rejectorOrigin = await listenEphemeral(rejectorServer);

  const peerBServer = createYouTrackPeerServer({
    port: 0,
    referenceDestinationUrl: refDestOrigin,
    backendMode: 'LOCAL_SANDBOX_FIXTURE'
  });
  const peerBOrigin = await listenEphemeral(peerBServer);

  const workbenchServer = createWorkbenchServer({ port: 0, rejectorOrigin });
  const workbenchOrigin = await listenEphemeral(workbenchServer);

  const results = {
    backendMode: 'LOCAL_SANDBOX_FIXTURE',
    liveYouTrackVerified: false,
    checks: {},
    repeatedNativeRuns: []
  };

  try {
    // 1. Profile 0.2 manifests + CORS across all 3 agentic origins.
    await verifyManifestAndCors(workbenchOrigin, 'Portage Workbench');
    const rejectorMeta = await verifyManifestAndCors(rejectorOrigin, 'FlatBoard Rejector');
    const peerBMeta = await verifyManifestAndCors(peerBOrigin, 'YouTrack Native Peer');
    results.checks.profile02AndCors = 'PASS';

    // 2. Confirm Portage Workbench does not hardcode Destination B URL.
    const cfgRes = await fetch(`${workbenchOrigin}/api/config`);
    const cfg = await cfgRes.json();
    assert.equal(JSON.stringify(cfg).includes(peerBOrigin), false, 'Workbench config must not hardcode peer B');
    const appJs = await (await fetch(`${workbenchOrigin}/app.js`)).text();
    assert.equal(appJs.includes('4102'), false, 'Workbench client JS must not hardcode peer B port');
    results.checks.noHardcodedPeerB = 'PASS';

    // 3. Schema-only router rejects private board text and accepts schemaMetadata.
    const badRouterRes = await fetch(`${workbenchOrigin}/api/router/propose`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cards: board.cards })
    });
    assert.equal(badRouterRes.status, 400, 'Router must reject raw private board cards');

    const schemaWithBlocker = toSchemaMetadata(board, ruleWithBlocker);
    assert.equal(JSON.stringify(schemaWithBlocker).includes('Ship Checkout v2.4'), false);
    const okRouterRes = await fetch(`${workbenchOrigin}/api/router/propose`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ schemaMetadata: schemaWithBlocker })
    });
    assert.equal(okRouterRes.status, 200, 'Router must accept schema-only metadata without an API key');
    results.checks.schemaOnlyPrivacyAndNoKeyRouter = 'PASS';

    // 4. Known rejector preserves cards but blocks the user-declared rule.
    const rejRes = await fetch(
      new URL(rejectorMeta.manifest.portage_adapter.endpoints.propose, rejectorOrigin),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ schemaMetadata: schemaWithBlocker })
      }
    );
    const rejProposal = await rejRes.json();
    assert.equal(rejProposal.status, 'BLOCKED');
    assert.equal(rejProposal.canApproveCommit, false);
    assert.equal(
      rejProposal.items.some((i) => i.aspect === 'user_rule' && i.disposition === 'Blocked'),
      true
    );
    results.checks.rejectorRefusal = 'PASS';

    // 5. Toggling linked blocker changes Peer B's compiled native rule artifact.
    const propNoBlockerRes = await fetch(
      new URL(peerBMeta.manifest.portage_adapter.endpoints.propose, peerBOrigin),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ schemaMetadata: toSchemaMetadata(board, ruleNoBlocker) })
      }
    );
    const propNoBlocker = await propNoBlockerRes.json();

    const propWithBlockerRes = await fetch(
      new URL(peerBMeta.manifest.portage_adapter.endpoints.propose, peerBOrigin),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ schemaMetadata: schemaWithBlocker })
      }
    );
    const propWithBlocker = await propWithBlockerRes.json();
    assert.equal(propWithBlocker.canApproveCommit, true);
    assert.notEqual(
      propNoBlocker.compiledArtifact.sha256,
      propWithBlocker.compiledArtifact.sha256,
      'Toggling linked blocker must produce a distinct compiled native rule'
    );
    results.checks.composablePredicateCompilation = 'PASS';

    // 6. Commit 3 isolated workspaces (for 3 repeated runs) + verify read-only freeze 403 on each.
    const receipts = [];
    for (let runIdx = 0; runIdx < 3; runIdx += 1) {
      const pRes = await fetch(
        new URL(peerBMeta.manifest.portage_adapter.endpoints.propose, peerBOrigin),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ schemaMetadata: schemaWithBlocker })
        }
      );
      const prop = await pRes.json();
      const cRes = await fetch(
        new URL(peerBMeta.manifest.portage_adapter.endpoints.commit, peerBOrigin),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId: prop.sessionId,
            approved: true,
            commitPayload: toDesignatedCommitPayload(board, ruleWithBlocker)
          })
        }
      );
      assert.equal(cRes.status, 200, `Commit run ${runIdx + 1} must succeed`);
      const receipt = await cRes.json();
      assert.equal(receipt.sessionState, 'committed_readonly');

      // Verify post-commit write rejection (HTTP 403) on both write probe and duplicate commit.
      const writeProbe = await fetch(receipt.writeEndpointForFreezeTest, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ probe: true })
      });
      assert.equal(writeProbe.status, 403, 'Frozen session must reject post-commit writes with HTTP 403');

      const dupCommit = await fetch(
        new URL(peerBMeta.manifest.portage_adapter.endpoints.commit, peerBOrigin),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId: prop.sessionId,
            approved: true,
            commitPayload: toDesignatedCommitPayload(board, ruleWithBlocker)
          })
        }
      );
      assert.equal(dupCommit.status, 403, 'Duplicate commit on frozen session must return HTTP 403');
      receipts.push(receipt);
    }

    assert.equal(new Set(receipts.map((r) => r.workspaceId)).size, 3, 'Each run must get an isolated workspace');
    results.checks.sessionFreeze403AndIsolation = 'PASS';

    // 7. Close Portage Workbench AND Peer B before running destination mutations!
    await closeServer(workbenchServer);
    await closeServer(peerBServer);
    await closeServer(rejectorServer);

    let callerClosedConfirmed = false;
    try {
      await fetch(`${workbenchOrigin}/health`);
    } catch {
      callerClosedConfirmed = true;
    }
    assert.equal(callerClosedConfirmed, true, 'Portage Workbench must be unreachable after close');
    results.checks.portageCallerClosed = 'PASS';

    // 8. Run isolated negative & positive controls on destination server across 3 repeated runs.
    // Run 1 tests incomplete case A (subtasks done, blocker open) -> then close blocker -> Ready.
    // Run 2 tests incomplete case B (blocker done, subtasks open) -> then close subtasks -> Ready.
    // Run 3 tests alternating order (subtask 1, blocker, subtask 2) -> Ready.
    for (let i = 0; i < receipts.length; i += 1) {
      const r = receipts[i];
      const sub1 = r.releaseCard.subtaskStates[0].id;
      const sub2 = r.releaseCard.subtaskStates[1].id;
      const blocker = r.releaseCard.blockerStates[0].id;

      async function patchState(issueId, state) {
        const t0 = performance.now();
        const resp = await fetch(`${refDestOrigin}/api/workspaces/${r.workspaceId}/issues/${issueId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ state })
        });
        assert.equal(resp.status, 200);
        const data = await resp.json();
        return { data, roundTripMs: Number((performance.now() - t0).toFixed(2)) };
      }

      let finalLatencyMs = 0;
      if (i === 0) {
        await patchState(sub1, 'Done');
        const inc = await patchState(sub2, 'Done');
        assert.equal(
          inc.data.snapshot.releaseCard.state,
          'In Review',
          'Run 1: subtasks done with blocker open must stay In Review'
        );
        const done = await patchState(blocker, 'Done');
        finalLatencyMs = done.roundTripMs;
        assert.equal(done.data.snapshot.releaseCard.state, 'Ready', 'Run 1: completing blocker must move to Ready');
      } else if (i === 1) {
        const inc = await patchState(blocker, 'Done');
        assert.equal(
          inc.data.snapshot.releaseCard.state,
          'In Review',
          'Run 2: blocker closed with subtasks open must stay In Review'
        );
        await patchState(sub1, 'Done');
        const done = await patchState(sub2, 'Done');
        finalLatencyMs = done.roundTripMs;
        assert.equal(done.data.snapshot.releaseCard.state, 'Ready', 'Run 2: completing subtasks must move to Ready');
      } else {
        await patchState(sub1, 'Done');
        const inc = await patchState(blocker, 'Done');
        assert.equal(
          inc.data.snapshot.releaseCard.state,
          'In Review',
          'Run 3: partial subtasks plus closed blocker must stay In Review'
        );
        const done = await patchState(sub2, 'Done');
        finalLatencyMs = done.roundTripMs;
        assert.equal(done.data.snapshot.releaseCard.state, 'Ready', 'Run 3: last subtask must move to Ready');
      }

      assert.ok(finalLatencyMs < 10000, `Native transition exceeded 10s (${finalLatencyMs}ms)`);

      // Independent read-only readback directly from destination server.
      const rbRes = await fetch(r.readbackUrl);
      assert.equal(rbRes.status, 200);
      const rb = await rbRes.json();
      assert.equal(rb.backendMode, 'LOCAL_SANDBOX_FIXTURE');
      assert.equal(rb.counts.importedCards, 5);
      assert.equal(rb.counts.translatedSubtasks, 2);
      assert.equal(rb.counts.dependencyLinks, 1);
      assert.equal(rb.releaseCard.state, 'Ready');

      results.repeatedNativeRuns.push({
        run: i + 1,
        workspaceId: r.workspaceId,
        incompleteCaseStayedInReview: true,
        finalState: rb.releaseCard.state,
        transitionLatencyMs: finalLatencyMs
      });
    }

    results.checks.independentReadbackAndNativeRule3x = 'PASS';
    console.log(JSON.stringify(results, null, 2));
  } finally {
    await closeServer(refDestServer);
    try { await closeServer(workbenchServer); } catch {}
    try { await closeServer(peerBServer); } catch {}
    try { await closeServer(rejectorServer); } catch {}
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
