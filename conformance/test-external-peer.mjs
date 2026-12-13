import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseTrelloExport,
  buildUserRuleSpec,
  toSchemaMetadata,
  validateProfile02Manifest,
  validateProfile02Network
} from '../packages/contract/domain.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

async function main() {
  const peerArg = process.argv[2];
  if (!peerArg) {
    console.error('Usage: node conformance/test-external-peer.mjs <peer-origin-or-manifest-url>');
    process.exit(1);
  }
  const parsed = new URL(peerArg);
  const manifestUrl =
    parsed.pathname === '/' || parsed.pathname === ''
      ? `${parsed.origin}/agent-manifest.json`
      : parsed.toString();

  const rawTrello = JSON.parse(
    fs.readFileSync(path.join(rootDir, 'fixtures/trello-release-board.json'), 'utf8')
  );
  const board = parseTrelloExport(rawTrello);
  const ruleNoBlocker = buildUserRuleSpec(board, { requireLinkedBlockerClosed: false });
  const ruleWithBlocker = buildUserRuleSpec(board, { requireLinkedBlockerClosed: true });

  const manifestRes = await fetch(manifestUrl);
  assert.equal(manifestRes.status, 200, `Manifest fetch failed: HTTP ${manifestRes.status}`);
  assert.equal(
    manifestRes.headers.get('access-control-allow-origin'),
    '*',
    'Manifest must send Access-Control-Allow-Origin: *'
  );
  const manifest = await manifestRes.json();
  const mCheck = validateProfile02Manifest(manifest);
  assert.equal(mCheck.valid, true, `Manifest invalid: ${mCheck.errors.join(', ')}`);
  assert.ok(manifest.portage_adapter, 'Manifest must include portage_adapter block');

  const netUrl = new URL(manifest.networks[0].hocon, manifestUrl).toString();
  const netRes = await fetch(netUrl);
  assert.equal(netRes.status, 200, `Network fetch failed: HTTP ${netRes.status}`);
  assert.equal(
    netRes.headers.get('access-control-allow-origin'),
    '*',
    'Network JSON must send Access-Control-Allow-Origin: *'
  );
  const network = await netRes.json();
  const nCheck = validateProfile02Network(network);
  assert.equal(nCheck.valid, true, `Network invalid: ${nCheck.errors.join(', ')}`);

  const proposeUrl = new URL(manifest.portage_adapter.endpoints.propose, parsed.origin).toString();
  const prop1Res = await fetch(proposeUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ schemaMetadata: toSchemaMetadata(board, ruleNoBlocker) })
  });
  assert.equal(prop1Res.status, 200, `Propose (no blocker) failed: HTTP ${prop1Res.status}`);
  const prop1 = await prop1Res.json();

  const prop2Res = await fetch(proposeUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ schemaMetadata: toSchemaMetadata(board, ruleWithBlocker) })
  });
  assert.equal(prop2Res.status, 200, `Propose (with blocker) failed: HTTP ${prop2Res.status}`);
  const prop2 = await prop2Res.json();
  assert.ok(Array.isArray(prop2.items) && prop2.items.length > 0, 'Proposal must return disposition items[]');
  assert.equal(typeof prop2.consequence, 'string', 'Proposal must return consequence text');

  console.log(
    JSON.stringify(
      {
        status: 'PASS',
        testedManifestUrl: manifestUrl,
        destinationId: manifest.portage_adapter.destination_id,
        backendMode: manifest.portage_adapter.backend_mode,
        canApproveCommit: prop2.canApproveCommit,
        proposeNoBlockerStatus: prop1.status,
        proposeWithBlockerStatus: prop2.status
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
