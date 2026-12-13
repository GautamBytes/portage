import crypto from 'node:crypto';
import http from 'node:http';
import { setCorsHeaders, sendJson, sendHtml, readJsonBody } from '../../packages/contract/http-utils.mjs';
import { compileOnChangeRuleInVm } from '../../drivers/youtrack-live.mjs';

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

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
  const snapshot = serializeWorkspace(ws, origin);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Destination Workspace ${escapeHtml(ws.id)} | Local YouTrack Sandbox</title>
  <style>
    :root {
      --bg: #faf9f6;
      --surface: #ffffff;
      --ink: #1c1b19;
      --muted: #5a5751;
      --border: #ddd8cf;
      --accent: #1c1b19;
      --ready-bg: #e7f5ec;
      --ready-ink: #135d34;
      --review-bg: #fef4e6;
      --review-ink: #8a4b08;
      --warn-bg: #f4f1ea;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif;
      background: var(--bg);
      color: var(--ink);
      line-height: 1.45;
    }
    .wrap { max-width: 960px; margin: 0 auto; padding: 24px 20px 48px; }
    .banner {
      background: var(--warn-bg);
      border: 1px solid var(--border);
      padding: 12px 14px;
      font-size: 13px;
      margin-bottom: 18px;
      border-radius: 6px;
    }
    header {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: baseline;
      gap: 12px;
      border-bottom: 1px solid var(--border);
      padding-bottom: 14px;
      margin-bottom: 20px;
    }
    h1 { font-size: 20px; margin: 0; }
    .meta { font-size: 13px; color: var(--muted); }
    .grid { display: grid; grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr); gap: 18px; align-items: start; }
    @media (max-width: 760px) { .grid { grid-template-columns: minmax(0, 1fr); } }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 16px;
      min-width: 0;
      max-width: 100%;
    }
    h2 { font-size: 15px; margin: 0 0 12px; }
    .issue-row {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      padding: 10px 0;
      border-top: 1px solid var(--border);
    }
    .issue-row:first-of-type { border-top: 0; }
    .issue-title { font-weight: 600; font-size: 14px; }
    .issue-sub { font-size: 12px; color: var(--muted); margin-top: 2px; }
    .pill {
      display: inline-block;
      padding: 3px 8px;
      border-radius: 4px;
      font-size: 12px;
      font-weight: 600;
      border: 1px solid var(--border);
      background: #f5f3ef;
    }
    .pill.ready { background: var(--ready-bg); color: var(--ready-ink); border-color: #b7dfc5; }
    .pill.review { background: var(--review-bg); color: var(--review-ink); border-color: #efd3ad; }
    button {
      background: var(--accent);
      color: #fff;
      border: 1px solid var(--accent);
      border-radius: 5px;
      padding: 6px 10px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    button.secondary {
      background: transparent;
      color: var(--ink);
      border-color: var(--border);
    }
    button:focus-visible { outline: 2px solid #1c1b19; outline-offset: 2px; }
    pre {
      background: #f6f4ef;
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 12px;
      font-size: 12px;
      overflow-x: auto;
      max-width: 100%;
      margin: 8px 0 0;
    }
    .status-box {
      padding: 12px;
      border-radius: 6px;
      border: 1px solid var(--border);
      margin-bottom: 14px;
    }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="banner">
      <strong>Destination Screen 3 (LOCAL_SANDBOX_FIXTURE).</strong> This separate destination server runs independently of Portage. Closing Portage does not stop the installed YouTrack <code>Issue.onChange</code> rule from firing when you toggle subtasks or the linked blocker below.
    </div>
    <header>
      <div>
        <h1>${escapeHtml(snapshot.boardName)}</h1>
        <div class="meta">Workspace <code>${escapeHtml(snapshot.workspaceId)}</code> · Native rule <code>${escapeHtml(snapshot.workflow.workflowName)}</code></div>
      </div>
      <div class="meta">
        <a href="${escapeHtml(snapshot.readbackUrl)}" target="_blank" rel="noopener">Open read-only readback JSON</a>
      </div>
    </header>

    <div class="grid">
      <section class="card" aria-label="Destination issues">
        <h2>Native destination issues &amp; triggers</h2>
        <div id="release-banner" class="status-box"></div>
        <div id="issues-list"></div>
      </section>

      <section class="card" aria-label="Independent readback">
        <h2>Independent read-only readback</h2>
        <div class="meta">Fetched directly from this destination server (no Portage caller required).</div>
        <div style="margin-top:10px;">
          <button type="button" class="secondary" id="refresh-readback">Refresh readback</button>
        </div>
        <pre id="readback-json"></pre>
      </section>
    </div>
  </div>

  <script>
    const workspaceId = ${JSON.stringify(ws.id)};

    function badgeClass(state) {
      if (state === 'Ready' || state === 'Done') return 'pill ready';
      if (state === 'In Review') return 'pill review';
      return 'pill';
    }

    function render(data) {
      const rel = data.releaseCard;
      const banner = document.getElementById('release-banner');
      if (rel) {
        banner.innerHTML =
          '<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;">' +
          '<div><strong>Release Card: ' + rel.summary + '</strong><div class="issue-sub">' +
          'Rule requires all review subtasks Done' +
          (data.workflow.requireLinkedBlockerClosed ? ' AND linked blocker Done.' : '.') +
          '</div></div>' +
          '<span class="' + badgeClass(rel.state) + '" data-testid="release-state">' + rel.state + '</span>' +
          '</div>';
      }

      const list = document.getElementById('issues-list');
      list.innerHTML = '';
      for (const issue of data.issues) {
        const row = document.createElement('div');
        row.className = 'issue-row';
        const isToggleable = issue.kind === 'subtask' || (rel && rel.blockerStates.some(b => b.id === issue.id));
        const nextState = issue.state === 'Done' ? 'In Progress' : 'Done';
        row.innerHTML =
          '<div>' +
          '<div class="issue-title">' + issue.id + ' · ' + issue.summary + '</div>' +
          '<div class="issue-sub">' + issue.kind +
          (issue.parentIds.length ? ' · subtask of ' + issue.parentIds.join(', ') : '') +
          (issue.dependsOnIds.length ? ' · depends on ' + issue.dependsOnIds.join(', ') : '') +
          '</div></div>' +
          '<div style="display:flex;align-items:center;gap:8px;">' +
          '<span class="' + badgeClass(issue.state) + '">' + issue.state + '</span>' +
          (isToggleable ? '<button type="button" data-issue="' + issue.id + '" data-next="' + nextState + '">Set ' + nextState + '</button>' : '') +
          '</div>';
        list.appendChild(row);
      }

      for (const btn of list.querySelectorAll('button[data-issue]')) {
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          await fetch('/api/workspaces/' + workspaceId + '/issues/' + btn.dataset.issue, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ state: btn.dataset.next })
          });
          await loadReadback();
        });
      }

      document.getElementById('readback-json').textContent = JSON.stringify(data, null, 2);
    }

    async function loadReadback() {
      const res = await fetch('/api/workspaces/' + workspaceId + '/readback');
      const data = await res.json();
      render(data);
    }

    document.getElementById('refresh-readback').addEventListener('click', loadReadback);
    render(${JSON.stringify(snapshot)});
  </script>
</body>
</html>`;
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
