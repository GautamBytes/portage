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

  return {
    workspaceId: ws.id,
    boardName: ws.boardName,
    backendMode: 'LOCAL_SANDBOX_FIXTURE',
    backendNotice:
      'Local isolated destination server executing the compiled YouTrack Issue.onChange JS rule natively via node:vm (live JetBrains YouTrack credentials pending).',
    createdAt: ws.createdAt,
    workspaceUrl: `${origin}/workspaces/${ws.id}`,
    readbackUrl: `${origin}/api/workspaces/${ws.id}/readback`,
    workflow: {
      workflowName: ws.workflowName,
      sha256: ws.workflowSha256,
      requireLinkedBlockerClosed: ws.requireLinkedBlockerClosed,
      targetState: ws.targetState,
      ruleExecutions: ws.ruleExecutions
    },
    counts: {
      totalIssues: issues.length,
      importedCards: issues.filter((i) => i.kind !== 'subtask').length,
      translatedSubtasks: subtasks.length,
      subtaskLinks: subtasks.length,
      dependencyLinks: blockers.length
    },
    releaseCard: releaseIssue
      ? {
          id: releaseIssue.id,
          summary: releaseIssue.summary,
          state: releaseIssue.state,
          subtaskStates: subtasks.map((s) => ({ id: s.id, summary: s.summary, state: s.state })),
          blockerStates: blockers.map((b) => ({ id: b.id, summary: b.summary, state: b.state }))
        }
      : null,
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
    const compiledRule = compileOnChangeRuleInVm(payload.workflow.ruleSource);
    const issues = new Map();
    const cardIdToIssue = new Map();
    let seq = 1;

    function addIssue({ sourceCardId, kind, summary, stateName, labels = [], tags = [] }) {
      const id = `YT-${seq}`;
      seq += 1;
      const issue = {
        id,
        sourceCardId,
        kind,
        summary,
        labels: [...labels],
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

    for (const card of payload.cards) {
      const fromIssue = cardIdToIssue.get(card.id);
      if (!fromIssue) continue;
      for (const link of card.links || []) {
        const toIssue = cardIdToIssue.get(link.targetCardId);
        if (toIssue) {
          fromIssue.links['depends on'].push(toIssue);
          toIssue.links['is required for'].push(fromIssue);
        }
      }
    }

    const ws = {
      id: wsId,
      boardName: payload.boardName,
      createdAt: new Date().toISOString(),
      workflowName: payload.workflow.workflowName,
      workflowSha256: payload.workflow.sha256,
      requireLinkedBlockerClosed: Boolean(payload.ruleSpec.requireLinkedBlockerClosed),
      targetState: payload.ruleSpec.targetListName || 'Ready',
      compiledRule,
      issues,
      ruleExecutions: []
    };
    workspaces.set(wsId, ws);
    return ws;
  }

  function mutateIssueState(ws, issueId, nextState) {
    const issue = ws.issues.get(issueId);
    if (!issue) return null;

    const started = performance.now();
    const prevState = issue.fields.State.name;
    issue.fields.State = { name: nextState };
    issue._changed = new Set(prevState !== nextState ? ['State'] : []);

    const beforeStates = new Map([...ws.issues.values()].map((i) => [i.id, i.fields.State.name]));

    const ctx = {
      issue,
      State: {
        Ready: { name: ws.targetState },
        Done: { name: 'Done' }
      }
    };
    if (ws.compiledRule.guard(ctx)) {
      ws.compiledRule.action(ctx);
    }
    issue._changed = new Set();

    const transitioned = [];
    for (const candidate of ws.issues.values()) {
      const before = beforeStates.get(candidate.id);
      const after = candidate.fields.State.name;
      if (candidate.id !== issue.id && before !== after) {
        transitioned.push({ issueId: candidate.id, from: before, to: after });
      }
    }

    const durationMs = Number((performance.now() - started).toFixed(3));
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
        const result = mutateIssueState(ws, issuePatchMatch[2], body.state);
        if (!result) {
          sendJson(res, 404, { error: 'Issue not found.' });
          return;
        }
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
