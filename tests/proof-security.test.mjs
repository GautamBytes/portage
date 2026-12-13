import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateProofTriggerGuard } from '../peers/youtrack-peer/server.mjs';

const sampleProof = {
  projectShortName: 'PG1A2B',
  releaseIssueId: 'PG1A2B-1',
  allowedTriggerIds: new Set(['PG1A2B-2', 'PG1A2B-3', 'PG1A2B-4'])
};

test('evaluateProofTriggerGuard blocks direct mutation of the release card with HTTP 403', () => {
  const verdict = evaluateProofTriggerGuard(sampleProof, 'PG1A2B-1', 'Done');
  assert.equal(verdict.allowed, false);
  assert.equal(verdict.status, 403);
  assert.match(verdict.error, /release card/i);
});

test('evaluateProofTriggerGuard blocks arbitrary or cross-project issue IDs with HTTP 403', () => {
  for (const badId of ['DEMO-1', 'PG9999-2', 'PG1A2B-5', '', '../PG1A2B-2']) {
    const verdict = evaluateProofTriggerGuard(sampleProof, badId, 'Done');
    assert.equal(verdict.allowed, false);
    assert.equal(verdict.status, 403);
  }
});

test('evaluateProofTriggerGuard rejects arbitrary states outside Done and In Progress with HTTP 400', () => {
  for (const badState of ['Ready', 'Backlog', 'Deleted', '']) {
    const verdict = evaluateProofTriggerGuard(sampleProof, 'PG1A2B-2', badState);
    assert.equal(verdict.allowed, false);
    assert.equal(verdict.status, 400);
  }
});

test('evaluateProofTriggerGuard returns HTTP 404 when proof session is missing', () => {
  const verdict = evaluateProofTriggerGuard(null, 'PG1A2B-2', 'Done');
  assert.equal(verdict.allowed, false);
  assert.equal(verdict.status, 404);
});

test('evaluateProofTriggerGuard permits only allowlisted subtasks and blocker with Done or In Progress', () => {
  for (const id of ['PG1A2B-2', 'PG1A2B-3', 'PG1A2B-4']) {
    assert.equal(evaluateProofTriggerGuard(sampleProof, id, 'Done').allowed, true);
    assert.equal(evaluateProofTriggerGuard(sampleProof, id, 'In Progress').allowed, true);
  }
});
