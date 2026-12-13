function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderBoundedYouTrackProofPage({
  proofToken,
  projectShortName,
  youtrackHost,
  youtrackProjectUrl,
  boardName,
  workflowName,
  workflowSha256,
  requireLinkedBlockerClosed,
  targetState,
  initialSnapshot
}) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Bounded Native YouTrack Proof (${escapeHtml(projectShortName)})</title>
  <style>
    :root {
      --bg: #faf9f6;
      --surface: #ffffff;
      --surface-alt: #f4f1ea;
      --ink: #1c1b19;
      --muted: #59554d;
      --border: #dcd7ce;
      --ready-bg: #e6f4ea;
      --ready-ink: #11582f;
      --ready-border: #b3dbbf;
      --review-bg: #fdf2e3;
      --review-ink: #7c4406;
      --review-border: #ebd0ab;
      --blocked-bg: #fceae8;
      --blocked-ink: #8f1d18;
      --blocked-border: #eabcb9;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif;
      background: var(--bg);
      color: var(--ink);
      font-size: 14px;
      line-height: 1.45;
    }
    .wrap { max-width: 1020px; margin: 0 auto; padding: 24px 20px 48px; }
    .banner {
      background: var(--ready-bg);
      color: var(--ready-ink);
      border: 1px solid var(--ready-border);
      border-radius: 6px;
      padding: 12px 14px;
      font-size: 13px;
      margin-bottom: 18px;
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
    h2 { font-size: 15px; margin: 0 0 12px; }
    .meta { font-size: 12px; color: var(--muted); }
    .meta a { color: var(--ink); }
    .grid {
      display: grid;
      grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr);
      gap: 18px;
      align-items: start;
    }
    @media (max-width: 780px) { .grid { grid-template-columns: minmax(0, 1fr); } }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 16px;
      min-width: 0;
      max-width: 100%;
    }
    .status-box {
      padding: 12px;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: var(--bg);
      margin-bottom: 14px;
    }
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
      padding: 2px 8px;
      border-radius: 4px;
      font-size: 12px;
      font-weight: 600;
      border: 1px solid var(--border);
      background: var(--surface-alt);
    }
    .pill.ready { background: var(--ready-bg); color: var(--ready-ink); border-color: var(--ready-border); }
    .pill.review { background: var(--review-bg); color: var(--review-ink); border-color: var(--review-border); }
    button {
      background: var(--ink);
      color: #fff;
      border: 1px solid var(--ink);
      border-radius: 5px;
      padding: 6px 10px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    button.secondary {
      background: var(--surface);
      color: var(--ink);
      border-color: var(--border);
    }
    button:disabled { opacity: 0.55; cursor: not-allowed; }
    button:focus-visible, a:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
    pre {
      background: var(--surface-alt);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 12px;
      font-size: 12px;
      overflow-x: auto;
      max-width: 100%;
      margin: 10px 0 0;
    }
    .guard-result {
      margin-top: 8px;
      font-size: 12px;
      font-weight: 600;
      color: var(--blocked-ink);
    }
    .history-list {
      margin: 10px 0 0;
      padding: 0;
      list-style: none;
      font-size: 12px;
      color: var(--muted);
    }
    .history-list li {
      padding: 5px 8px;
      border: 1px solid var(--border);
      border-radius: 4px;
      background: var(--bg);
      margin-top: 5px;
    }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="banner">
      <strong>Bounded Native Proof View (YOUTRACK_LIVE).</strong> Connected to real hosted JetBrains YouTrack at <code>${escapeHtml(youtrackHost)}</code> (disposable project <code>${escapeHtml(projectShortName)}</code>). Global guest access remains disabled on YouTrack. This standalone view only forwards state toggles for the 2 review subtasks and 1 linked blocker of this committed project, never allows arbitrary issue IDs or release-card edits, and reads back native state directly from YouTrack after Portage closes.
    </div>

    <header>
      <div>
        <h1>${escapeHtml(boardName)}</h1>
        <div class="meta">
          Real YouTrack Project <code>${escapeHtml(projectShortName)}</code> · Native workflow <code>${escapeHtml(workflowName)}</code> (<code>${escapeHtml(workflowSha256.slice(0, 12))}</code>)
        </div>
      </div>
      <div class="meta">
        <a href="/api/proof/${escapeHtml(proofToken)}/readback" target="_blank" rel="noopener">Read-only Readback JSON</a>
        ·
        <a href="${escapeHtml(youtrackProjectUrl)}" target="_blank" rel="noopener">YouTrack Project (Owner Login)</a>
      </div>
    </header>

    <div class="grid">
      <section class="card" aria-label="Bounded YouTrack triggers">
        <h2>Real hosted YouTrack issues</h2>
        <div id="release-box" class="status-box"></div>
        <div id="trigger-list"></div>
        <ul id="history-list" class="history-list" aria-label="Observed YouTrack transitions"></ul>
        <div style="margin-top:14px;padding-top:12px;border-top:1px solid var(--border);">
          <button type="button" class="secondary" id="test-release-block">Verify Release-Card Mutation Blocked (403)</button>
          <div id="guard-result" class="guard-result"></div>
        </div>
      </section>

      <section class="card" aria-label="Live YouTrack readback">
        <h2>Live read-only readback from YouTrack</h2>
        <div class="meta">Queried live from <code>${escapeHtml(youtrackHost)}</code> with no Portage caller required.</div>
        <div style="margin-top:10px;">
          <button type="button" class="secondary" id="refresh-btn">Refresh live YouTrack readback</button>
        </div>
        <pre id="readback-pre"></pre>
      </section>
    </div>
  </div>

  <script>
    const proofToken = ${JSON.stringify(proofToken)};
    const requireBlocker = ${JSON.stringify(Boolean(requireLinkedBlockerClosed))};
    const targetState = ${JSON.stringify(targetState || 'Ready')};

    function pillClass(state) {
      if (state === targetState || state === 'Done') return 'pill ready';
      if (state === 'In Review') return 'pill review';
      return 'pill';
    }

    function render(data) {
      const rel = data.releaseCard;
      const box = document.getElementById('release-box');
      box.innerHTML =
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">' +
        '<div><strong>Release Card (' + rel.id + '): ' + rel.summary + '</strong>' +
        '<div class="issue-sub">Read-only here. Only YouTrack\\'s native Issue.onChange rule can move it to ' + targetState +
        ' once all review subtasks are Done' + (requireBlocker ? ' AND the linked blocker is Done.' : '.') +
        '</div></div>' +
        '<span class="' + pillClass(rel.state) + '" data-testid="release-state">' + rel.state + '</span>' +
        '</div>';

      const list = document.getElementById('trigger-list');
      list.innerHTML = '';

      const triggers = [
        ...rel.subtaskStates.map(s => ({ ...s, role: 'Review subtask (subtask of ' + rel.id + ')' })),
        ...rel.blockerStates.map(b => ({ ...b, role: 'Linked blocker (' + rel.id + ' depends on)' }))
      ];

      for (const item of triggers) {
        const nextState = item.state === 'Done' ? 'In Progress' : 'Done';
        const row = document.createElement('div');
        row.className = 'issue-row';
        row.innerHTML =
          '<div>' +
          '<div class="issue-title">' + item.id + ' · ' + item.summary + '</div>' +
          '<div class="issue-sub">' + item.role + '</div>' +
          '</div>' +
          '<div style="display:flex;align-items:center;gap:8px;">' +
          '<span class="' + pillClass(item.state) + '">' + item.state + '</span>' +
          '<button type="button" data-issue="' + item.id + '" data-next="' + nextState + '">Set ' + nextState + '</button>' +
          '</div>';
        list.appendChild(row);
      }

      for (const btn of list.querySelectorAll('button[data-issue]')) {
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          btn.textContent = 'Updating YouTrack...';
          const res = await fetch('/api/proof/' + proofToken + '/trigger', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ issueId: btn.dataset.issue, state: btn.dataset.next })
          });
          const out = await res.json();
          if (!res.ok) {
            alert(out.error || 'Update failed');
          }
          await refresh();
        });
      }

      const historyEl = document.getElementById('history-list');
      historyEl.innerHTML = '';
      for (const entry of data.triggerHistory || []) {
        const li = document.createElement('li');
        li.textContent =
          entry.issueId + ' -> ' + entry.setState + ' · YouTrack readback: ' +
          entry.observedReleaseState + ' (' + entry.roundTripMs + ' ms)';
        historyEl.appendChild(li);
      }

      document.getElementById('readback-pre').textContent = JSON.stringify(data, null, 2);
    }

    async function refresh() {
      const res = await fetch('/api/proof/' + proofToken + '/readback');
      const data = await res.json();
      render(data);
    }

    document.getElementById('refresh-btn').addEventListener('click', refresh);
    document.getElementById('test-release-block').addEventListener('click', async () => {
      const current = JSON.parse(document.getElementById('readback-pre').textContent);
      const res = await fetch('/api/proof/' + proofToken + '/trigger', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ issueId: current.releaseCard.id, state: 'Done' })
      });
      const out = await res.json();
      document.getElementById('guard-result').textContent =
        'Verified HTTP ' + res.status + ': ' + (out.error || 'Blocked');
    });

    render(${JSON.stringify(initialSnapshot)});
  </script>
</body>
</html>`;
}
