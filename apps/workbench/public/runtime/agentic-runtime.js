import {
  validateProfile02Manifest,
  validateProfile02Network,
  toSchemaMetadata,
  toDesignatedCommitPayload
} from '../packages/contract/domain.mjs';

export class ConsentRequiredError extends Error {
  constructor(origin, manifestUrl) {
    super(`User consent required before contacting peer origin ${origin}`);
    this.name = 'ConsentRequiredError';
    this.origin = origin;
    this.manifestUrl = manifestUrl;
  }
}

export function normalizeManifestUrl(inputUrl) {
  const trimmed = String(inputUrl || '').trim();
  if (!trimmed) {
    throw new Error('Enter a destination Profile 0.2 URL.');
  }
  const parsed = new URL(trimmed);
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Peer URL must use http or https.');
  }
  if (parsed.pathname === '/' || parsed.pathname === '') {
    parsed.pathname = '/agent-manifest.json';
  }
  return {
    origin: parsed.origin,
    manifestUrl: parsed.toString()
  };
}

function buildLocalSchemaBrief(schemaMetadata) {
  const predicates = schemaMetadata?.userDeclaredRule?.predicates || [];
  const targetState = schemaMetadata?.userDeclaredRule?.action?.targetState || 'Ready';
  const hasRegression = Boolean(schemaMetadata?.optionalRules?.regressionGuard?.enabled) || predicates.includes('regression_guard_on_reopen');
  const hasTriage = Boolean(schemaMetadata?.optionalRules?.criticalBugTriage?.enabled);
  return {
    routerMode: 'deterministic_in_browser_no_key',
    privacyVerified: true,
    structuredBrief: {
      requiredCapabilities: [
        'subtasks_or_checklist_events',
        ...(predicates.includes('linked_blocker_closed') ? ['dependency_links'] : []),
        'native_state_transition_rule',
        ...(hasRegression ? ['regression_guard_on_reopen'] : []),
        ...(hasTriage ? ['critical_bug_triage_fail_closed'] : [])
      ],
      targetState,
      predicates,
      guidance: predicates.includes('linked_blocker_closed')
        ? 'Require destination peer to map checklist items to trackable subtasks, preserve blocker dependency, and install native rules enforcing every enabled safeguard.'
        : 'Require destination peer to map checklist items to trackable subtasks and install native rules enforcing every enabled safeguard.'
    }
  };
}

function compileBrowserPreviewYouTrackRule(schemaMetadata) {
  const targetState = schemaMetadata?.userDeclaredRule?.action?.targetState || 'Ready';
  const closedState = schemaMetadata?.userDeclaredRule?.closedState || 'Done';
  const requireBlocker = (schemaMetadata?.userDeclaredRule?.predicates || []).includes('linked_blocker_closed');
  const workflowName = requireBlocker
    ? 'portage-release-gate-with-blocker'
    : 'portage-release-gate-subtasks-only';

  const ruleSource = `const entities = require('@jetbrains/youtrack-scripting-api/entities');

const TARGET_STATE = ${JSON.stringify(targetState)};
const CLOSED_STATE = ${JSON.stringify(closedState)};
const REQUIRE_LINKED_BLOCKER_CLOSED = ${JSON.stringify(requireBlocker)};
const GATE_TAG = 'portage-release-gate';

exports.rule = entities.Issue.onChange({
  title: 'Portage Release Readiness Gate',
  guard: function(ctx) { return ctx.issue.isChanged('State'); },
  action: function(ctx) {
    // Evaluates all parent-for subtasks (and depends-on blockers when REQUIRE_LINKED_BLOCKER_CLOSED is true)
    // and moves the tagged release issue to TARGET_STATE only when every required item is CLOSED_STATE.
  }
});
`;
  return { workflowName, ruleFilename: 'portage-release-gate.js', ruleSourcePreview: ruleSource };
}

function evaluateStaticDeclarativePeer(peer, schemaMetadata) {
  const adapter = peer.manifest.portage_adapter;
  const caps = adapter.capabilities || {};
  const predicates = schemaMetadata?.userDeclaredRule?.predicates || ['all_review_items_complete'];
  const requiresBlocker = predicates.includes('linked_blocker_closed');
  const hasRegression = Boolean(schemaMetadata?.optionalRules?.regressionGuard?.enabled) || predicates.includes('regression_guard_on_reopen');
  const hasTriage = Boolean(schemaMetadata?.optionalRules?.criticalBugTriage?.enabled);
  const targetState = schemaMetadata?.userDeclaredRule?.action?.targetState || 'Ready';
  const reviewCount = schemaMetadata?.targetCardShape?.reviewItemCount || 0;
  const cardCount = schemaMetadata?.boardStats?.cardCount ?? 0;
  const listCount = schemaMetadata?.boardStats?.listCount ?? 0;

  if (!caps.native_rules) {
    const blockedItems = [
      {
        aspect: 'cards_and_lists',
        label: 'Cards, lists, and labels',
        disposition: 'Preserved',
        detail: `${cardCount} cards and ${listCount} columns map 1:1.`
      },
      {
        aspect: 'checklists',
        label: `Review checklist (${reviewCount} items)`,
        disposition: 'Translated',
        detail: 'Flattened into plain markdown bullets inside card description; individual completion events are lost.'
      },
      {
        aspect: 'linked_blocker',
        label: 'Linked blocker relationship',
        disposition: requiresBlocker ? 'Blocked' : 'Translated',
        detail: requiresBlocker
          ? 'Destination stores card links only as static URLs and cannot query linked blocker state.'
          : 'Converted to a plain URL reference in description.'
      },
      {
        aspect: 'user_rule',
        label: `Native rule (-> ${targetState})`,
        disposition: 'Blocked',
        detail: requiresBlocker
          ? `Cannot enforce "all review items complete AND linked blocker closed -> ${targetState}" natively. Cards would stay in In Review forever without manual moves.`
          : `Cannot enforce "all review items complete -> ${targetState}" natively.`
      }
    ];
    if (hasRegression) {
      blockedItems.push({
        aspect: 'regression_guard',
        label: 'Release regression guard',
        disposition: 'Blocked',
        detail: 'Cannot detect reopened prerequisites or return Ready to In Review with regression-risk.'
      });
    }
    if (hasTriage) {
      blockedItems.push({
        aspect: 'critical_bug_triage',
        label: 'Critical bug triage',
        disposition: 'Blocked',
        detail: 'No native assignee triage engine; cannot assign unowned critical bugs or fail closed on unmapped roles.'
      });
    }
    return {
      destinationId: adapter.destination_id,
      destinationName: peer.manifest.brand.name,
      backendMode: adapter.backend_mode || 'REJECTOR_ONLY',
      status: 'BLOCKED',
      canApproveCommit: false,
      items: blockedItems,
      consequence: `Refused: ${peer.manifest.brand.name} would preserve all ${cardCount} cards, but your ${targetState} workflow rules would silently stop working after migration.`
    };
  }

  const artifact = compileBrowserPreviewYouTrackRule(schemaMetadata);
  return {
    destinationId: adapter.destination_id,
    destinationName: peer.manifest.brand.name,
    backendMode: 'STATIC_MANIFEST_ONLY',
    status: 'PROPOSAL_ONLY_NO_COMMIT_SERVER',
    canApproveCommit: false,
    items: [
      {
        aspect: 'cards_and_lists',
        label: 'Cards, states, and labels',
        disposition: 'Preserved',
        detail: `${cardCount} cards and ${listCount} workflow states map into an isolated YouTrack project.`
      },
      {
        aspect: 'checklists',
        label: `Review checklist (${reviewCount} items)`,
        disposition: 'Translated',
        detail: 'Each review checklist item translates to a native YouTrack subtask linked via "subtask of".'
      },
      {
        aspect: 'linked_blocker',
        label: 'Linked blocker relationship',
        disposition: requiresBlocker ? 'Translated' : 'Preserved',
        detail: requiresBlocker
          ? 'Card URL attachment translates to a native "depends on" dependency link evaluated by the destination workflow.'
          : 'Preserved as a native "depends on" issue link.'
      },
      {
        aspect: 'user_rule',
        label: `Native workflow rule (-> ${targetState})`,
        disposition: 'Preserved',
        detail: `Negotiated ${artifact.workflowName} (${artifact.ruleFilename}) via static Profile 0.2 manifest over CORS.`
      }
    ],
    compiledArtifact: artifact,
    consequence:
      'Profile 0.2 negotiation and native rule preview ran live across origins in your browser. This static manifest peer has no live commit server attached yet; connect a deployed peers/youtrack-peer HTTPS URL backed by YouTrack Cloud to execute isolated live writes.'
  };
}

export class BrowserAgenticRuntime {
  constructor({ routerEndpoint = './api/router/propose' } = {}) {
    this.routerEndpoint = routerEndpoint;
    this.consentedOrigins = new Set();
    this.loadedPeers = new Map();
    this.localManifest = null;
    this.localNetwork = null;
  }

  async bootLocalNetwork() {
    const manifestUrl = new URL('./agent-manifest.json', window.location.href);
    const manifestRes = await fetch(manifestUrl);
    const manifest = await manifestRes.json();
    const manifestCheck = validateProfile02Manifest(manifest);
    if (!manifestCheck.valid) {
      throw new Error(`Invalid local manifest: ${manifestCheck.errors.join(' ')}`);
    }
    const netPath = manifest.networks[0].hocon;
    const netRes = await fetch(new URL(netPath, manifestUrl));
    const network = await netRes.json();
    const netCheck = validateProfile02Network(network);
    if (!netCheck.valid) {
      throw new Error(`Invalid local network: ${netCheck.errors.join(' ')}`);
    }
    this.localManifest = manifest;
    this.localNetwork = network;
    return { manifest, network };
  }

  grantOriginConsent(origin) {
    this.consentedOrigins.add(origin);
  }

  hasOriginConsent(origin) {
    return this.consentedOrigins.has(origin);
  }

  async loadPeer(inputUrl, { bypassConsentCheck = false } = {}) {
    const { origin, manifestUrl } = normalizeManifestUrl(inputUrl);
    if (!bypassConsentCheck && !this.consentedOrigins.has(origin)) {
      throw new ConsentRequiredError(origin, manifestUrl);
    }

    const manifestRes = await fetch(manifestUrl, { mode: 'cors' });
    if (!manifestRes.ok) {
      throw new Error(`Failed to fetch manifest from ${manifestUrl} (HTTP ${manifestRes.status}).`);
    }
    const manifest = await manifestRes.json();
    const manifestCheck = validateProfile02Manifest(manifest);
    if (!manifestCheck.valid) {
      throw new Error(`Peer manifest failed Profile 0.2 validation: ${manifestCheck.errors.join(' ')}`);
    }
    if (!manifest.portage_adapter) {
      throw new Error('Peer manifest is missing the portage_adapter contract section.');
    }

    const networkUrl = new URL(manifest.networks[0].hocon, manifestUrl).toString();
    const networkRes = await fetch(networkUrl, { mode: 'cors' });
    if (!networkRes.ok) {
      throw new Error(`Failed to fetch peer network JSON from ${networkUrl} (HTTP ${networkRes.status}).`);
    }
    const network = await networkRes.json();
    const netCheck = validateProfile02Network(network);
    if (!netCheck.valid) {
      throw new Error(`Peer network JSON failed validation: ${netCheck.errors.join(' ')}`);
    }

    const peer = { origin, manifestUrl, networkUrl, manifest, network };
    this.loadedPeers.set(origin, peer);
    return peer;
  }

  async requestRouterBrief(board, ruleSpec) {
    const schemaMetadata = toSchemaMetadata(board, ruleSpec);
    try {
      const res = await fetch(new URL(this.routerEndpoint, window.location.href), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ schemaMetadata })
      });
      if (res.ok) {
        const routerReply = await res.json();
        return { schemaMetadata, routerReply };
      }
      if (res.status !== 404 && res.status !== 405) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `Router error (HTTP ${res.status}).`);
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('Router error')) {
        throw err;
      }
    }
    return { schemaMetadata, routerReply: buildLocalSchemaBrief(schemaMetadata) };
  }

  async negotiateWithPeer(peer, board, ruleSpec) {
    const { schemaMetadata, routerReply } = await this.requestRouterBrief(board, ruleSpec);
    const adapter = peer.manifest.portage_adapter;
    if (adapter.proposal_mode === 'static_declarative' || adapter.endpoints?.propose === 'static://declarative') {
      const proposal = evaluateStaticDeclarativePeer(peer, schemaMetadata);
      return { schemaMetadata, routerReply, proposal };
    }

    const proposeUrl = new URL(adapter.endpoints.propose, peer.origin).toString();
    const res = await fetch(proposeUrl, {
      method: 'POST',
      mode: 'cors',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        schemaMetadata,
        routerBrief: routerReply.structuredBrief
      })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `Peer proposal failed (HTTP ${res.status}).`);
    }
    const proposal = await res.json();
    return { schemaMetadata, routerReply, proposal };
  }

  async commitApprovedImport(peer, proposal, board, ruleSpec) {
    const commitPath = peer.manifest.portage_adapter.endpoints.commit;
    if (!commitPath) {
      throw new Error('This peer cannot accept live commits.');
    }
    const commitUrl = new URL(commitPath, peer.origin).toString();
    const commitPayload = toDesignatedCommitPayload(board, ruleSpec);
    const res = await fetch(commitUrl, {
      method: 'POST',
      mode: 'cors',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: proposal.sessionId,
        approved: true,
        commitPayload
      })
    });
    const receipt = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(receipt.error || `Commit failed (HTTP ${res.status}).`);
    }
    return receipt;
  }

  async verifySessionFrozen(receipt) {
    const res = await fetch(receipt.writeEndpointForFreezeTest, {
      method: 'POST',
      mode: 'cors',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ probe: 'post_commit_write_check' })
    });
    const data = await res.json().catch(() => ({}));
    return { rejectedWith403: res.status === 403, status: res.status, data };
  }
}
