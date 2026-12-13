export const PORTAGE_CONTRACT_VERSION = '1.0.0';
export const WWAW_PROFILE_02 = 'worldwide-agentic-web-mvp/0.2';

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

  return {
    family: 'release_readiness_gate',
    declaredBy: 'user',
    targetCardId: candidate.id,
    targetListName,
    closedListName: 'Done',
    requireAllReviewItemsComplete: true,
    requireLinkedBlockerClosed,
    blockerCardId: requireLinkedBlockerClosed ? blockerLink.targetCardId : null,
    summary: requireLinkedBlockerClosed
      ? `Move release card to ${targetListName} only when all ${reviewItemCount} review items are complete AND the linked blocker is closed.`
      : `Move release card to ${targetListName} when all ${reviewItemCount} review items are complete.`
  };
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

  return {
    contractVersion: PORTAGE_CONTRACT_VERSION,
    privacyMode: 'schema_only_no_board_text',
    sourceFormat: 'trello_json_v1',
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
      closedState: ruleSpec.closedListName
    }
  };
}

// Restricts payload to only the designated board fields required for approved commit.
export function toDesignatedCommitPayload(board, ruleSpec) {
  return {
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
      closedListName: ruleSpec.closedListName,
      requireAllReviewItemsComplete: ruleSpec.requireAllReviewItemsComplete,
      requireLinkedBlockerClosed: ruleSpec.requireLinkedBlockerClosed,
      blockerCardId: ruleSpec.blockerCardId
    }
  };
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
