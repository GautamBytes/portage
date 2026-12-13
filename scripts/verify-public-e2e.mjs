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

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const WORKBENCH_URL = (process.env.WORKBENCH_URL || 'https://gautambytes.github.io/portage').replace(/\/+$/, '');
const REJECTOR_MANIFEST_URL =
  process.env.REJECTOR_MANIFEST_URL ||
  'https://raw.githubusercontent.com/GautamBytes/portage/main/peers/flatboard-rejector/public/agent-manifest.json';
const PEER_URL = (process.env.PEER_URL || '').replace(/\/+$/, '');
const REPEAT_RUNS = Number(process.env.REPEAT_RUNS || 3);
const PREFLIGHT_ONLY = process.argv.includes('--preflight');

if (!PEER_URL) {
  console.error('Usage: PEER_URL=https://portage-youtrack-peer.onrender.com node scripts/verify-public-e2e.mjs [--preflight]');
  process.exit(1);
}

async function verifyProfile02(manifestUrl, label) {
  const res = await fetch(manifestUrl);
  assert.equal(res.status, 200, `${label} manifest HTTP ${res.status}`);
  assert.equal(res.headers.get('access-control-allow-origin'), '*', `${label} manifest missing CORS *`);
  const manifest = await res.json();
  const mCheck = validateProfile02Manifest(manifest);
  assert.equal(mCheck.valid, true, `${label} manifest invalid: ${mCheck.errors.join(', ')}`);

  const netUrl = new URL(manifest.networks[0].hocon, manifestUrl).toString();
  const netRes = await fetch(netUrl);
  assert.equal(netRes.status, 200, `${label} network HTTP ${netRes.status}`);
  assert.equal(netRes.headers.get('access-control-allow-origin'), '*', `${label} network missing CORS *`);
  const network = await netRes.json();
  const nCheck = validateProfile02Network(network);
  assert.equal(nCheck.valid, true, `${label} network invalid: ${nCheck.errors.join(', ')}`);
  return { manifest, network };
}

async function triggerBoundedProof(triggerUrl, issueId, state) {
  const res = await fetch(triggerUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ issueId, state })
  });
  const data = await res.json();
  return { status: res.status, data };
}

async function readBoundedProof(readbackUrl) {
  const res = await fetch(readbackUrl, { headers: { Accept: 'application/json' } });
  assert.equal(res.status, 200, `Bounded proof readback returned HTTP ${res.status}`);
  return res.json();
}

async function main() {
  const rawTrello = JSON.parse(
    fs.readFileSync(path.join(rootDir, 'fixtures/trello-release-board.json'), 'utf8')
  );
  const board = parseTrelloExport(rawTrello);
  const ruleSpec = buildUserRuleSpec(board, { requireLinkedBlockerClosed: true });
  const schemaMetadata = toSchemaMetadata(board, ruleSpec);
  assert.equal(JSON.stringify(schemaMetadata).includes('Ship Checkout v2.4'), false);

  // 1. Verify all 3 public HTTPS Profile 0.2 origins and CORS.
  await verifyProfile02(`${WORKBENCH_URL}/agent-manifest.json`, 'Public Workbench');
  await verifyProfile02(REJECTOR_MANIFEST_URL, 'Public FlatBoard Rejector');
  const peer = await verifyProfile02(`${PEER_URL}/agent-manifest.json`, 'Public YouTrack Peer');

  const health = await (await fetch(`${PEER_URL}/health`)).json();
  assert.equal(health.backendMode, 'YOUTRACK_LIVE', `Expected YOUTRACK_LIVE on peer /health, got ${health.backendMode}`);
  assert.equal(health.youtrackConfigured, true, 'Peer must have YOUTRACK_URL + YOUTRACK_TOKEN configured');
  assert.equal(health.youtrackAppBinAvailable, true, 'Peer must have youtrack-app CLI installed');

  const ytBaseUrl = new URL(health.youtrackHost).origin;

  // Verify anonymous users cannot perform admin project creation on YouTrack.
  const adminProbe = await fetch(`${ytBaseUrl}/api/admin/projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'ShouldFail', shortName: 'FAIL' })
  });
  assert.ok([401, 403].includes(adminProbe.status), `Anonymous admin create must be 401/403, got ${adminProbe.status}`);

  const ytConfigRes = await fetch(`${ytBaseUrl}/api/config?fields=version,build`);
  assert.equal(ytConfigRes.status, 200, `YouTrack /api/config returned HTTP ${ytConfigRes.status}`);
  const ytConfig = await ytConfigRes.json();

  if (PREFLIGHT_ONLY) {
    console.log(
      JSON.stringify(
        {
          status: 'PREFLIGHT_PASS',
          writesPerformed: 0,
          workbenchUrl: WORKBENCH_URL,
          rejectorManifestUrl: REJECTOR_MANIFEST_URL,
          peerUrl: PEER_URL,
          peerHealth: health,
          youtrackUrl: ytBaseUrl,
          youtrackVersion: `${ytConfig.version}.${ytConfig.build}`,
          anonymousAdminBlockedStatus: adminProbe.status
        },
        null,
        2
      )
    );
    return;
  }

  // 2. Run repeated isolated live public commits + freeze 403 + bounded proof security + native YouTrack transitions.
  const runs = [];
  for (let i = 0; i < REPEAT_RUNS; i += 1) {
    const propRes = await fetch(new URL(peer.manifest.portage_adapter.endpoints.propose, PEER_URL), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ schemaMetadata })
    });
    assert.equal(propRes.status, 200);
    const prop = await propRes.json();
    assert.equal(prop.canApproveCommit, true);
    assert.equal(prop.backendMode, 'YOUTRACK_LIVE');

    const commitRes = await fetch(new URL(peer.manifest.portage_adapter.endpoints.commit, PEER_URL), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: prop.sessionId,
        approved: true,
        commitPayload: toDesignatedCommitPayload(board, ruleSpec)
      })
    });
    assert.equal(commitRes.status, 200, `Commit ${i + 1} failed with HTTP ${commitRes.status}`);
    const receipt = await commitRes.json();
    assert.equal(receipt.backendMode, 'YOUTRACK_LIVE');
    assert.equal(receipt.sessionState, 'committed_readonly');
    assert.ok(receipt.proofToken && receipt.proofToken.length >= 24, 'Commit must mint high-entropy proof token');

    // Confirm old Portage import session is frozen read-only (HTTP 403).
    const freezeRes = await fetch(receipt.writeEndpointForFreezeTest, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ probe: true })
    });
    assert.equal(freezeRes.status, 403, 'Frozen session must return HTTP 403');

    // Confirm Screen 3 bounded proof HTML loads cleanly with zero login.
    const proofPageRes = await fetch(receipt.workspaceUrl);
    assert.equal(proofPageRes.status, 200, 'Bounded proof HTML view must return HTTP 200');

    // Confirm release card direct mutation and arbitrary issue IDs are hard-blocked (HTTP 403).
    const relBlock = await triggerBoundedProof(receipt.proofTriggerUrl, receipt.releaseCard.id, 'Done');
    assert.equal(relBlock.status, 403, 'Direct release-card mutation must be blocked with HTTP 403');
    const arbBlock = await triggerBoundedProof(receipt.proofTriggerUrl, 'DEMO-1', 'Done');
    assert.equal(arbBlock.status, 403, 'Arbitrary external issue ID must be blocked with HTTP 403');

    const [sub1, sub2] = receipt.releaseCard.subtaskIds;
    const [blocker] = receipt.releaseCard.blockerIds;

    // Incomplete Case A: subtasks Done, blocker In Progress -> real YouTrack keeps release in In Review.
    assert.equal((await triggerBoundedProof(receipt.proofTriggerUrl, sub1, 'Done')).status, 200);
    assert.equal((await triggerBoundedProof(receipt.proofTriggerUrl, sub2, 'Done')).status, 200);
    const incA = await readBoundedProof(receipt.readbackUrl);
    assert.equal(incA.releaseCard.state, 'In Review', `Run ${i + 1}: subtasks-only must stay In Review`);

    // Incomplete Case B: reopen sub2, close blocker -> real YouTrack keeps release in In Review.
    assert.equal((await triggerBoundedProof(receipt.proofTriggerUrl, sub2, 'In Progress')).status, 200);
    assert.equal((await triggerBoundedProof(receipt.proofTriggerUrl, blocker, 'Done')).status, 200);
    const incB = await readBoundedProof(receipt.readbackUrl);
    assert.equal(incB.releaseCard.state, 'In Review', `Run ${i + 1}: blocker-only must stay In Review`);

    // Complete both -> real YouTrack native Issue.onChange workflow moves release to Ready in <10s.
    const finalFlip = await triggerBoundedProof(receipt.proofTriggerUrl, sub2, 'Done');
    assert.equal(finalFlip.status, 200);
    assert.equal(finalFlip.data.observedReleaseState, 'Ready', `Run ${i + 1}: completing both must move natively to Ready`);
    assert.ok(finalFlip.data.roundTripMs < 10000, `Run ${i + 1}: native transition exceeded 10s (${finalFlip.data.roundTripMs}ms)`);

    const rb = await readBoundedProof(receipt.readbackUrl);
    assert.equal(rb.backendMode, 'YOUTRACK_LIVE');
    assert.equal(rb.releaseCard.state, 'Ready');
    assert.equal(rb.counts.importedCards, 5);
    assert.equal(rb.counts.translatedSubtasks, 2);
    assert.equal(rb.counts.dependencyLinks, 1);

    runs.push({
      run: i + 1,
      projectShortName: receipt.workspaceId,
      proofUrl: receipt.workspaceUrl,
      releaseIssueId: receipt.releaseCard.id,
      sessionFreeze403: true,
      releaseCardMutationBlocked403: true,
      arbitraryIssueIdBlocked403: true,
      incompleteCasesStayedInReview: true,
      finalState: rb.releaseCard.state,
      nativeRoundTripMs: finalFlip.data.roundTripMs
    });
  }

  console.log(
    JSON.stringify(
      {
        status: 'PASS',
        workbenchUrl: WORKBENCH_URL,
        peerUrl: PEER_URL,
        youtrackUrl: ytBaseUrl,
        globalGuestRequired: false,
        anonymousAdminBlockedStatus: adminProbe.status,
        repeatedRuns: runs
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
