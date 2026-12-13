import crypto from 'node:crypto';
import http from 'node:http';
import { setCorsHeaders, sendJson, sendHtml, readJsonBody } from '../../packages/contract/http-utils.mjs';
import { compileOnChangeRuleInVm } from '../../drivers/youtrack-live.mjs';
import { renderBoundedYouTrackProofPage } from '../../peers/youtrack-peer/proof-view.mjs';

function serializeWorkspace(ws, origin) {
  const issues = [...ws.issues.values()].map((issue) => ({
    id: issue.id,
    sourceCardId: issue.sourceCardId,
    kind: issue.kind,
    summary: issue.summary,
    state: issue.fields.State.name,
    assignee: issue.fields.Assignee?.login || null,
    labels: issue.labels,
    tags: issue.tags.map((t) => t.name),
    subtaskIds: issue.links['parent for'].map((x) => x.id),
    parentIds: issue.links['subtask of'].map((x) => x.id),
    dependsOnIds: issue.links['depends on'].map((x) => x.id),
    requiredForIds: issue.links['is required for'].map((x) => x.id)
  }));

  const releaseIssue = issues.find((i) => i.tags.includes('portage-release-gate')) || null;
  const subtasks = issues.filter((i) => i.kind === 'subtask');
  const blockers = releaseIssue
    ? issues.filter((i) => releaseIssue.dependsOnIds.includes(i.id))
    : [];
  const unrelatedControls = issues.filter((i) => ws.unrelatedControlIds.has(i.id));
  const triageIssues = issues.filter((i) => i.kind === 'critical_bug');

  return {
    workspaceId: ws.id,
    boardName: ws.boardName,
    backendMode: 'LOCAL_SANDBOX_FIXTURE',
    backendNotice:
      'Local isolated destination server executing the compiled YouTrack Issue.onChange JS rule natively via node:vm.',
    createdAt: ws.createdAt,
    workspaceUrl: `${origin}/workspaces/${ws.id}`,
    readbackUrl: `${origin}/api/workspaces/${ws.id}/readback`,
    workflow: {
      workflowName: ws.workflowName,
      sha256: ws.workflowSha256,
      requireLinkedBlockerClosed: ws.requireLinkedBlockerClosed,
      enableRegressionGuard: ws.enableRegressionGuard,
      enableCriticalBugTriage: ws.enableCriticalBugTriage,
      mappedTriageLogin: ws.mappedTriageLogin,
      targetState: ws.targetState,
      ruleExecutions: ws.ruleExecutions
    },
    counts: {
      totalIssues: issues.length,
      importedCards: issues.filter((i) => i.kind === 'release_card' || i.kind === 'card').length,
      translatedSubtasks: subtasks.length,
      subtaskLinks: subtasks.length,
      dependencyLinks: blockers.length
    },
    releaseCard: releaseIssue
      ? {
          id: releaseIssue.id,
          summary: releaseIssue.summary,
          state: releaseIssue.state,
          tags: releaseIssue.tags,
          subtaskStates: subtasks.map((s) => ({ id: s.id, summary: s.summary, state: s.state })),
          blockerStates: blockers.map((b) => ({ id: b.id, summary: b.summary, state: b.state })),
          unrelatedStates: unrelatedControls.map((u) => ({ id: u.id, summary: u.summary, state: u.state }))
        }
      : null,
    triageIssues: triageIssues.map((t) => ({
      id: t.id,
      summary: t.summary,
      state: t.state,
      tags: t.tags,
      assignee: t.assignee,
      initialAssignee: t.labels.includes('pre-owned') ? 'existing-owner' : null
    })),
    issues
  };
}

function renderWorkspacePage(ws, origin) {
  return renderBoundedYouTrackProofPage({ initialSnapshot: serializeWorkspace(ws, origin) });
}

export function createReferenceDestinationServer({
  port = Number(process.env.REFERENCE_DEST_PORT || 4103)
} = {}) {
  const workspaces = new Map();

  function createWorkspaceFromImport(payload) {
    const wsId = `ws_${crypto.randomBytes(5).toString('hex')}`;
    const validUsers = new Map([
      ['portage-triage', { id: 'u_triage', login: 'portage-triage', name: 'Portage Triage On-Call' }],
      ['existing-owner', { id: 'u_existing', login: 'existing-owner', name: 'Existing Engineer' }]
    ]);
    const mappedTriageLogin = payload.workflow?.mappedTriageLogin || null;
    if (mappedTriageLogin && !validUsers.has(mappedTriageLogin)) {
      validUsers.set(mappedTriageLogin, { id: `u_${mappedTriageLogin}`, login: mappedTriageLogin, name: mappedTriageLogin });
    }

    const compiledRule = compileOnChangeRuleInVm(payload.workflow.ruleSource, {
      resolveUser: (login) => validUsers.get(login) || null
    });
    const issues = new Map();
    const cardIdToIssue = new Map();
    let seq = 1;

    function addIssue({ sourceCardId, kind, summary, stateName, labels = [], tags = [], assigneeLogin = null }) {
      const id = `YT-${seq}`;
      seq += 1;
      const issue = {
        id,
        sourceCardId,
        kind,
        summary,
        labels: [...labels],
        tags: tags.map((name) => ({ name })),
        fields: {
          State: { name: stateName },
          Assignee: assigneeLogin ? (validUsers.get(assigneeLogin) || { login: assigneeLogin }) : null
        },
        links: {
          'parent for': [],
          'subtask of': [],
          'depends on': [],
          'is required for': []
        },
        _changed: new Set(),
        becomesReported: false,
        isChanged(field) {
          return this._changed.has(field);
        },
        addTag(name) {
          if (!this.tags.some((t) => t.name === name)) {
            this.tags.push({ name });
          }
        },
        removeTag(name) {
          this.tags = this.tags.filter((t) => t.name !== name);
        }
      };
      issue.tags.added = { isNotEmpty: () => false };
      issues.set(id, issue);
      return issue;
    }

    for (const card of payload.cards) {
      const isTarget = card.id === payload.ruleSpec.targetCardId;
      const issue = addIssue({
        sourceCardId: card.id,
        kind: isTarget ? 'release_card' : 'card',
        summary: card.name,
        stateName: card.listName,
        labels: card.labels || [],
        tags: isTarget ? ['portage-release-gate'] : []
      });
      cardIdToIssue.set(card.id, issue);

      for (const checklist of card.checklists || []) {
        for (const item of checklist.items || []) {
          const sub = addIssue({
            sourceCardId: item.id,
            kind: 'subtask',
            summary: item.name,
            stateName: item.complete ? 'Done' : 'In Progress',
            labels: ['review-item']
          });
          issue.links['parent for'].push(sub);
          sub.links['subtask of'].push(issue);
        }
      }
    }

    const blockerIds = new Set();
    for (const card of payload.cards) {
      const fromIssue = cardIdToIssue.get(card.id);
      if (!fromIssue) continue;
      for (const link of card.links || []) {
        const toIssue = cardIdToIssue.get(link.targetCardId);
        if (toIssue) {
          fromIssue.links['depends on'].push(toIssue);
          toIssue.links['is required for'].push(fromIssue);
          blockerIds.add(toIssue.id);
        }
      }
    }

    const unrelatedControlIds = new Set();
    const firstDoneUnrelated = [...issues.values()].find(
      (i) => i.kind === 'card' && !blockerIds.has(i.id) && i.fields.State.name === 'Done'
    );
    if (firstDoneUnrelated) {
      unrelatedControlIds.add(firstDoneUnrelated.id);
    }

    const ws = {
      id: wsId,
      boardName: payload.boardName,
      createdAt: new Date().toISOString(),
      workflowName: payload.workflow.workflowName,
      workflowSha256: payload.workflow.sha256,
      requireLinkedBlockerClosed: Boolean(payload.ruleSpec.requireLinkedBlockerClosed),
      enableRegressionGuard: Boolean(payload.ruleSpec.regressionGuard?.enabled),
      enableCriticalBugTriage: Boolean(payload.ruleSpec.criticalBugTriage?.enabled),
      triageLabels: payload.ruleSpec.criticalBugTriage?.triggerLabels || ['bug', 'p1'],
      mappedTriageLogin,
      targetState: payload.ruleSpec.targetListName || 'Ready',
      reviewState: payload.ruleSpec.reviewListName || 'In Review',
      compiledRule,
      issues,
      addIssue,
      unrelatedControlIds,
      ruleExecutions: []
    };
    workspaces.set(wsId, ws);
    return ws;
  }

  function runRuleForIssue(ws, issue, { stateChanged = false, becomesReported = false, tagsAdded = false } = {}) {
    const started = performance.now();
    issue._changed = new Set(stateChanged ? ['State'] : []);
    issue.becomesReported = becomesReported;
    issue.tags.added = { isNotEmpty: () => tagsAdded };

    const beforeStates = new Map([...ws.issues.values()].map((i) => [i.id, i.fields.State.name]));
    const beforeAssignee = issue.fields.Assignee?.login || null;

    const ctx = {
      issue,
      State: {
        Ready: { name: ws.targetState },
        InReview: { name: ws.reviewState },
        Done: { name: 'Done' }
      }
    };
    if (ws.compiledRule.guard(ctx)) {
      ws.compiledRule.action(ctx);
    }
    issue._changed = new Set();
    issue.becomesReported = false;
    issue.tags.added = { isNotEmpty: () => false };

    const transitioned = [];
    for (const candidate of ws.issues.values()) {
      const before = beforeStates.get(candidate.id);
      const after = candidate.fields.State.name;
      if (candidate.id !== issue.id && before !== after) {
        transitioned.push({ issueId: candidate.id, from: before, to: after });
      }
    }
    const afterAssignee = issue.fields.Assignee?.login || null;
    const durationMs = Number((performance.now() - started).toFixed(3));
    return { transitioned, durationMs, assigneeChanged: beforeAssignee !== afterAssignee, afterAssignee };
  }

  function mutateIssueState(ws, issueId, nextState) {
    const issue = ws.issues.get(issueId);
    if (!issue) return null;

    const prevState = issue.fields.State.name;
    issue.fields.State = { name: nextState };
    const { transitioned, durationMs } = runRuleForIssue(ws, issue, { stateChanged: prevState !== nextState });

    ws.ruleExecutions.push({
      triggeredByIssueId: issue.id,
      fromState: prevState,
      toState: nextState,
      nativeTransitions: transitioned,
      durationMs,
      timestamp: new Date().toISOString()
    });
    return { issue, transitioned, durationMs };
  }

  const server = http.createServer(async (req, res) => {
    setCorsHeaders(res);
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const host = req.headers.host || `127.0.0.1:${port}`;
    const origin = `http://${host}`;
    const url = new URL(req.url || '/', origin);

    if (req.method === 'GET' && url.pathname === '/health') {
      sendJson(res, 200, { ok: true, service: 'reference-destination', backendMode: 'LOCAL_SANDBOX_FIXTURE' });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/workspaces') {
      try {
        const body = await readJsonBody(req);
        if (!body.workflow?.ruleSource || !Array.isArray(body.cards)) {
          sendJson(res, 400, { error: 'Workspace creation requires cards[] and workflow.ruleSource.' });
          return;
        }
        const ws = createWorkspaceFromImport(body);
        sendJson(res, 201, serializeWorkspace(ws, origin));
      } catch (err) {
        sendJson(res, err.statusCode || 400, { error: err.message });
      }
      return;
    }

    const readbackMatch = url.pathname.match(/^\/api\/workspaces\/([^/]+)\/readback$/);
    if (req.method === 'GET' && readbackMatch) {
      const ws = workspaces.get(readbackMatch[1]);
      if (!ws) {
        sendJson(res, 404, { error: 'Workspace not found.' });
        return;
      }
      sendJson(res, 200, serializeWorkspace(ws, origin));
      return;
    }

    const shipMatch = url.pathname.match(/^\/api\/workspaces\/([^/]+)\/ship$/);
    if (req.method === 'POST' && shipMatch) {
      const ws = workspaces.get(shipMatch[1]);
      if (!ws) {
        sendJson(res, 404, { error: 'Workspace not found.' });
        return;
      }
      const release = [...ws.issues.values()].find((i) => i.tags.some((t) => t.name === 'portage-release-gate'));
      if (!release) {
        sendJson(res, 404, { error: 'Release issue not found.' });
        return;
      }
      if (release.fields.State.name !== ws.targetState) {
        sendJson(res, 409, { error: `Release must reach ${ws.targetState} natively before marking shipped Done.` });
        return;
      }
      const result = mutateIssueState(ws, release.id, 'Done');
      sendJson(res, 200, { ok: true, durationMs: result.durationMs, snapshot: serializeWorkspace(ws, origin) });
      return;
    }

    const triageMatch = url.pathname.match(/^\/api\/workspaces\/([^/]+)\/triage$/);
    if (req.method === 'POST' && triageMatch) {
      const ws = workspaces.get(triageMatch[1]);
      if (!ws) {
        sendJson(res, 404, { error: 'Workspace not found.' });
        return;
      }
      try {
        const body = await readJsonBody(req);
        const mode = String(body.mode || 'unowned');
        if (mode === 'replay') {
          const targetId = String(body.issueId || '');
          const existing = ws.issues.get(targetId);
          if (!existing || existing.kind !== 'critical_bug') {
            sendJson(res, 404, { error: 'Critical bug issue not found for replay.' });
            return;
          }
          const resRun = runRuleForIssue(ws, existing, { tagsAdded: true });
          ws.ruleExecutions.push({
            triggeredByIssueId: existing.id,
            fromState: 'replay',
            toState: existing.fields.Assignee?.login ? `Assignee=${existing.fields.Assignee.login}` : 'unassigned',
            nativeTransitions: [],
            durationMs: resRun.durationMs,
            timestamp: new Date().toISOString()
          });
          sendJson(res, 200, { ok: true, issueId: existing.id, assignee: resRun.afterAssignee, snapshot: serializeWorkspace(ws, origin) });
          return;
        }
        const preOwned = mode === 'owned';
        const bugIssue = ws.addIssue({
          sourceCardId: `synth_bug_${Date.now()}`,
          kind: 'critical_bug',
          summary: preOwned
            ? 'Payment retry timeout on SEPA debit (already owned)'
            : 'Checkout 500 on EUR webhook retry (unowned)',
          stateName: 'In Progress',
          labels: preOwned ? ['bug', 'p1', 'pre-owned'] : ['bug', 'p1'],
          tags: [...ws.triageLabels],
          assigneeLogin: preOwned ? 'existing-owner' : null
        });
        const resRun = runRuleForIssue(ws, bugIssue, { becomesReported: true, tagsAdded: true });
        ws.ruleExecutions.push({
          triggeredByIssueId: bugIssue.id,
          fromState: preOwned ? 'owned(existing-owner)' : 'unowned',
          toState: bugIssue.fields.Assignee?.login ? `Assignee=${bugIssue.fields.Assignee.login}` : 'unassigned',
          nativeTransitions: [],
          durationMs: resRun.durationMs,
          timestamp: new Date().toISOString()
        });
        sendJson(res, 200, {
          ok: true,
          issueId: bugIssue.id,
          assignee: resRun.afterAssignee,
          durationMs: resRun.durationMs,
          snapshot: serializeWorkspace(ws, origin)
        });
      } catch (err) {
        sendJson(res, err.statusCode || 400, { error: err.message });
      }
      return;
    }

    const issuePatchMatch = url.pathname.match(/^\/api\/workspaces\/([^/]+)\/issues\/([^/]+)$/);
    if (req.method === 'PATCH' && issuePatchMatch) {
      const ws = workspaces.get(issuePatchMatch[1]);
      if (!ws) {
        sendJson(res, 404, { error: 'Workspace not found.' });
        return;
      }
      try {
        const body = await readJsonBody(req);
        if (!body.state || typeof body.state !== 'string') {
          sendJson(res, 400, { error: 'PATCH issue requires string state.' });
          return;
        }
        const target = ws.issues.get(issuePatchMatch[2]);
        if (!target) {
          sendJson(res, 404, { error: 'Issue not found.' });
          return;
        }
        if (target.kind === 'release_card') {
          sendJson(res, 403, { error: 'Direct mutation of the release card is forbidden. Only the destination workflow can move it to Ready.' });
          return;
        }
        const result = mutateIssueState(ws, issuePatchMatch[2], body.state);
        sendJson(res, 200, {
          ok: true,
          transitioned: result.transitioned,
          durationMs: result.durationMs,
          snapshot: serializeWorkspace(ws, origin)
        });
      } catch (err) {
        sendJson(res, err.statusCode || 400, { error: err.message });
      }
      return;
    }

    const pageMatch = url.pathname.match(/^\/workspaces\/([^/]+)$/);
    if (req.method === 'GET' && pageMatch) {
      const ws = workspaces.get(pageMatch[1]);
      if (!ws) {
        sendHtml(res, 404, '<h1>Workspace not found</h1>');
        return;
      }
      sendHtml(res, 200, renderWorkspacePage(ws, origin));
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  });

  return server;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.REFERENCE_DEST_PORT || 4103);
  const server = createReferenceDestinationServer({ port });
  server.listen(port, '127.0.0.1', () => {
    console.log(`Reference Destination (LOCAL_SANDBOX_FIXTURE) listening at http://127.0.0.1:${port}`);
  });
}
