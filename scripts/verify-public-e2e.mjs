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

async function anonymousYouTrackSetState(ytBaseUrl, issueId, stateName) {
  const t0 = performance.now();
  const res = await fetch(
    `${ytBaseUrl}/api/issues/${issueId}?fields=idReadable,customFields(name,value(name))`,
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
  assert.equal(res.status, 200, `Anonymous flip on ${issueId} -> ${stateName} returned HTTP ${res.status}`);
  return Number((performance.now() - t0).toFixed(2));
}

async function anonymousReadState(readbackUrl) {
  const res = await fetch(readbackUrl, { headers: { Accept: 'application/json' } });
  assert.equal(res.status, 200, `Anonymous readback returned HTTP ${res.status}`);
  const data = await res.json();
  const stateField = (data.customFields || []).find((f) => f.name === 'State');
  return { data, stateName: stateField?.value?.name || null };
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

  // Verify anonymous guest cannot create admin projects on YouTrack Cloud.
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

  // 2. Run repeated isolated live public commits + freeze 403 + anonymous native rule checks.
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

    const freezeRes = await fetch(receipt.writeEndpointForFreezeTest, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ probe: true })
    });
    assert.equal(freezeRes.status, 403, 'Frozen session must return HTTP 403');

    const [sub1, sub2] = receipt.releaseCard.subtaskIds;
    const [blocker] = receipt.releaseCard.blockerIds;

    // Incomplete Case A (anonymous): subtasks Done, blocker In Progress -> In Review.
    await anonymousYouTrackSetState(ytBaseUrl, sub1, 'Done');
    await anonymousYouTrackSetState(ytBaseUrl, sub2, 'Done');
    const incA = await anonymousReadState(receipt.readbackUrl);
    assert.equal(incA.stateName, 'In Review', `Run ${i + 1}: subtasks-only must stay In Review`);

    // Incomplete Case B (anonymous): reopen sub2, close blocker -> In Review.
    await anonymousYouTrackSetState(ytBaseUrl, sub2, 'In Progress');
    await anonymousYouTrackSetState(ytBaseUrl, blocker, 'Done');
    const incB = await anonymousReadState(receipt.readbackUrl);
    assert.equal(incB.stateName, 'In Review', `Run ${i + 1}: blocker-only must stay In Review`);

    // Complete both (anonymous) -> native Ready in <10s.
    const t0 = performance.now();
    await anonymousYouTrackSetState(ytBaseUrl, sub2, 'Done');
    const done = await anonymousReadState(receipt.readbackUrl);
    const transitionMs = Number((performance.now() - t0).toFixed(2));
    assert.equal(done.stateName, 'Ready', `Run ${i + 1}: completing both must move natively to Ready`);
    assert.ok(transitionMs < 10000, `Run ${i + 1}: native transition exceeded 10s (${transitionMs}ms)`);

    runs.push({
      run: i + 1,
      projectShortName: receipt.workspaceId,
      workspaceUrl: receipt.workspaceUrl,
      releaseIssueId: receipt.releaseCard.id,
      sessionFreeze403: true,
      incompleteCasesStayedInReview: true,
      finalState: done.stateName,
      nativeTransitionMs: transitionMs
    });
  }

  console.log(
    JSON.stringify(
      {
        status: 'PASS',
        workbenchUrl: WORKBENCH_URL,
        peerUrl: PEER_URL,
        youtrackUrl: ytBaseUrl,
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
