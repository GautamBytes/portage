import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseTrelloExport,
  buildUserRuleSpec,
  toSchemaMetadata,
  ImportSession,
  SessionFrozenError,
  validateProfile02Manifest,
  validateProfile02Network,
  WWAW_PROFILE_02,
  PORTAGE_CONTRACT_VERSION
} from '../packages/contract/domain.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturePath = path.resolve(__dirname, '../fixtures/trello-release-board.json');
const rawTrello = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));

test('parseTrelloExport normalizes lists, checklists, labels, and card URL links', () => {
  const board = parseTrelloExport(rawTrello);
  assert.equal(board.lists.length, 5);
  assert.equal(board.cards.length, 5);
  const release = board.cards.find((c) => c.id === 'card_release_24');
  assert.ok(release);
  assert.equal(release.checklists.length, 1);
  assert.equal(release.checklists[0].items.length, 2);
  assert.equal(release.links.length, 1);
  assert.equal(release.links[0].targetCardId, 'card_blocker_eur');
});

test('toSchemaMetadata excludes all private card titles, descriptions, and checklist names', () => {
  const board = parseTrelloExport(rawTrello);
  const rule = buildUserRuleSpec(board, { requireLinkedBlockerClosed: true });
  const schemaOnly = toSchemaMetadata(board, rule);
  const serialized = JSON.stringify(schemaOnly);

  assert.equal(schemaOnly.privacyMode, 'schema_only_no_board_text');
  assert.deepEqual(schemaOnly.userDeclaredRule.predicates, [
    'all_review_items_complete',
    'linked_blocker_closed'
  ]);
  assert.equal(serialized.includes('Ship Checkout v2.4'), false);
  assert.equal(serialized.includes('EUR invoices'), false);
  assert.equal(serialized.includes('webhook rollback'), false);
  assert.equal(serialized.includes('staging smoke run'), false);
});

test('ImportSession state machine freezes to read-only after commit and rejects further writes', () => {
  const session = new ImportSession('sess_test_1');
  session.markNegotiated('http://127.0.0.1:4102', 'hash_abc');
  session.approve();
  session.freezeAfterCommit({ workspaceId: 'ws_1' });

  assert.equal(session.state, 'committed_readonly');
  assert.throws(() => session.assertWritable(), SessionFrozenError);
  assert.throws(() => session.markNegotiated('http://127.0.0.1:4102', 'hash_2'), SessionFrozenError);
});

test('Profile 0.2 manifest and network validators reject wrong profile versions', () => {
  const bad = validateProfile02Manifest({ profile: 'worldwide-agentic-web-mvp/0.3' });
  assert.equal(bad.valid, false);

  const good = validateProfile02Manifest({
    profile: WWAW_PROFILE_02,
    brand: { name: 'Test Peer' },
    networks: [{ name: 'peer', front_man: 'front', hocon: './peer.network.json' }],
    portage_adapter: {
      contract_version: PORTAGE_CONTRACT_VERSION,
      endpoints: { propose: '/api/adapter/propose' }
    }
  });
  assert.equal(good.valid, true);

  const netOk = validateProfile02Network({
    tools: [{ name: 'front', instructions: 'Negotiate board schema mapping.' }]
  });
  assert.equal(netOk.valid, true);
});
