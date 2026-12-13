import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseTrelloExport,
  buildUserRuleSpec,
  toDesignatedCommitPayload
} from '../packages/contract/domain.mjs';
import { compileYouTrackWorkflow } from '../peers/youtrack-peer/workflow-compiler.mjs';
import { compileOnChangeRuleInVm, YouTrackLiveDriver } from '../drivers/youtrack-live.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function runLocalWorkflowVmCheck(compiled) {
  const rule = compileOnChangeRuleInVm(compiled.ruleSource);

  function createGraph() {
    const issues = new Map();
    function makeIssue(id, summary, stateName, tags = []) {
      const issue = {
        id,
        summary,
        tags: tags.map((name) => ({ name })),
        fields: { State: { name: stateName } },
        links: {
          'parent for': [],
          'subtask of': [],
          'depends on': [],
          'is required for': []
        },
        _changed: new Set(),
        isChanged(field) {
          return this._changed.has(field);
        }
      };
      issues.set(id, issue);
      return issue;
    }

    const release = makeIssue('REL-1', 'Ship Checkout v2.4', 'In Review', ['portage-release-gate']);
    const sub1 = makeIssue('REL-2', 'Verify payment webhook rollback', 'In Progress');
    const sub2 = makeIssue('REL-3', 'Approve staging smoke run', 'In Progress');
    const blocker = makeIssue('REL-4', 'Fix tax rounding on EUR invoices', 'In Progress');

    release.links['parent for'].push(sub1, sub2);
    sub1.links['subtask of'].push(release);
    sub2.links['subtask of'].push(release);
    release.links['depends on'].push(blocker);
    blocker.links['is required for'].push(release);

    function setState(issue, nextState) {
      const prev = issue.fields.State.name;
      issue.fields.State = { name: nextState };
      issue._changed = new Set(prev !== nextState ? ['State'] : []);
      const ctx = {
        issue,
        State: { Ready: { name: 'Ready' }, Done: { name: 'Done' } }
      };
      if (rule.guard(ctx)) {
        rule.action(ctx);
      }
      issue._changed = new Set();
    }

    return { release, sub1, sub2, blocker, setState };
  }

  const g1 = createGraph();
  g1.setState(g1.sub1, 'Done');
  g1.setState(g1.sub2, 'Done');
  assert.equal(g1.release.fields.State.name, 'In Review');

  const g2 = createGraph();
  g2.setState(g2.blocker, 'Done');
  assert.equal(g2.release.fields.State.name, 'In Review');

  const start = performance.now();
  const g3 = createGraph();
  g3.setState(g3.sub1, 'Done');
  g3.setState(g3.blocker, 'Done');
  assert.equal(g3.release.fields.State.name, 'In Review');
  g3.setState(g3.sub2, 'Done');
  const elapsedMs = Number((performance.now() - start).toFixed(3));
  assert.equal(g3.release.fields.State.name, 'Ready');

  return {
    passed: true,
    vmExecutionMs: elapsedMs
  };
}

async function runLiveThreeRepeatProof(driver, commitPayload, compiled) {
  const runs = [];
  for (let i = 0; i < 3; i += 1) {
    const provisioned = await driver.provisionBoardWorkspace(commitPayload, compiled);
    const [sub1, sub2] = provisioned.subtaskIds;
    const [blocker] = provisioned.blockerIds;
    const relId = provisioned.releaseIssueId;

    const initial = await driver.readIssue(relId);
    assert.equal(initial.stateName, 'In Review', `Run ${i + 1}: release must start in In Review`);

    let transitionMs = 0;
    if (i === 0) {
      // Incomplete case A: all subtasks Done while blocker stays In Progress.
      await driver.setIssueState(sub1, 'Done');
      await driver.setIssueState(sub2, 'Done');
      const afterSubtasks = await driver.readIssue(relId);
      assert.equal(afterSubtasks.stateName, 'In Review', 'Run 1: subtasks-only must stay In Review');

      const t0 = performance.now();
      await driver.setIssueState(blocker, 'Done');
      const afterBlocker = await driver.readIssue(relId);
      transitionMs = Number((performance.now() - t0).toFixed(2));
      assert.equal(afterBlocker.stateName, 'Ready', 'Run 1: completing blocker must move release to Ready natively');
    } else if (i === 1) {
      // Incomplete case B: blocker Done while subtasks stay In Progress.
      await driver.setIssueState(blocker, 'Done');
      const afterBlocker = await driver.readIssue(relId);
      assert.equal(afterBlocker.stateName, 'In Review', 'Run 2: blocker-only must stay In Review');

      await driver.setIssueState(sub1, 'Done');
      const afterOneSub = await driver.readIssue(relId);
      assert.equal(afterOneSub.stateName, 'In Review', 'Run 2: one subtask remaining must stay In Review');

      const t0 = performance.now();
      await driver.setIssueState(sub2, 'Done');
      const afterAll = await driver.readIssue(relId);
      transitionMs = Number((performance.now() - t0).toFixed(2));
      assert.equal(afterAll.stateName, 'Ready', 'Run 2: completing final subtask must move release to Ready natively');
    } else {
      // Run 3: interleaved partial state -> final flip.
      await driver.setIssueState(sub1, 'Done');
      await driver.setIssueState(blocker, 'Done');
      const partial = await driver.readIssue(relId);
      assert.equal(partial.stateName, 'In Review', 'Run 3: partial completion must stay In Review');

      const t0 = performance.now();
      await driver.setIssueState(sub2, 'Done');
      const done = await driver.readIssue(relId);
      transitionMs = Number((performance.now() - t0).toFixed(2));
      assert.equal(done.stateName, 'Ready', 'Run 3: final flip must move release to Ready natively');
    }

    assert.ok(transitionMs < 10000, `Run ${i + 1}: native transition exceeded 10s (${transitionMs}ms)`);
    runs.push({
      run: i + 1,
      projectShortName: provisioned.projectShortName,
      releaseIssueId: relId,
      incompleteStayedInReview: true,
      finalState: 'Ready',
      nativeTransitionMs: transitionMs,
      requirementErrors: provisioned.appInstall.requirementErrors
    });
  }
  return runs;
}

async function main() {
  const rawTrello = JSON.parse(
    fs.readFileSync(path.join(rootDir, 'fixtures/trello-release-board.json'), 'utf8')
  );
  const board = parseTrelloExport(rawTrello);
  const ruleSpec = buildUserRuleSpec(board, { requireLinkedBlockerClosed: true });
  const compiled = compileYouTrackWorkflow(ruleSpec);
  const commitPayload = toDesignatedCommitPayload(board, ruleSpec);

  const vmCheck = runLocalWorkflowVmCheck(compiled);

  const liveUrl = process.env.YOUTRACK_URL || '';
  const liveToken = process.env.YOUTRACK_TOKEN || '';
  const driver = new YouTrackLiveDriver({ baseUrl: liveUrl, token: liveToken });

  const report = {
    spike: 'youtrack-native-workflow',
    timestamp: new Date().toISOString(),
    compiledWorkflow: {
      workflowName: compiled.workflowName,
      ruleFilename: compiled.ruleFilename,
      zipByteLength: compiled.zipByteLength,
      sha256: compiled.sha256
    },
    localScriptingApiVmCheck: vmCheck,
    liveYouTrackCheck: {
      status: 'BLOCKED',
      verified: false,
      blockers: []
    }
  };

  if (!driver.configured) {
    report.liveYouTrackCheck.blockers = [
      'Missing YOUTRACK_URL and YOUTRACK_TOKEN environment variables for a live JetBrains YouTrack instance.'
    ];
  } else {
    const me = await driver.verifyConnectivity();
    if (!me.ok) {
      report.liveYouTrackCheck.status = 'FAIL';
      report.liveYouTrackCheck.blockers = [`YouTrack connectivity failed with HTTP ${me.status}.`];
    } else {
      const runs = await runLiveThreeRepeatProof(driver, commitPayload, compiled);
      report.liveYouTrackCheck = {
        status: 'PASS',
        verified: true,
        youtrackUrl: driver.baseUrl,
        uploadAndAttachMechanism: 'official @jetbrains/youtrack-apps-tools (youtrack-app app validate, upload, attach, enable)',
        repeatedRuns: runs
      };
    }
  }

  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
