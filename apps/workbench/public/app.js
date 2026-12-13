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
  ruleSpec: null,
  rejectorPeer: null,
  rejectorProposal: null,
  connectedPeer: null,
  connectedProposal: null,
  commitReceipt: null,
  pendingPeerUrl: null
};

const el = {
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
  el.tab2.classList.toggle('active', !showFirst);
  el.tab1.setAttribute('aria-pressed', String(showFirst));
  el.tab2.setAttribute('aria-pressed', String(!showFirst));
}

function recomputeRule() {
  state.ruleSpec = buildUserRuleSpec(state.board, {
    requireLinkedBlockerClosed: el.blockerToggle.checked
  });
  renderScreen1();
}

function renderScreen1() {
  const { board, ruleSpec } = state;
  el.boardTitle.textContent = board.name;
  el.boardStats.textContent = `${board.cards.length} cards · ${board.lists.length} lists`;

  const cardById = new Map(board.cards.map((c) => [c.id, c]));
  el.sourceCards.innerHTML = '';

  for (const card of board.cards) {
    const isTarget = card.id === ruleSpec.targetCardId;
    const isBlocker = card.id === ruleSpec.blockerCardId;
    const div = document.createElement('div');
    div.className = `source-card${isTarget || isBlocker ? ' highlight' : ''}`;

    const top = document.createElement('div');
    top.className = 'card-top';
    const name = document.createElement('span');
    name.className = 'card-name';
    name.textContent = card.name;
    const listPill = document.createElement('span');
    listPill.className = 'pill neutral';
    listPill.textContent = card.listName;
    top.append(name, listPill);
    div.appendChild(top);

    if (card.labels.length > 0) {
      const meta = document.createElement('div');
      meta.className = 'card-meta';
      meta.textContent = `Labels: ${card.labels.join(', ')}`;
      div.appendChild(meta);
    }

    for (const cl of card.checklists) {
      const ul = document.createElement('ul');
      ul.className = 'checklist-preview';
      for (const item of cl.items) {
        const li = document.createElement('li');
        li.textContent = `${item.complete ? '[x]' : '[ ]'} ${item.name}`;
        ul.appendChild(li);
      }
      div.appendChild(ul);
    }

    for (const link of card.links) {
      const target = cardById.get(link.targetCardId);
      const chip = document.createElement('span');
      chip.className = 'link-chip';
      chip.textContent = `Linked blocker: ${target ? target.name : link.targetCardId} (${target ? target.listName : 'open'})`;
      div.appendChild(chip);
    }

    el.sourceCards.appendChild(div);
  }

  const targetCard = cardById.get(ruleSpec.targetCardId);
  const blockerLink = targetCard?.links.find((l) => l.type === 'blocked_by');
  const blockerCard = blockerLink ? cardById.get(blockerLink.targetCardId) : null;

  el.ruleTargetCard.textContent = targetCard ? `${targetCard.name} (currently ${targetCard.listName})` : '';
  el.blockerSubtext.textContent = blockerCard
    ? `Card "${blockerCard.name}" must reach Done before "${targetCard.name}" moves to Ready.`
    : 'No linked blocker present on target card.';
  el.blockerToggle.disabled = !blockerCard;

  const schemaMeta = toSchemaMetadata(board, ruleSpec);
  el.schemaPreview.textContent = JSON.stringify(schemaMeta, null, 2);
}

function renderDispositionList(container, items) {
  container.innerHTML = '';
  for (const item of items) {
    const row = document.createElement('div');
    row.className = 'disp-row';

    const head = document.createElement('div');
    head.className = 'disp-head';
    const label = document.createElement('span');
    label.className = 'disp-label';
    label.textContent = item.label;
    const badge = document.createElement('span');
    badge.className = badgeClass(item.disposition);
    badge.textContent = item.disposition;
    head.append(label, badge);

    const detail = document.createElement('div');
    detail.className = 'disp-detail';
    detail.textContent = item.detail;

    row.append(head, detail);
    container.appendChild(row);
  }
}

async function refreshScreen2() {
  showError('');
  el.activeRuleBanner.textContent = `Active rule: ${state.ruleSpec.summary}`;

  try {
    if (!state.rejectorPeer) {
      const rejOrigin = new URL(state.config.rejectorOrigin).origin;
      runtime.grantOriginConsent(rejOrigin);
      state.rejectorPeer = await runtime.loadPeer(state.config.rejectorOrigin);
    }
    const { proposal } = await runtime.negotiateWithPeer(state.rejectorPeer, state.board, state.ruleSpec);
    state.rejectorProposal = proposal;
    el.rejectorName.textContent = proposal.destinationName;
    el.rejectorOrigin.textContent = `${state.rejectorPeer.origin} · Profile 0.2`;
    el.rejectorConsequence.textContent = proposal.consequence;
    renderDispositionList(el.rejectorItems, proposal.items);

    if (state.connectedPeer) {
      await negotiateConnectedPeer(state.connectedPeer);
    }
  } catch (err) {
    showError(err.message);
  }
}

async function negotiateConnectedPeer(peer) {
  const { proposal } = await runtime.negotiateWithPeer(peer, state.board, state.ruleSpec);
  state.connectedProposal = proposal;
  state.commitReceipt = null;
  el.commitReceipt.classList.add('hidden');
  el.freezeCheckResult.textContent = '';

  el.connectedName.textContent = proposal.destinationName;
  el.connectedOrigin.textContent = `${peer.origin} · Profile 0.2 · Added by URL at runtime`;
  el.connectedStatusBadge.className = proposal.canApproveCommit
    ? 'badge preserved'
    : proposal.backendMode === 'STATIC_MANIFEST_ONLY'
      ? 'badge translated'
      : 'badge blocked';
  el.connectedStatusBadge.textContent = proposal.canApproveCommit
    ? 'Rule Supported'
    : proposal.backendMode === 'STATIC_MANIFEST_ONLY'
      ? 'Proposal Verified (No Live Server)'
      : 'Blocked';

  el.backendModeNote.textContent =
    proposal.backendMode === 'LOCAL_SANDBOX_FIXTURE'
      ? 'Backend mode: LOCAL_SANDBOX_FIXTURE (separate destination server running the compiled YouTrack Issue.onChange JS rule via VM; live JetBrains YouTrack credentials pending).'
      : proposal.backendMode === 'STATIC_MANIFEST_ONLY'
        ? 'Backend mode: STATIC_MANIFEST_ONLY (cross-origin Profile 0.2 negotiation and native rule preview ran live in-browser; attach a deployed peers/youtrack-peer HTTPS URL backed by YouTrack Cloud for live isolated writes).'
        : 'Backend mode: YOUTRACK_LIVE (real isolated JetBrains YouTrack project provisioned via scoped server token; native workflow uploaded and attached via official youtrack-app CLI).';

  el.connectedConsequence.textContent = proposal.consequence;
  renderDispositionList(el.connectedItems, proposal.items);
  el.compiledRuleCode.textContent = proposal.compiledArtifact?.ruleSourcePreview || 'No native rule artifact.';
  el.approveCommitBtn.disabled = !proposal.canApproveCommit;

  el.connectedEmpty.classList.add('hidden');
  el.connectedContent.classList.remove('hidden');
}

async function connectPeerUrl(rawUrl) {
  showError('');
  const prevBtnText = el.connectPeerBtn.textContent;
  el.connectPeerBtn.disabled = true;
  el.connectPeerBtn.textContent = 'Connecting...';
  try {
    const peer = await runtime.loadPeer(rawUrl);
    state.connectedPeer = peer;
    await negotiateConnectedPeer(peer);
  } catch (err) {
    if (err instanceof ConsentRequiredError) {
      state.pendingPeerUrl = rawUrl;
      el.consentOrigin.textContent = err.origin;
      el.consentDialog.showModal();
      return;
    }
    showError(err.message);
  } finally {
    el.connectPeerBtn.disabled = false;
    el.connectPeerBtn.textContent = prevBtnText;
  }
}

el.consentCancel.addEventListener('click', () => {
  state.pendingPeerUrl = null;
  el.consentDialog.close();
});

el.consentAllow.addEventListener('click', async () => {
  const url = state.pendingPeerUrl;
  const origin = el.consentOrigin.textContent;
  el.consentDialog.close();
  if (!url) return;
  runtime.grantOriginConsent(origin);
  await connectPeerUrl(url);
});

el.connectForm.addEventListener('submit', async (evt) => {
  evt.preventDefault();
  await connectPeerUrl(el.peerUrlInput.value);
});

el.approveCommitBtn.addEventListener('click', async () => {
  showError('');
  if (!state.connectedPeer || !state.connectedProposal) return;
  const prevLabel = el.approveCommitBtn.textContent;
  el.approveCommitBtn.disabled = true;
  el.approveCommitBtn.textContent = 'Provisioning isolated workspace...';
  try {
    const receipt = await runtime.commitApprovedImport(
      state.connectedPeer,
      state.connectedProposal,
      state.board,
      state.ruleSpec
    );
    state.commitReceipt = receipt;
    el.receiptSummary.textContent =
      `Provisioned isolated workspace ${receipt.workspaceId} (${receipt.counts.importedCards} cards, ${receipt.counts.translatedSubtasks} subtasks, ${receipt.counts.dependencyLinks} dependency link). Import session ${receipt.sessionId} is now frozen read-only.`;
    el.openDestLink.href = receipt.workspaceUrl;
    el.openReadbackLink.href = receipt.readbackUrl;
    el.commitReceipt.classList.remove('hidden');
    el.approveCommitBtn.textContent = 'Committed (Session Read-Only)';
  } catch (err) {
    el.approveCommitBtn.disabled = false;
    el.approveCommitBtn.textContent = prevLabel;
    showError(err.message);
  }
});

el.testFreezeBtn.addEventListener('click', async () => {
  if (!state.commitReceipt) return;
  const result = await runtime.verifySessionFrozen(state.commitReceipt);
  el.freezeCheckResult.textContent = result.rejectedWith403
    ? `Verified: post-commit write returned HTTP 403 (${result.data.error || 'session frozen'}).`
    : `Unexpected status HTTP ${result.status}.`;
});

el.blockerToggle.addEventListener('change', () => {
  recomputeRule();
});

el.toScreen2.addEventListener('click', async () => {
  switchScreen(2);
  await refreshScreen2();
});

el.tab2.addEventListener('click', async () => {
  switchScreen(2);
  await refreshScreen2();
});

el.tab1.addEventListener('click', () => switchScreen(1));
el.backScreen1.addEventListener('click', () => switchScreen(1));

el.trelloUpload.addEventListener('change', async (evt) => {
  const file = evt.target.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    state.board = parseTrelloExport(JSON.parse(text));
    recomputeRule();
    showError('');
  } catch (err) {
    showError(`Could not parse uploaded Trello JSON: ${err.message}`);
  }
});

async function boot() {
  try {
    await runtime.bootLocalNetwork();
    try {
      const cfgRes = await fetch('./api/config');
      if (cfgRes.ok) {
        state.config = await cfgRes.json();
      }
    } catch {
      // Static HTTPS deployment has no Node /api/config endpoint.
    }
    if (!state.config) {
      state.config = {
        origin: window.location.origin,
        rejectorOrigin: STATIC_PUBLIC_REJECTOR_URL,
        routerMode: 'deterministic_in_browser_no_key',
        privacyDefault: 'schema_only_no_board_text'
      };
    }

    const fixtureRes = await fetch('./fixtures/trello-release-board.json');
    const rawTrello = await fixtureRes.json();
    state.board = parseTrelloExport(rawTrello);
    recomputeRule();
  } catch (err) {
    showError(`Startup error: ${err.message}`);
  }
}

boot();
