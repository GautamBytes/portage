import {
  parseTrelloExport,
  buildUserRuleSpec,
  toSchemaMetadata
} from './packages/contract/domain.mjs';
import {
  BrowserAgenticRuntime,
  ConsentRequiredError
} from './runtime/agentic-runtime.js';

const STATIC_PUBLIC_REJECTOR_URL =
  'https://raw.githubusercontent.com/GautamBytes/portage/main/peers/flatboard-rejector/public/agent-manifest.json';

const runtime = new BrowserAgenticRuntime();

const state = {
  config: null,
  board: null,
  layout: 'list',
  sample: null,
  ruleSpec: null,
  rejectorPeer: null,
  rejectorProposal: null,
  connectedPeer: null,
  connectedProposal: null,
  commitReceipt: null,
  pendingPeerUrl: null
};

const el = {
  changePeer: document.getElementById('change-peer'),
  moreCards: document.getElementById('more-cards'),
  listView: document.getElementById('list-view'),
  laneControls: document.querySelector('.lane-controls'),
  prevList: document.getElementById('previous-list'),
  nextList: document.getElementById('next-list'),
  boardView: document.getElementById('board-view'),
  proofStep: document.getElementById('proof-step'),
  verifyHelp: document.getElementById('verify-help'),
  verifyDialog: document.getElementById('verify-dialog'),
  sourceType: document.getElementById('source-type'),
  resetSample: document.getElementById('reset-sample'),
  localDemo: document.getElementById('use-local'),
  globalError: document.getElementById('global-error'),
  tab1: document.getElementById('tab-screen-1'),
  tab2: document.getElementById('tab-screen-2'),
  screen1: document.getElementById('screen-1'),
  screen2: document.getElementById('screen-2'),
  boardTitle: document.getElementById('board-title'),
  boardStats: document.getElementById('board-stats'),
  sourceCards: document.getElementById('source-cards'),
  trelloUpload: document.getElementById('trello-upload'),
  ruleTargetCard: document.getElementById('rule-target-card'),
  blockerToggle: document.getElementById('blocker-toggle'),
  blockerSubtext: document.getElementById('blocker-subtext'),
  regressionToggle: document.getElementById('regression-guard-toggle'),
  triageToggle: document.getElementById('triage-toggle'),
  triageRoleRow: document.getElementById('triage-role-row'),
  triageRoleSelect: document.getElementById('triage-role-select'),
  schemaPreview: document.getElementById('schema-preview'),
  toScreen2: document.getElementById('to-screen-2'),
  backScreen1: document.getElementById('back-screen-1'),
  activeRuleBanner: document.getElementById('active-rule-banner'),
  rejectorName: document.getElementById('rejector-name'),
  rejectorOrigin: document.getElementById('rejector-origin'),
  rejectorConsequence: document.getElementById('rejector-consequence'),
  rejectorItems: document.getElementById('rejector-items'),
  connectedName: document.getElementById('connected-name'),
  connectedOrigin: document.getElementById('connected-origin'),
  connectedStatusBadge: document.getElementById('connected-status-badge'),
  connectForm: document.getElementById('connect-peer-form'),
  connectPeerBtn: document.getElementById('connect-peer-btn'),
  peerUrlInput: document.getElementById('peer-url-input'),
  connectedEmpty: document.getElementById('connected-empty'),
  connectedContent: document.getElementById('connected-content'),
  backendModeNote: document.getElementById('backend-mode-note'),
  connectedConsequence: document.getElementById('connected-consequence'),
  connectedItems: document.getElementById('connected-items'),
  compiledRuleCode: document.getElementById('compiled-rule-code'),
  approveCommitBtn: document.getElementById('approve-commit-btn'),
  commitReceipt: document.getElementById('commit-receipt'),
  receiptSummary: document.getElementById('receipt-summary'),
  openDestLink: document.getElementById('open-dest-link'),
  openReadbackLink: document.getElementById('open-readback-link'),
  testFreezeBtn: document.getElementById('test-freeze-btn'),
  freezeCheckResult: document.getElementById('freeze-check-result'),
  consentDialog: document.getElementById('consent-dialog'),
  consentOrigin: document.getElementById('consent-origin'),
  consentCancel: document.getElementById('consent-cancel'),
  consentAllow: document.getElementById('consent-allow')
};

function showError(msg) {
  if (!msg) {
    el.globalError.classList.add('hidden');
    el.globalError.textContent = '';
    return;
  }
  el.globalError.textContent = msg;
  el.globalError.classList.remove('hidden');
  el.globalError.scrollIntoView({ block: 'nearest' });
}

function badgeClass(disposition) {
  const key = String(disposition || '').toLowerCase();
  if (key === 'preserved') return 'badge preserved';
  if (key === 'translated') return 'badge translated';
  if (key === 'blocked') return 'badge blocked';
  return 'badge neutral';
}

function switchScreen(num) {
  const showFirst = num === 1;
  el.screen1.classList.toggle('hidden', !showFirst);
  el.screen2.classList.toggle('hidden', showFirst);
  el.tab1.classList.toggle('active', showFirst);
  el.tab1.classList.toggle('completed', !showFirst);
  el.tab2.classList.toggle('active', !showFirst);
  el.tab1.setAttribute('aria-pressed', String(showFirst));
  el.tab2.setAttribute('aria-pressed', String(!showFirst));
  showError('');
  window.scrollTo(0, 0);
  document.getElementById(showFirst ? 's1-heading' : 's2-heading').focus({ preventScroll: true });
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', '#' + name);
  svg.setAttribute('aria-hidden', 'true');
  svg.append(use);
  return svg;
}

function quantity(count, noun, plural = noun + 's') {
  return count + ' ' + (count === 1 ? noun : plural);
}

function showAllCards(expanded) {
  el.moreCards.setAttribute('aria-expanded', String(expanded));
  el.moreCards.textContent = expanded ? 'Show only the rule target' : 'Show ' + quantity(state.board.cards.length - 1, 'other card');
  el.sourceCards.classList.toggle('expanded', expanded);
}

function setBoard(board) {
  const rule = buildUserRuleSpec(board);
  const link = board.cards.find(card => card.id === rule.targetCardId).links.find(link => link.type === 'blocked_by');
  state.board = board;
  state.connectedPeer = null;
  el.moreCards.hidden = board.cards.length < 2;
  showAllCards(false);
  el.blockerToggle.checked = Boolean(link);
  el.blockerToggle.disabled = !link;
  const isSample = board === state.sample;
  el.boardTitle.textContent = isSample ? board.name.replace(' (Sanitized Trello Export)', '') : board.name;
  el.boardStats.textContent = `${quantity(board.cards.length, 'card')} · ${quantity(board.lists.length, 'list')}`;
  el.sourceType.classList.toggle('hidden', !isSample);
  el.resetSample.classList.toggle('hidden', isSample);
  el.tab2.disabled = el.toScreen2.disabled = el.verifyHelp.disabled = false;
  showError('');
  recomputeRule();
  renderCards();
}

function recomputeRule() {
  const { board } = state;
  const enableRegressionGuard = Boolean(el.regressionToggle?.checked);
  const enableCriticalBugTriage = Boolean(el.triageToggle?.checked);
  const triageRole = el.triageRoleSelect?.value || 'oncall-triage';
  el.triageRoleRow?.classList.toggle('hidden', !enableCriticalBugTriage);
  state.ruleSpec = buildUserRuleSpec(board, {
    requireLinkedBlockerClosed: el.blockerToggle.checked,
    enableRegressionGuard,
    enableCriticalBugTriage,
    triageRole
  });
  const target = board.cards.find(c => c.id === state.ruleSpec.targetCardId);
  const link = target.links.find(l => l.type === 'blocked_by');
  const blocker = link && board.cards.find(c => c.id === link.targetCardId);
  const schema = toSchemaMetadata(board, state.ruleSpec);
  const count = schema.targetCardShape.reviewItemCount;
  document.getElementById('task-condition').textContent = count === 1
    ? 'The review task is complete'
    : count === 2 ? 'Both review tasks are complete' : `All ${count} review tasks are complete`;
  el.ruleTargetCard.textContent = target.name;
  document.getElementById('blocker-join').textContent = el.blockerToggle.checked ? 'And' : 'Optional';
  el.blockerSubtext.textContent = !blocker ? 'No blocker linked to this card'
    : el.blockerToggle.checked ? blocker.name : 'Ignored by this rule';
  el.schemaPreview.textContent = JSON.stringify(schema, null, 2);
  state.rejectorProposal = null;
  resetProposal();
}

function renderCards() {
  const { board, ruleSpec } = state;
  const cards = new Map(board.cards.map(c => [c.id, c]));
  el.sourceCards.replaceChildren();
  const grouped = state.layout === 'board';
  el.sourceCards.classList.toggle('grouped', grouped);
  if (!grouped) {
    el.laneControls.hidden = true;
    for (const card of board.cards) el.sourceCards.append(renderCard(card, cards, ruleSpec.targetCardId));
    return;
  }

  const lanes = element('div', 'lanes');
  lanes.setAttribute('aria-label', 'Trello lists');
  lanes.setAttribute('role', 'region');
  lanes.tabIndex = 0;
  const groups = new Map(board.lists.map(list => [list.id, { name: list.name, cards: [] }]));
  for (const card of board.cards) {
    if (!groups.has(card.listId)) groups.set(card.listId, { name: card.listName, cards: [] });
    groups.get(card.listId).cards.push(card);
  }
  for (const group of groups.values()) {
    const stack = element('section', 'lane');
    const title = element('h3', 'lane-name', group.name);
    title.append(element('span', '', group.cards.length));
    stack.append(title);
    if (!group.cards.length) stack.append(element('div', 'empty-lane', 'No cards'));
    for (const card of group.cards) stack.append(renderCard(card, cards, ruleSpec.targetCardId));
    lanes.append(stack);
  }
  el.sourceCards.append(lanes);
  lanes.addEventListener('scroll', updateLaneControls);
  centerLane(lanes.querySelector('.target').closest('.lane'));
  updateLaneControls();
}

function centerLane(lane) {
  const view = lane.parentElement;
  view.scrollLeft = lane.offsetLeft - (view.clientWidth - lane.offsetWidth) / 2;
}

function updateLaneControls() {
  if (state.layout !== 'board') return;
  const { clientWidth, scrollLeft, scrollWidth } = el.sourceCards.firstElementChild;
  el.laneControls.hidden = scrollWidth <= clientWidth + 1;
  el.prevList.disabled = scrollLeft < 1;
  el.nextList.disabled = scrollLeft + clientWidth >= scrollWidth - 1;
}

function moveList(direction) {
  const view = el.sourceCards.firstElementChild;
  const center = view.scrollLeft + view.clientWidth / 2;
  const lanes = [...view.children];
  if (direction < 0) lanes.reverse();
  const next = lanes.find(lane => (lane.offsetLeft + lane.offsetWidth / 2 - center) * direction > 2);
  if (next) centerLane(next);
}

el.prevList.addEventListener('click', () => moveList(-1));
el.nextList.addEventListener('click', () => moveList(1));
new ResizeObserver(updateLaneControls).observe(el.sourceCards);

function renderCard(card, cards, targetId) {
  const target = card.id === targetId;
  const row = element('details', 'source-card' + (target ? ' target' : ''));
  row.open = target;
  const summary = element('summary', 'card-top');
  const title = element('div', 'card-description');
  const name = element('div', 'card-name', card.name);
  if (target) {
    const label = element('span', 'target-label');
    label.append(icon('flag'), 'Rule target');
    title.append(label);
  }
  const meta = element('div', 'labels');
  if (card.idShort) meta.append(element('span', 'card-id', '#' + card.idShort));
  for (const label of card.labels) {
    const tag = element('span', 'tag', label);
    tag.dataset.label = label.toLowerCase();
    meta.append(tag);
  }
  title.append(name, meta);
  const status = element('span', 'status', card.listName);
  status.dataset.state = card.listName.toLowerCase();
  if (!target) {
    const isBlocker = cards.get(targetId).links.some(link => link.targetCardId === card.id);
    const type = isBlocker ? 'chain' : card.listName.toLowerCase() === 'done' ? 'verified' : 'ticket';
    const marker = element('span', 'card-marker ' + type);
    marker.append(icon(type));
    summary.append(marker);
  }
  summary.append(title, status, icon('down'));
  const body = element('div', 'card-body');
  if (card.desc && !target) body.append(element('p', 'desc', card.desc));
  for (const cl of card.checklists) {
    for (const item of cl.items) {
      const line = element('div', 'task' + (item.complete ? ' complete' : ''));
      const marker = element('span', 'task-mark');
      if (item.complete) marker.append(icon('check'));
      line.append(marker, element('span', 'sr-only', item.complete ? 'Complete' : 'Incomplete'), item.name);
      body.append(line);
    }
  }
  for (const link of card.links) {
    const other = cards.get(link.targetCardId);
    const chip = element('div', 'linked');
    const blocker = element('span', '', 'Blocked by ');
    blocker.append(element('strong', '', other?.name ?? link.targetCardId));
    chip.append(icon('chain'), blocker);
    body.append(chip);
  }
  if (!body.childElementCount) body.append(element('p', 'desc', 'No description, tasks or links.'));
  row.append(summary, body);
  return row;
}

function setLayout(layout) {
  if (state.layout === layout || !state.board) return;
  state.layout = layout;
  el.boardView.setAttribute('aria-pressed', String(layout === 'board'));
  el.listView.setAttribute('aria-pressed', String(layout === 'list'));
  renderCards();
}

el.boardView.addEventListener('click', () => setLayout('board'));
el.listView.addEventListener('click', () => setLayout('list'));

function renderDispositionList(container, proposal) {
  const labels = {
    cards_and_lists: 'Cards, lists and labels',
    checklists: 'Review tasks',
    linked_blocker: 'Linked blocker',
    user_rule: 'Automatic move to Ready',
    regression_guard: 'Regression guard',
    critical_bug_triage: 'Critical bug triage'
  };
  const flatBoard = proposal.destinationId === 'flatboard-lite';
  const youTrack = proposal.destinationId === 'youtrack-native-peer' && proposal.canApproveCommit;
  const details = flatBoard ? {
    checklists: 'Checklist items become plain text. Checking them off can’t trigger a rule.',
    linked_blocker: 'The link still opens the card, but FlatBoard can’t tell when it closes.',
    user_rule: 'Someone would need to move the release card by hand.'
  } : youTrack ? {
    checklists: 'Each item becomes a subtask. YouTrack checks the rule when a subtask changes.',
    linked_blocker: state.ruleSpec.requireLinkedBlockerClosed
      ? 'A native dependency holds the release until the blocker closes.'
      : 'The dependency stays linked without holding up the release.',
    user_rule: 'A native Issue.onChange workflow runs even after you close Portage.'
  } : {};
  const symbols = {
    public_sandbox_guard: 'lock',
    cards_and_lists: 'stack',
    checklists: 'tasks',
    linked_blocker: 'chain',
    user_rule: 'bolt',
    regression_guard: 'shield',
    critical_bug_triage: 'rule'
  };
  container.replaceChildren();
  for (const item of proposal.items) {
    const row = document.createElement('div');
    row.className = 'disp-row';

    const head = document.createElement('div');
    head.className = 'disp-head';
    const label = document.createElement('span');
    label.className = 'disp-label';
    label.textContent = (flatBoard || youTrack) && Object.hasOwn(labels, item.aspect)
      ? labels[item.aspect] : item.label;
    const badge = document.createElement('span');
    badge.className = badgeClass(item.disposition);
    badge.textContent = item.disposition;
    const symbol = element('span', 'aspect');
    symbol.append(icon(Object.hasOwn(symbols, item.aspect) ? symbols[item.aspect] : 'ticket'));
    badge.prepend(icon({ preserved: 'check', translated: 'comp', blocked: 'close' }[badge.classList[1]] || 'ticket'));
    head.append(label, badge);

    const detail = document.createElement('div');
    detail.className = 'disp-detail';
    detail.textContent = Object.hasOwn(details, item.aspect) ? details[item.aspect] : item.detail;

    row.append(symbol, head, detail);
    container.appendChild(row);
  }
}

function resetProposal() {
  state.connectedProposal = null;
  state.commitReceipt = null;
  el.commitReceipt.classList.add('hidden');
  el.freezeCheckResult.textContent = '';
  el.proofStep.removeAttribute('href');
  el.proofStep.hidden = true;
  el.verifyHelp.hidden = false;
  el.connectedContent.classList.add('hidden');
  el.connectedEmpty.classList.remove('hidden');
  el.connectedName.textContent = 'Connect a destination';
  el.connectedOrigin.textContent = 'Profile 0.2 peer';
  el.connectedStatusBadge.className = 'decision neutral';
  el.connectedStatusBadge.textContent = 'Not connected';
  el.connectedConsequence.className = 'outcome';
  el.approveCommitBtn.disabled = true;
  el.approveCommitBtn.textContent = 'Approve import';
  el.connectForm.classList.remove('hidden');
  el.changePeer.classList.add('hidden');
  el.connectedName.closest('.peer-panel').removeAttribute('data-result');
}

async function refreshScreen2() {
  switchScreen(2);
  const bannerParts = [
    state.ruleSpec.requireLinkedBlockerClosed
      ? 'Move the release to Ready after all review tasks are complete and the linked blocker is closed.'
      : 'Move the release to Ready when all review tasks are complete. The blocker is optional.'
  ];
  if (state.ruleSpec.regressionGuard?.enabled) {
    bannerParts.push('Regression guard active.');
  }
  if (state.ruleSpec.criticalBugTriage?.enabled) {
    bannerParts.push(`Critical bug triage (${state.ruleSpec.criticalBugTriage.targetRole}).`);
  }
  el.activeRuleBanner.textContent = bannerParts.join(' ');
  if (state.commitReceipt) return;
  const rule = state.ruleSpec;
  if (!state.rejectorProposal) {
    el.rejectorItems.replaceChildren();
    el.rejectorConsequence.textContent = 'Checking compatibility…';
    try {
      if (!state.rejectorPeer) {
        runtime.grantOriginConsent(new URL(state.config.rejectorOrigin).origin);
        state.rejectorPeer = await runtime.loadPeer(state.config.rejectorOrigin);
      }
      if (rule !== state.ruleSpec) return;
      const { proposal } = await runtime.negotiateWithPeer(state.rejectorPeer, state.board, rule);
      if (rule !== state.ruleSpec) return;
      state.rejectorProposal = proposal;
      el.rejectorName.textContent = proposal.destinationName;
      el.rejectorOrigin.textContent = state.rejectorPeer.origin;
      el.rejectorConsequence.textContent = proposal.destinationId === 'flatboard-lite'
        ? 'FlatBoard can copy the cards, but it can’t move the release to Ready automatically.'
        : proposal.consequence;
      renderDispositionList(el.rejectorItems, proposal);
    } catch (err) {
      if (rule !== state.ruleSpec) return;
      el.rejectorConsequence.textContent = 'Could not check this destination. Approval is unavailable.';
      showError(err.message);
    }
  }
  if (!el.screen2.classList.contains('hidden') && state.connectedPeer && !state.connectedProposal && !el.connectPeerBtn.disabled) {
    await connectPeerUrl(state.connectedPeer.manifestUrl);
  }
}

function renderProposal(peer, proposal) {
  const preview = proposal.backendMode === 'STATIC_MANIFEST_ONLY';
  const supported = proposal.canApproveCommit;
  el.connectForm.classList.add('hidden');
  el.changePeer.classList.remove('hidden');
  el.connectedName.textContent = proposal.destinationName === 'YouTrack Native Workflow Peer'
    ? 'YouTrack'
    : proposal.destinationName === 'GitHub Issues + Actions Peer'
      ? 'GitHub Issues + Actions'
      : proposal.destinationName;
  el.connectedOrigin.textContent = peer.origin;
  el.connectedStatusBadge.className = 'decision ' + (supported ? 'preserved' : preview ? 'translated' : 'blocked');
  el.connectedStatusBadge.textContent = supported ? 'Compatible' : preview ? 'Preview only' : 'Blocked';
  el.connectedStatusBadge.prepend(icon(supported ? 'verified' : preview ? 'code' : 'alert'));
  el.connectedName.closest('.peer-panel').dataset.result = supported ? 'supported' : preview ? 'preview' : 'blocked';
  el.backendModeNote.textContent = {
    LOCAL_SANDBOX_FIXTURE: 'Local sandbox. Approval sends your board to a separate test workspace running the compiled rule natively.',
    STATIC_MANIFEST_ONLY: 'This manifest supports a preview only. Connect a running destination to import.',
    YOUTRACK_LIVE: 'YouTrack Cloud. Approval sends board data to this peer and creates an isolated project with the workflow installed.',
    GITHUB_LIVE: supported
      ? 'Shared public GitHub sandbox (approved sample board only). Approval creates milestone-scoped issues, native sub-issues, and blocked_by dependencies in the disposable public repo.'
      : 'Shared public GitHub sandbox blocks custom board uploads and unmapped triage roles before checkout.'
  }[proposal.backendMode] ?? (supported ? 'Approval sends your board to this destination.' : 'This destination cannot enforce the rule.');
  el.connectedConsequence.textContent = supported && proposal.destinationId === 'youtrack-native-peer'
    ? 'YouTrack can run these rules. Review items become subtasks' +
      (state.ruleSpec.requireLinkedBlockerClosed ? ' and the blocker becomes a dependency.' : ' that control the move to Ready.')
    : supported && proposal.destinationId === 'github-native-peer'
      ? 'GitHub Issues + Actions can run these rules. Review items become native sub-issues, Ready maps to status:ready, and fixed Actions rules run after Portage closes.'
      : proposal.consequence;
  el.connectedConsequence.classList.toggle('blocked-box', !supported && !preview);
  renderDispositionList(el.connectedItems, proposal);
  const artifact = proposal.compiledArtifact;
  el.compiledRuleCode.textContent = artifact?.ruleSourcePreview
    ? [artifact.ruleFilename, artifact.sha256, artifact.ruleSourcePreview].filter(Boolean).join('\n\n')
    : '';
  el.compiledRuleCode.parentElement.hidden = !el.compiledRuleCode.textContent;
  el.approveCommitBtn.disabled = !supported;
  el.approveCommitBtn.textContent = supported ? 'Approve import' : 'Approval unavailable';
  el.connectedEmpty.classList.add('hidden');
  el.connectedContent.classList.remove('hidden');
}

function setBusy(busy) {
  el.backScreen1.disabled = el.tab1.disabled = el.tab2.disabled = el.verifyHelp.disabled = busy;
  el.changePeer.disabled = el.connectPeerBtn.disabled = el.peerUrlInput.disabled = el.localDemo.disabled = busy;
}

async function connectPeerUrl(rawUrl) {
  showError('');
  setBusy(true);
  el.connectPeerBtn.textContent = 'Connecting…';
  el.approveCommitBtn.disabled = true;
  try {
    const peer = await runtime.loadPeer(rawUrl);
    const { proposal } = await runtime.negotiateWithPeer(peer, state.board, state.ruleSpec);
    resetProposal();
    state.connectedPeer = peer;
    state.connectedProposal = proposal;
    renderProposal(peer, proposal);
  } catch (err) {
    if (err instanceof ConsentRequiredError) {
      state.pendingPeerUrl = rawUrl;
      el.consentOrigin.textContent = err.origin;
      el.consentDialog.showModal();
    } else {
      showError(err.message);
    }
  } finally {
    setBusy(false);
    el.connectPeerBtn.textContent = 'Connect';
  }
}

el.consentCancel.addEventListener('click', () => el.consentDialog.close());
el.consentDialog.addEventListener('close', () => { state.pendingPeerUrl = null; });
el.consentAllow.addEventListener('click', async () => {
  const url = state.pendingPeerUrl;
  el.consentDialog.close();
  if (!url) return;
  runtime.grantOriginConsent(el.consentOrigin.textContent);
  await connectPeerUrl(url);
});

el.connectForm.addEventListener('submit', (evt) => {
  evt.preventDefault();
  connectPeerUrl(el.peerUrlInput.value);
});

el.changePeer.addEventListener('click', () => {
  state.connectedPeer = null;
  resetProposal();
  el.peerUrlInput.focus();
  el.peerUrlInput.select();
});

el.localDemo.addEventListener('click', () => {
  el.peerUrlInput.value = state.config.localDemoManifest;
  el.peerUrlInput.focus();
});

el.approveCommitBtn.addEventListener('click', async () => {
  const { connectedPeer, connectedProposal, board, ruleSpec } = state;
  if (!connectedPeer || !connectedProposal?.canApproveCommit || state.commitReceipt) return;
  showError('');
  setBusy(true);
  el.approveCommitBtn.disabled = true;
  el.approveCommitBtn.textContent = 'Creating isolated workspace…';
  try {
    const receipt = await runtime.commitApprovedImport(connectedPeer, connectedProposal, board, ruleSpec);
    state.commitReceipt = receipt;
    const counts = receipt.counts;
    el.receiptSummary.textContent =
      `${receipt.workspaceId} · ${quantity(counts.importedCards, 'card')} · ${quantity(counts.translatedSubtasks, 'subtask')} · ${quantity(counts.dependencyLinks, 'dependency', 'dependencies')}. You can close Portage after opening the verification page.`;
    el.openDestLink.href = el.proofStep.href = receipt.workspaceUrl;
    el.verifyHelp.hidden = true;
    el.proofStep.hidden = false;
    el.openReadbackLink.href = receipt.readbackUrl;
    el.commitReceipt.classList.remove('hidden');
    el.changePeer.classList.add('hidden');
    el.approveCommitBtn.textContent = 'Imported · Session read-only';
    window.scrollTo(0, 0);
    el.openDestLink.focus({ preventScroll: true });
  } catch (err) {
    el.approveCommitBtn.disabled = false;
    el.approveCommitBtn.textContent = 'Approve import';
    showError(err.message);
  } finally {
    setBusy(false);
  }
});

el.testFreezeBtn.addEventListener('click', async () => {
  el.testFreezeBtn.disabled = true;
  try {
    const result = await runtime.verifySessionFrozen(state.commitReceipt);
    el.freezeCheckResult.textContent = result.rejectedWith403
      ? 'Verified · HTTP 403 · Further writes rejected'
      : `Unexpected response · HTTP ${result.status}`;
  } catch (err) {
    showError(err.message);
  } finally {
    el.testFreezeBtn.disabled = false;
  }
});

el.moreCards.addEventListener('click', () => showAllCards(el.moreCards.getAttribute('aria-expanded') !== 'true'));
el.blockerToggle.addEventListener('change', recomputeRule);
el.regressionToggle?.addEventListener('change', recomputeRule);
el.triageToggle?.addEventListener('change', recomputeRule);
el.triageRoleSelect?.addEventListener('change', recomputeRule);
el.verifyHelp.addEventListener('click', () => el.verifyDialog.showModal());
document.getElementById('verify-compare').addEventListener('click', () => {
  el.verifyDialog.close();
  if (!el.tab2.disabled) el.tab2.click();
});
el.toScreen2.addEventListener('click', refreshScreen2);
el.tab2.addEventListener('click', refreshScreen2);
el.tab1.addEventListener('click', () => switchScreen(1));
el.backScreen1.addEventListener('click', () => switchScreen(1));
el.resetSample.addEventListener('click', () => setBoard(state.sample));
document.getElementById('show-guide').addEventListener('click', () => document.getElementById('guide-dialog').showModal());
document.getElementById('show-schema').addEventListener('click', () => document.getElementById('schema-preview-box').showModal());

el.trelloUpload.addEventListener('change', async (evt) => {
  const file = evt.target.files?.[0];
  if (!file) return;
  try {
    setBoard(parseTrelloExport(JSON.parse(await file.text())));
  } catch (err) {
    showError(`Could not load that Trello export. ${err.message}`);
  } finally {
    el.trelloUpload.value = '';
  }
});

async function boot() {
  try {
    await runtime.bootLocalNetwork();
    const config = await fetch('./api/config').catch(() => null);
    state.config = config?.ok ? await config.json() : { rejectorOrigin: STATIC_PUBLIC_REJECTOR_URL };
    el.localDemo.classList.toggle('hidden', !state.config.localDemoManifest);
    const fixtureRes = await fetch('./fixtures/trello-release-board.json');
    state.sample = parseTrelloExport(await fixtureRes.json());
    setBoard(state.sample);
  } catch (err) {
    showError(`Startup error: ${err.message}`);
  }
}

boot();
