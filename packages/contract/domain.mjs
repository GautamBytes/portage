export const PORTAGE_CONTRACT_VERSION = '1.0.0';
export const WWAW_PROFILE_02 = 'worldwide-agentic-web-mvp/0.2';

// Pure-JS SHA-256 (works identically in browser ESM and Node.js with zero dependencies).
export function sha256Hex(input) {
  const bytes = new TextEncoder().encode(String(input));
  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];
  const H = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
  ];
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const W = new Uint32Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i += 1) W[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
      const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  return H.map((x) => x.toString(16).padStart(8, '0')).join('');
}

export function canonicalBoardFingerprint(boardOrPayload) {
  const boardName = String(boardOrPayload?.boardName ?? boardOrPayload?.name ?? '').trim();
  const lists = (Array.isArray(boardOrPayload?.lists) ? boardOrPayload.lists : []).map((l) => ({
    id: String(l.id || ''),
    name: String(l.name || '').trim()
  }));
  const cards = (Array.isArray(boardOrPayload?.cards) ? boardOrPayload.cards : []).map((c) => ({
    id: String(c.id || ''),
    name: String(c.name || '').trim(),
    listName: String(c.listName || '').trim(),
    labels: (Array.isArray(c.labels) ? c.labels : []).map((x) => String(x)),
    checklists: (Array.isArray(c.checklists) ? c.checklists : []).map((cl) => ({
      name: String(cl.name || '').trim(),
      items: (Array.isArray(cl.items) ? cl.items : []).map((it) => ({
        id: String(it.id || ''),
        name: String(it.name || '').trim(),
        complete: Boolean(it.complete)
      }))
    })),
    links: (Array.isArray(c.links) ? c.links : []).map((l) => ({
      type: String(l.type || ''),
      targetCardId: String(l.targetCardId || '')
    }))
  }));
  return sha256Hex(JSON.stringify({ boardName, lists, cards }));
}

export const SESSION_STATES = Object.freeze({
  IDLE: 'idle',
  NEGOTIATED: 'negotiated',
  APPROVED: 'approved',
  COMMITTED_READONLY: 'committed_readonly'
});

export class BoundaryValidationError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'BoundaryValidationError';
    this.statusCode = 400;
    this.details = details;
  }
}

export class SessionFrozenError extends Error {
  constructor(sessionId) {
    super(`Import session "${sessionId}" is frozen read-only after commit.`);
    this.name = 'SessionFrozenError';
    this.statusCode = 403;
    this.sessionId = sessionId;
  }
}

export function parseTrelloExport(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new BoundaryValidationError('Trello export must be a JSON object.');
  }
  if (!Array.isArray(raw.lists) || !Array.isArray(raw.cards)) {
    throw new BoundaryValidationError('Trello export requires lists[] and cards[] arrays.');
  }

  const listById = new Map();
  const lists = raw.lists
    .filter((l) => l && typeof l.id === 'string' && typeof l.name === 'string' && !l.closed)
    .sort((a, b) => (a.pos ?? 0) - (b.pos ?? 0))
    .map((l) => {
      const normalized = { id: l.id, name: l.name.trim() };
      listById.set(normalized.id, normalized.name);
      return normalized;
    });

  if (lists.length === 0) {
    throw new BoundaryValidationError('Trello export must contain at least one open list.');
  }

  const labelById = new Map();
  for (const label of Array.isArray(raw.labels) ? raw.labels : []) {
    if (label && typeof label.id === 'string') {
      labelById.set(label.id, (label.name || label.color || 'unlabeled').trim());
    }
  }

  const checklistsByCard = new Map();
  for (const checklist of Array.isArray(raw.checklists) ? raw.checklists : []) {
    if (!checklist || typeof checklist.idCard !== 'string') continue;
    const items = (Array.isArray(checklist.checkItems) ? checklist.checkItems : [])
      .sort((a, b) => (a.pos ?? 0) - (b.pos ?? 0))
      .map((item) => ({
        id: String(item.id),
        name: String(item.name || '').trim(),
        complete: item.state === 'complete'
      }));
    const existing = checklistsByCard.get(checklist.idCard) || [];
    existing.push({
      id: String(checklist.id),
      name: String(checklist.name || 'Checklist').trim(),
      items
    });
    checklistsByCard.set(checklist.idCard, existing);
  }

  const openCards = raw.cards.filter((c) => c && typeof c.id === 'string' && !c.closed);
  const cardByShortUrl = new Map();
  for (const card of openCards) {
    if (typeof card.shortUrl === 'string' && card.shortUrl.trim()) {
      cardByShortUrl.set(card.shortUrl.trim(), card.id);
    }
  }

  const cards = openCards.map((c) => {
    const checklists = checklistsByCard.get(c.id) || [];
    const links = [];
    for (const att of Array.isArray(c.attachments) ? c.attachments : []) {
      const url = typeof att?.url === 'string' ? att.url.trim() : '';
      const targetId = cardByShortUrl.get(url);
      if (targetId && targetId !== c.id) {
        links.push({
          type: 'blocked_by',
          targetCardId: targetId,
          label: String(att.name || 'Linked card').trim()
        });
      }
    }
    const labels = (Array.isArray(c.idLabels) ? c.idLabels : [])
      .map((id) => labelById.get(id))
      .filter(Boolean);
    return {
      id: c.id,
      idShort: c.idShort ?? null,
      name: String(c.name || '').trim(),
      desc: String(c.desc || '').trim(),
      listId: c.idList,
      listName: listById.get(c.idList) || 'Unknown',
      labels,
      checklists,
      links
    };
  });

  if (cards.length === 0) {
    throw new BoundaryValidationError('Trello export must contain at least one open card.');
  }

  return {
    id: String(raw.id || 'board_unknown'),
    name: String(raw.name || 'Untitled Board').trim(),
    lists,
    cards
  };
}

export function buildUserRuleSpec(board, options = {}) {
  const candidate =
    board.cards.find((c) => c.id === options.targetCardId) ||
    board.cards.find((c) => c.checklists.some((cl) => cl.items.length > 0)) ||
    board.cards[0];

  if (!candidate) {
    throw new BoundaryValidationError('No target release card available on source board.');
  }

  const targetListName = String(options.targetListName || 'Ready').trim();
  const hasTargetList = board.lists.some((l) => l.name.toLowerCase() === targetListName.toLowerCase());
  if (!hasTargetList) {
    throw new BoundaryValidationError(`Target list "${targetListName}" does not exist on source board.`);
  }

  const requireLinkedBlockerClosed = Boolean(options.requireLinkedBlockerClosed);
  const blockerLink = candidate.links.find((l) => l.type === 'blocked_by') || null;
  if (requireLinkedBlockerClosed && !blockerLink) {
    throw new BoundaryValidationError('Linked blocker condition enabled, but target card has no linked blocker.');
  }

  const reviewItemCount = candidate.checklists.reduce((sum, cl) => sum + cl.items.length, 0);
  if (reviewItemCount === 0) {
    throw new BoundaryValidationError('Target release card must have at least one review checklist item.');
  }

  const enableRegressionGuard = Boolean(options.enableRegressionGuard);
  const enableCriticalBugTriage = Boolean(options.enableCriticalBugTriage);
  const triageRole = String(options.triageRole || 'oncall-triage').trim() || 'oncall-triage';
  const triageLabels = Array.isArray(options.triageLabels) && options.triageLabels.length > 0
    ? options.triageLabels.map((l) => String(l).trim().toLowerCase()).filter(Boolean)
    : ['bug', 'p1'];

  const summaryParts = [
    requireLinkedBlockerClosed
      ? `Move release card to ${targetListName} only when all ${reviewItemCount} review items are complete AND the linked blocker is closed.`
      : `Move release card to ${targetListName} when all ${reviewItemCount} review items are complete.`
  ];
  if (enableRegressionGuard) {
    summaryParts.push(`If a prerequisite reopens while ${targetListName}, return to In Review and flag regression-risk (shipped Done stays Done).`);
  }
  if (enableCriticalBugTriage) {
    summaryParts.push(`Assign unowned ${triageLabels.join(' + ')} bugs to mapped ${triageRole} owner, preserve existing owners, and fail closed if unmapped.`);
  }

  const spec = {
    family: 'release_readiness_gate',
    declaredBy: 'user',
    targetCardId: candidate.id,
    targetListName,
    reviewListName: 'In Review',
    closedListName: 'Done',
    requireAllReviewItemsComplete: true,
    requireLinkedBlockerClosed,
    blockerCardId: requireLinkedBlockerClosed ? blockerLink.targetCardId : null,
    summary: summaryParts.join(' ')
  };

  if (enableRegressionGuard) {
    spec.regressionGuard = {
      enabled: true,
      family: 'release_regression_guard',
      revertToState: 'In Review',
      riskTag: 'regression-risk',
      preserveDone: true
    };
  }

  if (enableCriticalBugTriage) {
    spec.criticalBugTriage = {
      enabled: true,
      family: 'critical_bug_triage',
      triggerLabels: triageLabels,
      targetRole: triageRole,
      assignedTag: 'triage:assigned',
      preserveExistingOwner: true,
      failClosedOnMissingMapping: true
    };
  }

  return spec;
}

// Strips all private board text so LLM routers and schema negotiators never see private card content by default.
export function toSchemaMetadata(board, ruleSpec) {
  const targetCard = board.cards.find((c) => c.id === ruleSpec.targetCardId);
  const totalChecklists = board.cards.reduce((sum, c) => sum + c.checklists.length, 0);
  const totalChecklistItems = board.cards.reduce(
    (sum, c) => sum + c.checklists.reduce((s, cl) => s + cl.items.length, 0),
    0
  );
  const totalCardLinks = board.cards.reduce((sum, c) => sum + c.links.length, 0);
  const uniqueLabelCount = new Set(board.cards.flatMap((c) => c.labels)).size;

  const predicates = ['all_review_items_complete'];
  if (ruleSpec.requireLinkedBlockerClosed) {
    predicates.push('linked_blocker_closed');
  }
  if (ruleSpec.regressionGuard?.enabled) {
    predicates.push('regression_guard_on_reopen');
  }

  const schema = {
    contractVersion: PORTAGE_CONTRACT_VERSION,
    privacyMode: 'schema_only_no_board_text',
    sourceFormat: 'trello_json_v1',
    boardFingerprint: canonicalBoardFingerprint(board),
    boardStats: {
      listCount: board.lists.length,
      stateColumns: board.lists.map((l) => l.name),
      cardCount: board.cards.length,
      checklistCount: totalChecklists,
      checklistItemCount: totalChecklistItems,
      cardLinkCount: totalCardLinks,
      uniqueLabelCount
    },
    targetCardShape: {
      hasChecklist: Boolean(targetCard && targetCard.checklists.length > 0),
      reviewItemCount: targetCard
        ? targetCard.checklists.reduce((s, cl) => s + cl.items.length, 0)
        : 0,
      hasLinkedBlocker: Boolean(targetCard && targetCard.links.some((l) => l.type === 'blocked_by'))
    },
    userDeclaredRule: {
      family: ruleSpec.family,
      declaredBy: ruleSpec.declaredBy,
      predicates,
      action: { type: 'move_state', targetState: ruleSpec.targetListName },
      reviewState: ruleSpec.reviewListName || 'In Review',
      closedState: ruleSpec.closedListName
    }
  };

  if (ruleSpec.regressionGuard?.enabled || ruleSpec.criticalBugTriage?.enabled) {
    schema.optionalRules = {};
    if (ruleSpec.regressionGuard?.enabled) {
      schema.optionalRules.regressionGuard = {
        enabled: true,
        family: 'release_regression_guard',
        revertToState: ruleSpec.regressionGuard.revertToState || 'In Review',
        riskTag: ruleSpec.regressionGuard.riskTag || 'regression-risk',
        preserveDone: true
      };
    }
    if (ruleSpec.criticalBugTriage?.enabled) {
      schema.optionalRules.criticalBugTriage = {
        enabled: true,
        family: 'critical_bug_triage',
        triggerLabels: [...ruleSpec.criticalBugTriage.triggerLabels],
        targetRole: ruleSpec.criticalBugTriage.targetRole,
        assignedTag: ruleSpec.criticalBugTriage.assignedTag || 'triage:assigned',
        preserveExistingOwner: true,
        failClosedOnMissingMapping: true
      };
    }
  }

  return schema;
}

// Restricts payload to only the designated board fields required for approved commit.
export function toDesignatedCommitPayload(board, ruleSpec) {
  const payload = {
    contractVersion: PORTAGE_CONTRACT_VERSION,
    boardName: board.name,
    lists: board.lists.map((l) => ({ id: l.id, name: l.name })),
    cards: board.cards.map((c) => ({
      id: c.id,
      name: c.name,
      listName: c.listName,
      labels: [...c.labels],
      checklists: c.checklists.map((cl) => ({
        name: cl.name,
        items: cl.items.map((item) => ({
          id: item.id,
          name: item.name,
          complete: item.complete
        }))
      })),
      links: c.links.map((l) => ({
        type: l.type,
        targetCardId: l.targetCardId
      }))
    })),
    ruleSpec: {
      family: ruleSpec.family,
      declaredBy: ruleSpec.declaredBy,
      targetCardId: ruleSpec.targetCardId,
      targetListName: ruleSpec.targetListName,
      reviewListName: ruleSpec.reviewListName || 'In Review',
      closedListName: ruleSpec.closedListName,
      requireAllReviewItemsComplete: ruleSpec.requireAllReviewItemsComplete,
      requireLinkedBlockerClosed: ruleSpec.requireLinkedBlockerClosed,
      blockerCardId: ruleSpec.blockerCardId
    }
  };
  if (ruleSpec.regressionGuard?.enabled) {
    payload.ruleSpec.regressionGuard = { ...ruleSpec.regressionGuard };
  }
  if (ruleSpec.criticalBugTriage?.enabled) {
    payload.ruleSpec.criticalBugTriage = {
      ...ruleSpec.criticalBugTriage,
      triggerLabels: [...ruleSpec.criticalBugTriage.triggerLabels]
    };
  }
  return payload;
}

export class ImportSession {
  constructor(id) {
    this.id = id;
    this.state = SESSION_STATES.IDLE;
    this.peerOrigin = null;
    this.proposalHash = null;
    this.commitResult = null;
  }

  markNegotiated(peerOrigin, proposalHash) {
    this.assertWritable();
    this.peerOrigin = peerOrigin;
    this.proposalHash = proposalHash;
    this.state = SESSION_STATES.NEGOTIATED;
  }

  approve() {
    this.assertWritable();
    if (this.state !== SESSION_STATES.NEGOTIATED) {
      throw new BoundaryValidationError('Session must be negotiated before approval.');
    }
    this.state = SESSION_STATES.APPROVED;
  }

  freezeAfterCommit(commitResult) {
    this.assertWritable();
    if (this.state !== SESSION_STATES.APPROVED) {
      throw new BoundaryValidationError('Session must be explicitly approved before commit.');
    }
    this.commitResult = commitResult;
    this.state = SESSION_STATES.COMMITTED_READONLY;
    return this.commitResult;
  }

  assertWritable() {
    if (this.state === SESSION_STATES.COMMITTED_READONLY) {
      throw new SessionFrozenError(this.id);
    }
  }
}

export function validateProfile02Manifest(manifest) {
  const errors = [];
  if (!manifest || typeof manifest !== 'object') {
    return { valid: false, errors: ['Manifest must be a JSON object.'] };
  }
  if (manifest.profile !== WWAW_PROFILE_02) {
    errors.push(`Expected profile "${WWAW_PROFILE_02}", got "${manifest.profile}".`);
  }
  if (!manifest.brand || typeof manifest.brand.name !== 'string' || !manifest.brand.name.trim()) {
    errors.push('Manifest requires brand.name.');
  }
  if (!Array.isArray(manifest.networks) || manifest.networks.length === 0) {
    errors.push('Manifest requires a non-empty networks[] array.');
  } else {
    for (const net of manifest.networks) {
      if (!net.name || !net.front_man || !net.hocon) {
        errors.push('Each network entry requires name, front_man, and hocon path.');
      }
    }
  }
  if (manifest.portage_adapter) {
    const pa = manifest.portage_adapter;
    if (pa.contract_version !== PORTAGE_CONTRACT_VERSION) {
      errors.push(`Unsupported portage_adapter.contract_version "${pa.contract_version}".`);
    }
    if (!pa.endpoints?.propose) {
      errors.push('portage_adapter requires endpoints.propose.');
    }
  }
  return { valid: errors.length === 0, errors };
}

export function validateProfile02Network(network) {
  const errors = [];
  if (!network || typeof network !== 'object') {
    return { valid: false, errors: ['Network JSON must be an object.'] };
  }
  if (!Array.isArray(network.tools) || network.tools.length === 0) {
    errors.push('Network JSON requires a non-empty tools[] array.');
  } else {
    for (const node of network.tools) {
      if (typeof node.name !== 'string' || typeof node.instructions !== 'string') {
        errors.push('Each agent tool node requires name and instructions.');
      }
    }
  }
  return { valid: errors.length === 0, errors };
}
