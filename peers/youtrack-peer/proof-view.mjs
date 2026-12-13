import { readFileSync } from 'node:fs';

// The proof opens on a different origin, including after the workbench goes offline.
function asset(file, type) {
  const data = readFileSync(new URL('../../apps/workbench/public/' + file, import.meta.url));
  return 'data:' + type + ';base64,' + data.toString('base64');
}

const crew = readFileSync(new URL('../../apps/workbench/public/crew.js', import.meta.url), 'utf8');
const shell = readFileSync(new URL('../../apps/workbench/public/shell.css', import.meta.url), 'utf8');
const coast = asset('coast.svg', 'image/svg+xml');
const whale = asset('whale.svg', 'image/svg+xml');
const verifyIcon = asset('nav-verify.svg', 'image/svg+xml');
const captain = asset('captain.svg', 'image/svg+xml');
const sea = asset('sea.svg', 'image/svg+xml');
const crab = asset('crab.svg', 'image/svg+xml');
const turtle = asset('turtle.svg', 'image/svg+xml');
const logo = asset('portage.svg', 'image/svg+xml');
const titan = asset('Titan.woff2', 'font/woff2');
const nunito = asset('Nunito.woff2', 'font/woff2');

function mountProof({ initial, live, isGitHub, api }) {
  const byId = id => document.getElementById(id);
  const main = document.querySelector('main');
  const list = byId(live ? 'trigger-list' : 'issues-list');
  const readback = byId(live ? 'readback-pre' : 'readback-json');
  const guard = byId('test-release-block');
  const shipBtn = byId('ship-release-btn');
  const {
    targetState,
    requireLinkedBlockerClosed,
    enableRegressionGuard,
    enableCriticalBugTriage,
    mappedTriageLogin
  } = initial.workflow;
  if (!initial.releaseCard) {
    byId('error').textContent = 'The destination has no release card to verify.';
    document.querySelector('.grid').remove();
    return;
  }

  function element(tag, className, label) {
    const el = document.createElement(tag);
    el.className = className;
    if (label != null) el.textContent = label;
    return el;
  }

  function issueRow(issue, role, canEdit, kind = 'task') {
    const done = issue.state === 'Done';
    const row = element('div', 'issue-row' + (done ? ' complete' : ''), '');
    const marker = element('span', 'marker ' + kind, '');
    marker.append(byId(done ? 'done-symbol' : kind + '-symbol').content.cloneNode(true));
    const summary = element('div', 'summary', '');
    summary.append(element('div', 'meta', role + ' · ' + issue.id), element('strong', 'issue-title', issue.summary));
    const controls = element('div', 'controls', '');
    controls.append(element('span', 'pill', issue.state));
    if (canEdit) {
      const button = element('button', done ? 'secondary' : 'primary', done ? 'Reopen' : 'Mark done');
      button.type = 'button';
      button.dataset.issue = issue.id;
      button.dataset.next = done ? 'In Progress' : 'Done';
      button.setAttribute('aria-label', button.textContent + ' · ' + issue.summary);
      controls.append(button);
    }
    row.append(marker, summary, controls);
    return row;
  }

  function renderTriage(data) {
    const card = byId('triage-card');
    if (!card) return;
    if (!enableCriticalBugTriage) {
      card.hidden = true;
      return;
    }
    card.hidden = false;
    const targetNote = byId('triage-mapping-note');
    if (targetNote) {
      targetNote.textContent = mappedTriageLogin
        ? 'Mapped valid owner: ' + mappedTriageLogin + ' (existing owners preserved).'
        : 'Fail closed: no mapped owner configured.';
    }
    const triageList = byId('triage-list');
    const items = data.triageIssues || [];
    if (!items.length) {
      triageList.replaceChildren(element('p', 'muted pad-note', 'File an unowned or already-owned critical bug to verify native triage.'));
      return;
    }
    triageList.replaceChildren(...items.map(bug => {
      const autoTriaged = (bug.tags || []).includes('triage:assigned');
      const row = element('div', 'issue-row' + (bug.assignee ? ' complete' : ''), '');
      const marker = element('span', 'marker ' + (autoTriaged ? 'task' : 'blocker'), '');
      marker.append(byId(bug.assignee ? 'done-symbol' : 'blocker-symbol').content.cloneNode(true));
      const summary = element('div', 'summary', '');
      const metaParts = ['Critical bug · ' + bug.id];
      if (bug.initialAssignee) metaParts.push('Pre-owned (' + bug.initialAssignee + ')');
      else metaParts.push('Started unowned');
      summary.append(element('div', 'meta', metaParts.join(' · ')), element('strong', 'issue-title', bug.summary));
      const ownerLine = element('div', 'meta', 'Assignee: ' + (bug.assignee || 'Unassigned') + (autoTriaged ? ' · triage:assigned' : ' · existing owner preserved'));
      summary.append(ownerLine);
      const controls = element('div', 'controls', '');
      const replayBtn = element('button', 'secondary', 'Replay');
      replayBtn.type = 'button';
      replayBtn.dataset.triageMode = 'replay';
      replayBtn.dataset.triageIssue = bug.id;
      replayBtn.setAttribute('aria-label', 'Replay triage event · ' + bug.id);
      controls.append(replayBtn);
      row.append(marker, summary, controls);
      return row;
    }));
  }

  function render(data) {
    readback.textContent = JSON.stringify(data, null, 2);
    const release = data.releaseCard;
    const linkedIds = (!live && Array.isArray(data.issues))
      ? new Set((data.issues.find(issue => issue.id === release.id)?.subtaskIds) || [])
      : null;
    const subtasks = release.subtaskStates.filter(task => !linkedIds || linkedIds.has(task.id));
    const blockers = release.blockerStates || [];
    const unrelated = release.unrelatedStates || [];
    const conditions = requireLinkedBlockerClosed ? subtasks.concat(blockers) : subtasks;
    const completed = conditions.filter(item => item.state === 'Done').length;
    byId('progress').max = Math.max(conditions.length, 1);
    byId('progress').value = completed;
    byId('tally').textContent = completed + ' of ' + conditions.length + ' complete';

    const shippedDone = release.state === 'Done';
    const ready = release.state === targetState || shippedDone;
    const hasRisk = (release.tags || []).includes('regression-risk');
    const outcome = byId('outcome');
    outcome.classList.toggle('celebrate', ready && outcome.dataset.ready === 'false');
    outcome.dataset.ready = ready;
    byId('state').textContent = release.state;

    const riskBadge = byId('risk-badge');
    if (riskBadge) {
      riskBadge.hidden = !hasRisk;
    }
    if (shipBtn) {
      shipBtn.hidden = !(enableRegressionGuard && release.state === targetState);
    }

    const openTasks = subtasks.filter(task => task.state !== 'Done').length;
    const waiting = [];
    if (openTasks) waiting.push(openTasks + (openTasks === 1 ? ' review task' : ' review tasks'));
    if (requireLinkedBlockerClosed && blockers.some(issue => issue.state !== 'Done')) waiting.push('the linked blocker');

    if (shippedDone) {
      byId('reason').textContent = 'Shipped Done! Reopening prerequisites leaves a shipped release in Done.';
    } else if (hasRisk) {
      byId('reason').textContent = 'Regression guard triggered: a prerequisite reopened, returning this release to ' + release.state + ' with regression-risk.';
    } else if (ready) {
      byId('reason').textContent = waiting.length
        ? 'Reopening a task doesn’t undo a completed release unless Regression guard is enabled.'
        : 'All clear! The destination has moved the release to ' + targetState + (isGitHub ? ' (status:ready).' : '.');
    } else {
      byId('reason').textContent = waiting.length
        ? 'Waiting for ' + waiting.join(' and ') + '.'
        : isGitHub ? 'Conditions met. Refresh if GitHub Actions is still finishing.' : 'Conditions met. Refresh to check the release state.';
    }

    const rows = [
      ...subtasks.map(issue => issueRow(issue, 'Review task', true)),
      ...blockers.map(issue => issueRow(issue, requireLinkedBlockerClosed ? 'Linked blocker' : 'Linked blocker (optional)', true, 'blocker'))
    ];
    if (enableRegressionGuard && unrelated.length) {
      rows.push(...unrelated.map(issue => issueRow(issue, 'Unrelated card (must stay Ready)', true, 'task')));
    }
    list.replaceChildren(...rows);

    if (!live && Array.isArray(data.issues)) {
      const visible = new Set([release.id, ...subtasks.map(i => i.id), ...blockers.map(i => i.id), ...unrelated.map(i => i.id)]);
      const others = data.issues.filter(issue => !visible.has(issue.id) && issue.kind !== 'critical_bug');
      const otherWrap = byId('other-issues');
      if (otherWrap) {
        otherWrap.hidden = !others.length;
        byId('other-list').replaceChildren(...others.map(issue => issueRow(issue, issue.kind, issue.kind === 'subtask')));
      }
    }

    renderTriage(data);

    const history = (live ? data.triggerHistory : (data.triggerHistory || data.workflow.ruleExecutions)) || [];
    byId('history-list').replaceChildren(...history.slice().reverse().map(entry => {
      const result = entry.observedReleaseState ||
        entry.nativeTransitions?.find(change => change.issueId === release.id)?.to;
      const line = element('li', result === targetState || result === 'Done' ? 'arrived' : '', '');
      line.append(
        element('strong', '', (entry.issueId || entry.triggeredByIssueId) + ' → ' + (entry.setState || entry.toState)),
        element('span', 'history-state', result ? 'Release · ' + result : 'No transition')
      );
      if (entry.actionsRunUrl) {
        const link = element('a', 'log-link', 'Actions run');
        link.href = entry.actionsRunUrl;
        link.target = '_blank';
        link.rel = 'noopener';
        line.append(link);
      }
      line.append(element('span', 'duration', (entry.roundTripMs ?? entry.durationMs) + ' ms'));
      return line;
    }));
    byId('no-history').hidden = !!history.length;
  }

  async function update(button) {
    const { issue, next, triageMode, triageIssue } = button.dataset;
    const status = byId('error');
    const busyBanner = byId('busy-note');
    status.textContent = '';
    if (busyBanner && isGitHub && live) {
      busyBanner.textContent = 'Running native GitHub Actions workflow (usually 12 to 25 seconds)…';
      busyBanner.hidden = false;
    }
    main.querySelectorAll('button').forEach(control => control.disabled = true);
    button.setAttribute('aria-busy', 'true');
    try {
      if (button === shipBtn) {
        const response = await fetch(api + '/ship', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({})
        });
        if (!response.ok) throw new Error((await response.json()).error || 'Could not mark release shipped.');
      } else if (triageMode) {
        const response = await fetch(api + '/triage', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: triageMode, issueId: triageIssue || undefined })
        });
        if (!response.ok) throw new Error((await response.json()).error || 'Could not run triage fixture.');
      } else if (issue || button === guard) {
        const issueId = issue || initial.releaseCard.id;
        const useProofApi = live || initial.proofMode === 'bounded_high_entropy_trigger_proxy';
        const response = await fetch(useProofApi ? api + '/trigger' : api + '/issues/' + encodeURIComponent(issueId), {
          method: useProofApi ? 'POST' : 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(useProofApi ? { issueId, state: next || 'Done' } : { state: next })
        });
        if (button === guard) {
          const result = byId('guard-result');
          result.textContent = response.status === 403
            ? 'Verified HTTP 403 · ' + (isGitHub ? 'GitHub peer' : 'YouTrack peer') + ' rejected the direct edit.'
            : 'Unexpected HTTP ' + response.status + '. The write restriction could not be verified.';
          result.classList.toggle('error', response.status !== 403);
        } else if (!response.ok) {
          throw new Error((await response.json()).error || 'Could not update the issue.');
        }
      }
      const res = await fetch(api + '/readback', { cache: 'no-store' });
      if (!res.ok) throw new Error('Cannot refresh the release. The last known state is shown.');
      render(await res.json());
    } catch (error) {
      status.textContent = error.message;
    } finally {
      if (busyBanner) busyBanner.hidden = true;
      main.querySelectorAll('button').forEach(control => control.disabled = false);
      button.removeAttribute('aria-busy');
      if (issue) [...main.querySelectorAll('button[data-issue]')].find(b => b.dataset.issue === issue)?.focus({ preventScroll: true });
    }
  }

  byId('board').textContent = initial.boardName;
  byId('release-name').textContent = initial.releaseCard.summary;
  byId('release-key').textContent = initial.releaseCard.id;
  byId('workflow').textContent = [initial.workflow.workflowName, initial.workflow.sha256?.slice(0, 12)].filter(Boolean).join(' · ');
  byId('project').textContent = initial.projectShortName || initial.workspaceId;
  byId('target').textContent = isGitHub ? (initial.workflow.targetLabel || 'status:ready') : targetState;
  byId('requirements').textContent = requireLinkedBlockerClosed
    ? 'Complete every review task and close the linked blocker' + (isGitHub ? ' (state_reason=completed).' : '.')
    : 'Complete every review task. Linked blockers are optional.';
  if (live) {
    const hostEl = byId('host');
    if (hostEl) hostEl.textContent = initial.youtrackHost || '';
    const projectLink = byId('project-url');
    if (projectLink && initial.youtrackProjectUrl) {
      const project = new URL(initial.youtrackProjectUrl);
      if (['https:', 'http:'].includes(project.protocol)) projectLink.href = project.href;
    }
    const actionsLink = byId('actions-url');
    if (actionsLink && initial.actionsUrl) {
      const act = new URL(initial.actionsUrl);
      if (['https:', 'http:'].includes(act.protocol)) actionsLink.href = act.href;
    }
  }
  main.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (button && !button.disabled) update(button);
  });
  render(initial);
}

const icons = {
  task: 'M9 4H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-3M9 2h6v5H9zm-1 10h8m-8 5h5',
  blocker: 'M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7',
  flag: 'M5 22V4q4-3 8 0t7 0v10q-4 3-8 0t-7 0',
  check: 'M5 12l4 4L19 6',
  refresh: 'M21 12a9 9 0 1 1-3-6.7L21 8m-6 0h6V2',
  shield: 'M12 2l8 3v6q0 7-8 11Q4 18 4 11V5z M8 12l3 3 5-6',
  list: 'M3 6l2 2 3-4 M11 6h10 M3 13l2 2 3-4 M11 13h10 M4 20h2m5 0h10',
  history: 'M3 12a9 9 0 1 0 3-6.7L3 8m6 0H3V2m9 5v5l4 2',
  arrow: 'M6 18L18 6M6 6h12v12',
  lock: 'M6 10h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2Zm1 0V7a5 5 0 1 1 10 0v3m-5 4v3'
};

function icon(name) {
  return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${icons[name]}"/></svg>`;
}

export function renderBoundedYouTrackProofPage({ proofToken, initialSnapshot }) {
  const isGitHub = initialSnapshot.destinationKind === 'github' || initialSnapshot.backendMode === 'GITHUB_LIVE';
  const live = initialSnapshot.backendMode === 'YOUTRACK_LIVE' || initialSnapshot.backendMode === 'GITHUB_LIVE';
  const useProofProxy = live || Boolean(proofToken);
  const api = useProofProxy
    ? '/api/proof/' + encodeURIComponent(proofToken)
    : '/api/workspaces/' + encodeURIComponent(initialSnapshot.workspaceId);
  const input = JSON.stringify({ api, live, isGitHub, initial: initialSnapshot }).replaceAll('<', '\\u003c');
  const destination = initialSnapshot.backendMode === 'GITHUB_LIVE'
    ? 'GitHub Actions'
    : initialSnapshot.backendMode === 'YOUTRACK_LIVE'
      ? 'YouTrack Cloud'
      : isGitHub ? 'GitHub sandbox' : 'Local sandbox';
  const engineLabel = isGitHub ? 'GitHub Actions' : live ? 'YouTrack' : 'the sandbox';
  const ruleEngineNote = isGitHub ? 'Fixed GitHub Actions workflow' : 'Issue.onChange';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Verify workflow rules · Portage</title>
<link rel="icon" href="${logo}">
<style>
@font-face{font-family:Titan;src:url("${titan}") format("woff2");font-weight:400;font-display:swap}
@font-face{font-family:Nunito;src:url("${nunito}") format("woff2");font-weight:200 1000;font-display:swap}
:root{--ink:#111d46;--muted:#49567b;--blue:#2859ec;--yellow:#ffdf45;--mint:#57efcb;--pink:#ff98c9;--paper:#f2faff;--line:#c5d4ec}
*{box-sizing:border-box}
[hidden]{display:none!important}
body{margin:0;color:var(--ink);background:var(--paper);font:700 15px/1.5 Nunito,system-ui,sans-serif;overflow-wrap:anywhere}
h1,h2,p,ul{margin:0;padding:0}
h1,h2,#state{font-family:Titan,system-ui,sans-serif;font-weight:400;letter-spacing:-.025em;line-height:1.15}
h2{font-size:clamp(1.18rem,1.65vw,1.53rem)}
.intro{color:white;background:var(--blue) url("${sea}") center bottom / 100% clamp(120px,13.2vw,225px) no-repeat}
.intro .wrap{display:grid;grid-template-columns:minmax(0,1fr) 36%;align-items:center;gap:3%;padding:16px 4% 32px;max-width:1280px}
.intro .wrap>div{padding-bottom:clamp(42px,5.9vw,98px)}
.intro .captain{display:block;aspect-ratio:400/270;width:min(100%,355px);justify-self:center;align-self:end}
h1{font-size:clamp(38px,5vw,72px);letter-spacing:-.035em;line-height:1.01;-webkit-text-stroke:.075em var(--ink);paint-order:stroke fill;text-shadow:0 .075em var(--ink)}
h1 em{display:block;font-style:normal;color:var(--yellow)}
.intro p{font-size:clamp(1rem,1.3vw,1.22rem);margin-top:18px;max-width:44ch;line-height:1.35;font-weight:800;text-wrap:pretty}
main{padding:28px 0 8px}
.flex,.controls,main button,.button,.symbol,.pill,.count,.overline{display:flex;align-items:center;gap:9px}
.muted,.meta,.duration{color:var(--muted)}
.meta,.duration{font-size:13px;font-weight:800}
main button,.button{border:2px solid var(--ink);font:950 14px/1.25 Nunito,system-ui,sans-serif;cursor:pointer;background:white;color:var(--ink);padding:10px 16px;border-radius:50px;box-shadow:0 3px var(--ink);justify-content:center;text-align:center;text-decoration:none;transition:background .16s,transform .16s,box-shadow .16s}
main button:hover:enabled,.button:hover{background:#dff3ff;transform:translateY(-2px);box-shadow:0 5px var(--ink)}
main button:active:enabled,.button:active{transform:translateY(2px);box-shadow:0 1px var(--ink)}
main button:disabled{cursor:wait;opacity:.65}
main button[aria-busy]{opacity:1;background:#ffed98}
main .primary{background:var(--yellow)}
main .primary:hover:enabled{background:#ffed8d}
:focus-visible{outline:3px solid var(--blue);outline-offset:4px}
.grid{display:grid;gap:26px;grid-template-columns:minmax(0,1.28fr) minmax(0,1fr);align-items:start}
.conditions,.evidence{display:grid;gap:26px;grid-template-columns:minmax(0,1fr)}
.card{border:2.5px solid var(--ink);border-radius:25px;background:white;box-shadow:0 5px var(--ink)}
.pad,.inner{padding:22px 24px}
.pad-note{padding:18px 24px}
.inner{border-radius:22px 22px 0 0;border-bottom:2.5px solid var(--ink);background:var(--mint);padding-block:17px}
.inner h2::after{content:"";height:15px;flex:0 0 54px;margin-left:auto;border:2px solid var(--ink);background:repeating-linear-gradient(-45deg,#fff 0 7px,#ff576a 7px 14px);border-radius:24px}
.inner p{margin-top:6px;color:var(--ink)}
.symbol{justify-content:center;flex-shrink:0}
.symbol svg{width:24px;height:24px;stroke-width:2.3}
.issue-row{display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:14px;padding:19px 24px}
.issue-row+.issue-row{border-top:2px dashed var(--line)}
.issue-title{display:block;font-size:16px;letter-spacing:-.018em;font-weight:900;margin-top:3px;line-height:1.25}
.marker{display:grid;place-items:center;width:40px;height:40px;background:#a4deff;border-radius:12px;border:2px solid var(--ink);transform:rotate(-5deg);box-shadow:0 2px var(--ink)}
.marker svg{width:21px;height:21px;stroke-width:2.4}
.blocker{background:var(--pink);transform:rotate(6deg)}
.complete .marker{background:var(--mint);transform:none;border-radius:50%}
.complete .marker svg{stroke-width:3.3}
.controls{gap:13px}
.controls button{min-width:107px}
.pill{gap:6px;width:fit-content;font-size:12px;font-weight:950;background:#eaf1ff;border-radius:20px;padding:5px 10px}
.pill::before{content:"";width:7px;height:7px;border-radius:50%;background:var(--blue)}
.complete .pill{background:#cdfff0}
.complete .pill::before{background:#047456}
.risk-pill{display:inline-flex;align-items:center;gap:6px;margin-top:8px;padding:4px 11px;border-radius:99px;background:#fff0d4;border:2px solid var(--ink);color:#8f2400;font-size:12px;font-weight:950}
#outcome{--tone:#ffb7d2;--accent:#ff8a67;isolation:isolate;position:relative}
#outcome[data-ready=true]{--tone:var(--mint);--accent:#3addb6}
.status{position:relative;min-height:146px;padding:20px 41% 20px 24px;display:grid;align-content:center;justify-items:start;background:var(--tone);border-radius:22px 22px 0 0;border-bottom:2.5px solid var(--ink)}
.status .friend{position:absolute;top:4%;right:1%;width:40%;height:92%;object-fit:contain}
#outcome:not([data-ready=true]) .turtle,#outcome[data-ready=true] .crab{display:none}
.overline{font-size:12px;font-weight:1000;letter-spacing:.1em;text-transform:uppercase;gap:6px}
.overline svg{stroke-width:2.4}
#state{font-size:clamp(31px,3.35vw,48px);color:white;-webkit-text-stroke:.08em var(--ink);paint-order:stroke fill;text-shadow:0 .08em var(--ink);margin-top:6px;line-height:1.07}
#reason{margin-bottom:16px;font-size:16px;font-weight:875;line-height:1.4}
.release{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;border-top:2px dashed var(--line);padding-top:16px;margin-top:19px}
.release h2{font-size:18px}
.release .meta{gap:5px}
.release svg{width:15px}
.ship-row{margin-top:14px}
.count{justify-content:space-between;flex-wrap:wrap;font-size:14px;font-weight:900}
#tally{font-variant-numeric:tabular-nums}
progress{margin-top:7px;appearance:none;display:block;width:100%;height:18px;border:2px solid var(--ink);background:#edf3ff;accent-color:var(--accent);border-radius:16px;overflow:hidden}
progress::-webkit-progress-bar{background:transparent}
progress::-webkit-progress-value{background:repeating-linear-gradient(-50deg,#fff4 0 8px,transparent 8px 16px),var(--accent);}
progress::-moz-progress-bar{background:var(--accent)}
.guard{border-top:2px dashed var(--line);padding:16px 24px 20px;background:#f3f8ff;border-radius:0 0 22px 22px}
#guard-result{margin-top:12px;font-weight:850;color:#086c54}
#guard-result:empty{display:none}
#triage-card .inner{background:#ffe59a}
.triage-actions{display:flex;gap:10px;flex-wrap:wrap;padding:16px 24px;border-bottom:2px dashed var(--line);background:#fffbef}
#history .inner{background:#a2dfff}
.history-list{list-style:none;max-height:246px;overflow:auto;padding-inline:24px}
.history-list:not(:empty){margin-block:12px}
.history-list li{position:relative;display:flex;gap:4px 12px;align-items:center;flex-wrap:wrap;font-size:14px;padding:10px 0 10px 30px}
.history-list strong{font-weight:950}
.history-list li::before{content:"";position:absolute;top:0;bottom:0;left:11px;border-left:2px dashed #98afd0}
.history-list li:first-child::before{top:19px}
.history-list li:last-child::before{bottom:auto;height:19px}
.history-list li:only-child::before{display:none}
.history-list li::after{content:"";position:absolute;top:14px;left:5px;width:10px;height:10px;border:2px solid var(--ink);border-radius:50%;background:var(--yellow)}
.history-list .arrived::after{background:var(--mint)}
.history-state{margin-left:auto;color:var(--muted);font-weight:800}
.arrived .history-state{color:#047456;font-weight:950}
.log-link{font-size:12px;font-weight:900;color:var(--blue);text-decoration:underline}
.duration{font-variant-numeric:tabular-nums;min-width:62px;text-align:right}
#no-history{padding:22px 24px}
.error,#guard-result.error{color:#a3173e}
#error:not(:empty){padding:14px;background:#fee8ec;border:2px solid;border-radius:16px;margin-bottom:24px}
#busy-note{padding:12px 16px;background:#e4f2ff;border:2px solid var(--ink);border-radius:16px;margin-bottom:20px;font-weight:900}
details{margin-top:18px;border-top:2px dashed var(--line);padding-top:14px}
summary{cursor:pointer;font-weight:900}
pre{border-radius:12px;padding:16px;max-height:360px;overflow:auto;background:var(--ink);color:#deebff;font:12px/1.6 ui-monospace,monospace}
.actions{display:flex;gap:10px;flex-wrap:wrap;margin:18px 0 22px}
.tech .meta{margin-top:14px}
.tech .flex{flex-wrap:wrap;justify-content:space-between}
.tech .muted{margin-top:8px}
.tech .button{background:#fff0a6}
#other-issues .issue-row{padding-inline:0;grid-template-columns:auto minmax(0,1fr)}
#other-issues .controls{grid-column:2}
@media(prefers-reduced-motion:no-preference){
  progress::-webkit-progress-value{transition:width .35s ease}
  .celebrate .status .turtle{animation:leap .75s ease-out}
  .celebrate::after{content:"";pointer-events:none;position:absolute;top:12%;left:60%;width:9px;height:14px;opacity:0;box-shadow:-57px -5px var(--pink),-96px 40px var(--mint),92px 8px var(--yellow),15px -64px var(--blue),-60px -47px var(--yellow),44px -24px var(--pink),3px 19px #ff7853,-110px -55px #ff7853,65px -60px #a5e8ff;animation:celebrate 1.2s ease-out}
  @keyframes leap{40%{transform:translateY(-14px) rotate(6deg)}70%{transform:translateY(0) rotate(-4deg)}}
  @keyframes celebrate{0%{opacity:0;transform:scale(.15)}35%{opacity:1;transform:translateY(-24px) rotate(-15deg)}100%{opacity:0;transform:translateY(42px) rotate(15deg)}}
}
@media(max-width:1080px){
  .controls{gap:8px}.issue-row,.pad,.inner{padding-inline:18px}
  .grid{gap:19px;grid-template-columns:minmax(0,1.18fr) minmax(0,1fr)}
  .issue-row{grid-template-columns:auto minmax(0,1fr)}.controls{grid-column:2;justify-content:space-between}
  .status{min-height:120px;padding-left:18px}
  .inner h2::after{flex-basis:36px}
}
@media(max-width:800px){
  .intro .wrap{padding-inline:0;grid-template-columns:minmax(0,1fr) 35%}
  .grid{display:flex;flex-direction:column;gap:22px}.card, .conditions,.evidence{width:100%}
  .conditions,.evidence{display:contents}
  #outcome{order:-1}#triage-card{order:1}#history{order:2}.tech{order:3}
  .status{min-height:clamp(114px,25vw,162px)}
  .status .friend{right:3%;width:36%}
  #state{font-size:clamp(31px,8vw,50px)}
  .guard,.triage-actions{padding-inline:16px}
}
@media(max-width:620px){
  .intro .wrap{grid-template-columns:minmax(0,1fr);text-align:center;gap:8px;padding:12px 0 14px}
  .intro .captain{width:min(60%,220px)}
  h1{font-size:clamp(37px,10vw,52px)}
  .intro p{margin:15px auto 0;max-width:34ch;font-size:15px}
  .intro .wrap>div{padding:0}
  main{padding-top:18px}
  .status{padding:15px 40% 15px 14px}
  .controls{grid-column:1/-1;flex-wrap:wrap}
  .actions>*{flex:1 1 135px}
  .history-list{padding-inline:14px}.history-state{margin-left:0}.duration{margin-left:auto;min-width:0}
  .pad,.inner,.issue-row{padding:16px}
  .issue-row{gap:10px}
  .inner h2::after{display:none}
  .count{font-size:13px}
  .tech .flex{align-items:flex-start;flex-direction:column}
}
@media(max-width:380px){
  #state{font-size:26px}.count{font-size:12px}.overline{font-size:10px}
  .overline svg{width:15px}
  .controls button{min-width:94px;padding-inline:10px}
}
${shell}
:root{--coast:url("${coast}")}
</style>
</head>
<body>
<header class="topbar" id="top">
  <div class="wrap bar">
    <div class="wordmark"><img class="boat" data-reaction="Make the tugboat puff steam" src="${logo}" alt="">Port<span>age</span></div>
    <div class="steps" aria-label="Migration progress">
      <span class="step completed">${icon('check')}Source board</span>
      <span class="step completed">${icon('check')}Compare</span>
      <span class="step active" aria-current="step"><img src="${verifyIcon}" alt="">Verify</span>
    </div>
    <div class="nav-mode${live ? ' live' : ''}">${destination}</div>
  </div>
</header>
<template id="task-symbol">${icon('task')}</template>
<template id="blocker-symbol">${icon('blocker')}</template>
<template id="done-symbol">${icon('check')}</template>
<div class="intro">
  <div class="wrap">
    <div>
      <h1>Test your <em>release rule.</em></h1>
      <p>You can close Portage now. Change the tasks below and watch ${engineLabel} enforce your rules natively.</p>
    </div>
    <img class="captain" data-reaction="Make the captain squawk" src="${captain}" width="400" alt="">
  </div>
</div>
<main class="wrap">
  <div id="error" class="error" role="alert"></div>
  <div id="busy-note" role="status" hidden></div>
  <div class="grid">
    <div class="conditions">
      <section class="card" aria-label="Release conditions">
        <div class="inner">
          <h2 class="flex"><span class="symbol">${icon('list')}</span>Release checklist</h2>
          <p class="muted" id="requirements"></p>
        </div>
        <div id="${live ? 'trigger-list' : 'issues-list'}"></div>
        <div class="guard">
          <button class="secondary" id="test-release-block">${icon('shield')} Verify release protection (403)</button>
          <p id="guard-result" class="guard-result" role="status"></p>
        </div>
      </section>
      <section class="card" id="triage-card" aria-label="Critical bug triage" hidden>
        <div class="inner">
          <h2 class="flex"><span class="symbol">${icon('shield')}</span>Critical bug triage</h2>
          <p class="muted" id="triage-mapping-note"></p>
        </div>
        <div class="triage-actions">
          <button type="button" class="primary" data-triage-mode="unowned">File unowned bug (bug + p1)</button>
          <button type="button" class="secondary" data-triage-mode="owned">File owned bug (negative control)</button>
        </div>
        <div id="triage-list"></div>
      </section>
      <section class="card" id="history">
        <div class="inner"><h2 class="flex"><span class="symbol">${icon('history')}</span>Captain’s log</h2></div>
        <ul class="history-list" id="history-list" aria-live="polite"></ul>
        <p id="no-history" class="muted">Mark a task done to see the release history here.</p>
      </section>
    </div>
    <div class="evidence">
      <section class="card" id="outcome" aria-live="polite">
        <div id="${live ? 'release-box' : 'release-banner'}">
          <div class="status">
            <img class="friend crab" src="${crab}" data-reaction="Make the crab dance" alt="">
            <img class="friend turtle" src="${turtle}" data-reaction="Make the turtle wave" alt="">
            <div class="overline">${icon('flag')} Release state</div>
            <div id="state" data-testid="release-state"></div>
            <span id="risk-badge" class="risk-pill" hidden>regression-risk</span>
          </div>
          <div class="pad">
            <p id="reason"></p>
            <div class="count"><span>Required conditions</span><span id="tally"></span></div>
            <progress id="progress" aria-label="Required conditions complete"></progress>
            <div class="release">
              <h2 id="release-name"></h2>
              <div class="meta flex">${icon('lock')} Read-only · <span id="release-key"></span></div>
            </div>
            <div class="ship-row">
              <button type="button" class="secondary" id="ship-release-btn" hidden>Mark release shipped (Done)</button>
            </div>
          </div>
        </div>
      </section>
      <section class="card pad tech">
        <div class="flex">
          <h2>${destination} details</h2>
          <button class="secondary" id="${live ? 'refresh-btn' : 'refresh-readback'}">${icon('refresh')} Refresh state</button>
        </div>
        <p class="meta"><strong id="project"></strong> · <span id="board"></span></p>
        <p class="muted">The ${engineLabel} workflow moves this release to <strong id="target"></strong> automatically.</p>
        ${live ? '<p class="meta" id="host"></p>' : ''}
        <div class="actions">
          <a class="button" href="${api}/readback" target="_blank" rel="noopener">Readback JSON ${icon('arrow')}</a>
          ${live ? `<a class="button" id="project-url" target="_blank" rel="noopener">${isGitHub ? 'Public GitHub issue' : 'Project (owner)'} ${icon('arrow')}</a>` : ''}
          ${live && isGitHub ? `<a class="button" id="actions-url" target="_blank" rel="noopener">GitHub Actions ${icon('arrow')}</a>` : ''}
        </div>
        ${!live && !isGitHub ? '<details id="other-issues"><summary>Other imported issues</summary><div id="other-list"></div></details>' : ''}
        <details>
          <summary>Inspect workflow and readback</summary>
          <p class="meta">${ruleEngineNote} · <span id="workflow"></span> · ${initialSnapshot.backendMode}</p>
          <pre id="${live ? 'readback-pre' : 'readback-json'}"></pre>
        </details>
      </section>
    </div>
  </div>
</main>
<script>(${mountProof})(${input});</script>
<footer class="quay">
  <div class="wrap">
    <div class="signature">
      <div class="wordmark"><img class="boat" data-reaction="Make the tugboat puff steam" src="${logo}" alt="">Port<span>age</span></div>
      <span>Independent workflow verification</span>
    </div>
    <img data-reaction="Make the whale splash" class="whale" src="${whale}" width="280" height="164" alt="">
    <div class="quay-links">
      <a href="${api}/readback" target="_blank" rel="noopener">${icon('arrow')}Readback JSON</a>
    </div>
      <a href="#top" class="to-top" aria-label="Back to top" title="Back to top">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20V4m-7 7 7-7 7 7"/></svg>
      </a>
  </div>
</footer>
<script>${crew}</script>
</body>
</html>`;
}
