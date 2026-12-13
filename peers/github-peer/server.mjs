import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  WWAW_PROFILE_02,
  PORTAGE_CONTRACT_VERSION,
  ImportSession,
  SessionFrozenError,
  parseTrelloExport,
  canonicalBoardFingerprint,
  toDesignatedCommitPayload
} from '../../packages/contract/domain.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APPROVED_SAMPLE_RAW = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../../fixtures/trello-release-board.json'), 'utf8')
);
export const APPROVED_SAMPLE_BOARD = parseTrelloExport(APPROVED_SAMPLE_RAW);
export const APPROVED_SAMPLE_FINGERPRINT = canonicalBoardFingerprint(APPROVED_SAMPLE_BOARD);
import { setCorsHeaders, sendJson, sendHtml, readJsonBody, createRateLimiter } from '../../packages/contract/http-utils.mjs';
import {
  GitHubLiveDriver,
  deriveReleaseStateFromGitHubIssue,
  deriveItemStateFromGitHubIssue
} from '../../drivers/github-live.mjs';
import {
  resolveGitHubTriageOwner,
  compileGitHubRuleBundle,
  evaluateGitHubRulesInMemory
} from './rule-compiler.mjs';
import { renderBoundedYouTrackProofPage } from '../youtrack-peer/proof-view.mjs';

const ALLOWED_TRIGGER_STATES = new Set(['Done', 'In Progress']);
const ALLOWED_STATE_REASONS = new Set(['completed', 'not_planned', 'duplicate']);

export function buildGitHubProposal(
  schemaMetadata,
  backendMode,
  { repo = '', configuredTriageLogin = '', allowCustomBoards = false } = {}
) {
  const predicates = schemaMetadata?.userDeclaredRule?.predicates || ['all_review_items_complete'];
  const requiresBlocker = predicates.includes('linked_blocker_closed');
  const targetState = schemaMetadata?.userDeclaredRule?.action?.targetState || 'Ready';
  const reviewState = schemaMetadata?.userDeclaredRule?.reviewState || 'In Review';
  const closedState = schemaMetadata?.userDeclaredRule?.closedState || 'Done';
  const reviewCount = schemaMetadata?.targetCardShape?.reviewItemCount || 0;
  const regressionGuard = schemaMetadata?.optionalRules?.regressionGuard?.enabled
    ? schemaMetadata.optionalRules.regressionGuard
    : predicates.includes('regression_guard_on_reopen')
      ? { enabled: true, revertToState: reviewState, riskTag: 'regression-risk', preserveDone: true }
      : null;
  const triageRule = schemaMetadata?.optionalRules?.criticalBugTriage?.enabled
    ? schemaMetadata.optionalRules.criticalBugTriage
    : null;

  const customBoardBlocked = !allowCustomBoards &&
    schemaMetadata?.boardFingerprint !== APPROVED_SAMPLE_FINGERPRINT;

  const mappedTriageLogin = triageRule
    ? resolveGitHubTriageOwner(triageRule.targetRole, { repo, configuredLogin: configuredTriageLogin, backendMode })
    : null;
  const triageBlocked = Boolean(triageRule && !mappedTriageLogin);

  const compiled = compileGitHubRuleBundle(
    {
      targetListName: targetState,
      reviewListName: reviewState,
      closedListName: closedState,
      requireLinkedBlockerClosed: requiresBlocker,
      regressionGuard,
      criticalBugTriage: triageRule
    },
    { mappedTriageLogin }
  );

  const items = [];
  if (customBoardBlocked) {
    items.push({
      aspect: 'public_sandbox_guard',
      label: 'Public sandbox privacy guard',
      disposition: 'Blocked',
      detail: 'Shared public GitHub sandbox accepts only the approved synthetic sample fixture so custom or private card text is never published to a public repo. Reset to the sample board or connect an authorized owned destination.'
    });
  } else if (!allowCustomBoards) {
    items.push({
      aspect: 'public_sandbox_guard',
      label: 'Public sandbox scope',
      disposition: 'Preserved',
      detail: 'Approved synthetic sample board verified by canonical SHA-256 fingerprint. Custom uploaded boards are blocked from posting to this shared public demo repo.'
    });
  }

  items.push(
    {
      aspect: 'cards_and_lists',
      label: 'Cards, states, and labels',
      disposition: 'Translated',
      detail: `${schemaMetadata?.boardStats?.cardCount ?? 0} cards map to milestone-scoped GitHub Issues; Ready maps to explicit label "${compiled.targetLabel}".`
    },
    {
      aspect: 'checklists',
      label: `Review checklist (${reviewCount} items)`,
      disposition: 'Translated',
      detail: 'Each review checklist item becomes a native GitHub sub-issue via /sub_issues; only closed with state_reason=completed counts as Done.'
    },
    {
      aspect: 'linked_blocker',
      label: 'Linked blocker relationship',
      disposition: requiresBlocker ? 'Translated' : 'Preserved',
      detail: requiresBlocker
        ? 'Blocker becomes a native GitHub /dependencies/blocked_by link; only state_reason=completed counts as YouTrack State=Done (not_planned/duplicate stay unmet).'
        : 'Preserved as a native GitHub /dependencies/blocked_by link (not gating Ready unless enabled).'
    },
    {
      aspect: 'user_rule',
      label: `Native workflow rule (-> ${compiled.targetLabel})`,
      disposition: 'Translated',
      detail: `Writes per-run rule data .portage/runs/<runId>.json (sha256 ${compiled.sha256.slice(0, 12)}) executed by the fixed auditable GitHub Actions workflow after Portage closes.`
    }
  );

  if (regressionGuard) {
    items.push({
      aspect: 'regression_guard',
      label: 'Release regression guard',
      disposition: 'Preserved',
      detail: `Reopening a real sub-issue or blocker removes "${compiled.targetLabel}", restores "${compiled.reviewLabel}", and flags "${compiled.riskLabel}". Unrelated reopens stay Ready and shipped Done stays Done.`
    });
  }

  if (triageRule) {
    items.push({
      aspect: 'critical_bug_triage',
      label: 'Critical bug triage',
      disposition: triageBlocked ? 'Blocked' : 'Translated',
      detail: triageBlocked
        ? `Fail closed: role "${triageRule.targetRole}" has no valid GitHub assignee mapping. Refusing to invent an owner.`
        : `Unowned ${(triageRule.triggerLabels || ['bug', 'p1']).join(' + ')} issues auto-assign to valid GitHub user "${mappedTriageLogin}" while preserving existing assignees.`
    });
  }

  const canApproveCommit = !customBoardBlocked && !triageBlocked;
  return {
    destinationId: 'github-native-peer',
    destinationName: 'GitHub Issues + Actions Peer',
    backendMode,
    status: canApproveCommit ? 'READY_FOR_APPROVAL' : 'BLOCKED',
    canApproveCommit,
    summary: customBoardBlocked
      ? 'Blocked: Shared public GitHub demo sandbox accepts only the approved synthetic sample fixture so private board text is never published publicly.'
      : triageBlocked
        ? `Blocked: Critical bug triage role "${triageRule.targetRole}" has no mapped GitHub assignee. Portage fails closed instead of guessing an owner.`
        : `Translates review items to native GitHub sub-issues, links blockers via blocked_by, writes per-run rule data, and runs natively via GitHub Actions after Portage closes.`,
    items,
    compiledArtifact: {
      workflowName: compiled.workflowName,
      ruleFilename: compiled.ruleFilename,
      sha256: compiled.sha256,
      requireLinkedBlockerClosed: compiled.requireLinkedBlockerClosed,
      enableRegressionGuard: compiled.enableRegressionGuard,
      enableCriticalBugTriage: compiled.enableCriticalBugTriage,
      mappedTriageLogin,
      ruleSourcePreview: compiled.ruleSourcePreview
    },
    consequence: customBoardBlocked
      ? 'Refused before approval: custom uploaded boards cannot publish text to this shared public GitHub demo repo. Reset to the sample board or connect an authorized owned destination.'
      : triageBlocked
        ? `Refused: GitHub peer has no valid assignee mapping for "${triageRule.targetRole}". Choose a mapped triage role or disable Critical bug triage.`
        : backendMode === 'GITHUB_LIVE'
          ? `Approved sample-only commit creates milestone-scoped issues, native sub-issues, and blocked_by dependencies in public sandbox repo ${repo}, commits .portage/runs/<runId>.json for the fixed GitHub Actions workflow, and freezes Portage’s import session to read-only.`
          : 'Approved sample-only commit creates an isolated local GitHub fixture workspace executing the GitHub rule evaluator natively, then freezes Portage’s import session to read-only.'
  };
}

export function evaluateGitHubProofTriggerGuard(proofRecord, issueId, state, stateReason = 'completed') {
  if (!proofRecord) {
    return { allowed: false, status: 404, error: 'Unknown proof session.' };
  }
  const cleanId = String(issueId || '').trim();
  const cleanState = String(state || '').trim();
  const cleanReason = String(stateReason || 'completed').trim();
  if (!ALLOWED_TRIGGER_STATES.has(cleanState)) {
    return { allowed: false, status: 400, error: 'Only "Done" or "In Progress" states are allowed on fixture triggers.' };
  }
  if (!ALLOWED_STATE_REASONS.has(cleanReason)) {
    return { allowed: false, status: 400, error: 'stateReason must be "completed", "not_planned", or "duplicate".' };
  }
  if (cleanId === String(proofRecord.releaseIssueId)) {
    return {
      allowed: false,
      status: 403,
      error: 'Direct mutation of the release card is forbidden. Only GitHub Actions native workflow can transition it to status:ready.'
    };
  }
  if (!proofRecord.allowedTriggerIds.has(cleanId)) {
    return {
      allowed: false,
      status: 403,
      error: `Issue "${cleanId}" is outside the bounded fixture trigger allowlist for run ${proofRecord.projectShortName}.`
    };
  }
  return { allowed: true, issueId: cleanId, state: cleanState, stateReason: cleanReason };
}

export function createGitHubPeerServer({
  port = Number(process.env.GITHUB_PEER_PORT || 4104),
  githubRepo = process.env.GITHUB_SANDBOX_REPO || 'GautamBytes/portage-gh-sandbox',
  githubToken = process.env.GITHUB_TOKEN || '',
  githubTriageLogin = process.env.GITHUB_TRIAGE_LOGIN || '',
  allowCustomBoards = process.env.GITHUB_ALLOW_CUSTOM_BOARDS === 'true',
  backendMode = process.env.GITHUB_SANDBOX_REPO && process.env.GITHUB_TOKEN
    ? 'GITHUB_LIVE'
    : process.env.GITHUB_TOKEN
      ? 'GITHUB_LIVE'
      : 'LOCAL_SANDBOX_FIXTURE'
} = {}) {
  const sessions = new Map();
  const proofSessions = new Map();
  const commitRateLimit = createRateLimiter({ windowMs: 60_000, maxRequests: 20 });
  const triggerRateLimit = createRateLimiter({ windowMs: 60_000, maxRequests: 60 });

  const liveDriver = backendMode === 'GITHUB_LIVE'
    ? new GitHubLiveDriver({ repo: githubRepo, token: githubToken })
    : null;

  function buildLocalSnapshot(record) {
    const rel = record.localState.releaseIssue;
    const targetState = record.targetState;
    const reviewState = record.reviewState;
    return {
      backendMode: 'LOCAL_SANDBOX_FIXTURE',
      destinationKind: 'github',
      proofMode: 'bounded_high_entropy_trigger_proxy',
      projectShortName: record.projectShortName,
      workspaceId: record.projectShortName,
      githubRepo,
      youtrackHost: `https://github.com/${githubRepo}`,
      youtrackProjectUrl: `https://github.com/${githubRepo}/issues`,
      actionsUrl: `https://github.com/${githubRepo}/actions`,
      boardName: record.boardName,
      workflow: {
        workflowName: record.workflowName,
        sha256: record.workflowSha256,
        requireLinkedBlockerClosed: record.requireLinkedBlockerClosed,
        enableRegressionGuard: record.enableRegressionGuard,
        enableCriticalBugTriage: record.enableCriticalBugTriage,
        mappedTriageLogin: record.mappedTriageLogin,
        targetState: record.targetState,
        targetLabel: record.targetLabel
      },
      counts: record.counts,
      allowedTriggerIds: [...record.allowedTriggerIds],
      releaseCard: {
        id: `#${rel.number}`,
        summary: rel.title,
        state: deriveReleaseStateFromGitHubIssue(rel, targetState, reviewState),
        tags: [...rel.labels],
        subtaskStates: record.localState.subIssues.map((s) => ({
          id: `#${s.number}`,
          summary: s.title,
          state: deriveItemStateFromGitHubIssue(s)
        })),
        blockerStates: record.localState.blockers.map((b) => ({
          id: `#${b.number}`,
          summary: b.title,
          state: deriveItemStateFromGitHubIssue(b)
        })),
        unrelatedStates: record.localState.unrelated.map((u) => ({
          id: `#${u.number}`,
          summary: u.title,
          state: deriveItemStateFromGitHubIssue(u)
        }))
      },
      triageIssues: record.localState.triageIssues.map((t) => ({
        id: `#${t.number}`,
        summary: t.title,
        state: t.state === 'open' ? 'Open' : 'Closed',
        tags: [...t.labels],
        assignee: t.assignees[0] || null,
        initialAssignee: t.initialAssignee || null
      })),
      triggerHistory: record.triggerHistory
    };
  }

  async function readLiveGitHubSnapshot(record) {
    const [releaseIssue, subIssues, blockers, unrelatedIssues, triageIssues] = await Promise.all([
      liveDriver.readIssue(record.releaseIssueNumber),
      liveDriver.readSubIssues(record.releaseIssueNumber),
      liveDriver.readBlockedBy(record.releaseIssueNumber),
      Promise.all((record.unrelatedNumbers || []).map((n) => liveDriver.readIssue(n))),
      Promise.all((record.triageNumbers || []).map((n) => liveDriver.readIssue(n)))
    ]);

    const releaseState = deriveReleaseStateFromGitHubIssue(releaseIssue, record.targetState, record.reviewState);
    const cleanTitle = (t) => String(t || '').replace(/^\[[^\]]+\]\s*/, '');

    return {
      backendMode: 'GITHUB_LIVE',
      destinationKind: 'github',
      proofMode: 'bounded_high_entropy_trigger_proxy',
      globalGuestEnabled: false,
      githubRepo: liveDriver.repo,
      youtrackHost: liveDriver.repoHtmlUrl,
      projectShortName: record.projectShortName,
      youtrackProjectUrl: record.releaseIssueUrl,
      actionsUrl: record.actionsUrl,
      latestActionsRunUrl: record.latestActionsRunUrl || record.actionsUrl,
      boardName: record.boardName,
      workflow: {
        workflowName: record.workflowName,
        sha256: record.workflowSha256,
        requireLinkedBlockerClosed: record.requireLinkedBlockerClosed,
        enableRegressionGuard: record.enableRegressionGuard,
        enableCriticalBugTriage: record.enableCriticalBugTriage,
        mappedTriageLogin: record.mappedTriageLogin,
        targetState: record.targetState,
        targetLabel: record.targetLabel
      },
      counts: record.counts,
      allowedTriggerIds: [...record.allowedTriggerIds],
      releaseCard: {
        id: `#${releaseIssue.number}`,
        url: releaseIssue.html_url,
        summary: cleanTitle(releaseIssue.title),
        state: releaseState,
        tags: (releaseIssue.labels || []).map((l) => l.name),
        verifiedLinks: [
          {
            linkType: 'sub_issues',
            direction: 'OUTWARD',
            issues: subIssues.map((s) => ({ id: `#${s.number}`, summary: cleanTitle(s.title), state: s.state, state_reason: s.state_reason }))
          },
          {
            linkType: 'blocked_by',
            direction: 'INWARD',
            issues: blockers.map((b) => ({ id: `#${b.number}`, summary: cleanTitle(b.title), state: b.state, state_reason: b.state_reason }))
          }
        ],
        subtaskStates: subIssues.map((s) => ({
          id: `#${s.number}`,
          url: s.html_url,
          summary: cleanTitle(s.title),
          state: deriveItemStateFromGitHubIssue(s)
        })),
        blockerStates: blockers.map((b) => ({
          id: `#${b.number}`,
          url: b.html_url,
          summary: cleanTitle(b.title),
          state: deriveItemStateFromGitHubIssue(b)
        })),
        unrelatedStates: unrelatedIssues.map((u) => ({
          id: `#${u.number}`,
          url: u.html_url,
          summary: cleanTitle(u.title),
          state: deriveItemStateFromGitHubIssue(u)
        }))
      },
      triageIssues: triageIssues.map((t) => ({
        id: `#${t.number}`,
        url: t.html_url,
        summary: cleanTitle(t.title),
        state: t.state === 'open' ? 'Open' : 'Closed',
        tags: (t.labels || []).map((l) => l.name),
        assignee: t.assignees?.[0]?.login || null,
        initialAssignee: record.triageMeta.get(t.number)?.initialAssignee || null
      })),
      triggerHistory: record.triggerHistory
    };
  }

  const server = http.createServer(async (req, res) => {
    setCorsHeaders(res);
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
    const host = req.headers.host || `127.0.0.1:${port}`;
    const origin = `${proto}://${host}`;
    const url = new URL(req.url || '/', origin);

    if (req.method === 'GET' && url.pathname === '/health') {
      sendJson(res, 200, {
        ok: true,
        service: 'github-peer',
        backendMode,
        proofRouteEnabled: true,
        githubConfigured: Boolean(liveDriver && liveDriver.configured),
        githubRepo: liveDriver ? liveDriver.repo : githubRepo
      });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/agent-manifest.json') {
      sendJson(res, 200, {
        profile: WWAW_PROFILE_02,
        brand: {
          name: 'GitHub Issues + Actions Peer',
          tagline: 'Separately hosted destination peer compiling sub-issues, blocked_by dependencies, and native GitHub Actions rules',
          origin,
          role: 'destination-peer'
        },
        networks: [
          {
            name: 'github_native_importer',
            front_man: 'github_behavior_compiler',
            hocon: './github-peer.network.json',
            description:
              'Proposes GitHub sub-issues, blocked_by dependencies, and fixed GitHub Actions rule configs from schema metadata.'
          }
        ],
        peer_policy: 'open',
        portage_adapter: {
          contract_version: PORTAGE_CONTRACT_VERSION,
          destination_id: 'github-native-peer',
          backend_mode: backendMode,
          capabilities: {
            subtasks: true,
            dependency_links: true,
            native_rules: true,
            regression_guard: true,
            critical_bug_triage: true
          },
          endpoints: {
            propose: '/api/adapter/propose',
            commit: '/api/adapter/commit',
            readback: '/api/adapter/sessions/{sessionId}/readback'
          }
        }
      });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/github-peer.network.json') {
      sendJson(res, 200, {
        profile: WWAW_PROFILE_02,
        network_name: 'github_native_importer',
        tools: [
          {
            name: 'github_behavior_compiler',
            instructions:
              'Accept schema-only Portage metadata. Propose translating review checklists to native GitHub sub-issues, blockers to blocked_by links, Ready to status:ready, and writing per-run rule data for the fixed GitHub Actions workflow. Fail closed on unmapped triage roles.',
            tools: ['compile_github_rule_config', 'commit_isolated_github_run']
          },
          {
            name: 'compile_github_rule_config',
            instructions: 'Deterministically emit .portage/runs/<runId>.json for the fixed auditable GitHub Actions workflow.'
          },
          {
            name: 'commit_isolated_github_run',
            instructions: 'Provision milestone-scoped issues in the disposable sandbox repo once approved, then freeze the import session to read-only.'
          }
        ]
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/adapter/propose') {
      try {
        const body = await readJsonBody(req);
        const schemaMetadata = body.schemaMetadata || body;
        const proposal = buildGitHubProposal(schemaMetadata, backendMode, {
          repo: githubRepo,
          configuredTriageLogin: githubTriageLogin,
          allowCustomBoards
        });
        const sessionId = `sess_${crypto.randomBytes(6).toString('hex')}`;
        const session = new ImportSession(sessionId);
        session.markNegotiated(origin, proposal.compiledArtifact.sha256);
        sessions.set(sessionId, session);
        sendJson(res, 200, {
          sessionId,
          sessionState: session.state,
          ...proposal
        });
      } catch (err) {
        sendJson(res, err.statusCode || 400, { error: err.message });
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/adapter/commit') {
      const limit = commitRateLimit(req);
      if (!limit.allowed) {
        sendJson(res, 429, { error: 'Commit rate limit exceeded.', retryAfterSeconds: limit.retryAfterSeconds });
        return;
      }
      try {
        const body = await readJsonBody(req);
        const sessionId = String(body.sessionId || '');
        const session = sessions.get(sessionId);
        if (!session) {
          sendJson(res, 404, { error: `Unknown import session "${sessionId}".` });
          return;
        }
        session.assertWritable();
        if (body.approved !== true) {
          sendJson(res, 400, { error: 'Explicit user approval (approved: true) is required before commit.' });
          return;
        }
        if (!body.commitPayload?.cards || !body.commitPayload?.ruleSpec) {
          sendJson(res, 400, { error: 'Designated commitPayload with cards and ruleSpec is required.' });
          return;
        }

        // Strict server-side canonical fixture check for the public demo sandbox (never trusts client flags).
        let effectiveCommitPayload = body.commitPayload;
        if (!allowCustomBoards) {
          const incomingFingerprint = canonicalBoardFingerprint(body.commitPayload);
          if (incomingFingerprint !== APPROVED_SAMPLE_FINGERPRINT) {
            sendJson(res, 403, {
              error: 'Shared public GitHub sandbox rejects custom board content. Only the approved synthetic sample fixture may be published to this public demo repository.',
              code: 'PublicSandboxCustomBoardBlocked'
            });
            return;
          }
          // Resolve board strings strictly from the server-loaded canonical sample fixture.
          effectiveCommitPayload = toDesignatedCommitPayload(APPROVED_SAMPLE_BOARD, body.commitPayload.ruleSpec);
        }

        const triageRule = effectiveCommitPayload.ruleSpec.criticalBugTriage;
        const mappedTriageLogin = triageRule?.enabled
          ? resolveGitHubTriageOwner(triageRule.targetRole, {
              repo: githubRepo,
              configuredLogin: githubTriageLogin,
              backendMode
            })
          : null;
        if (triageRule?.enabled && !mappedTriageLogin) {
          sendJson(res, 422, {
            error: `Fail closed: role "${triageRule.targetRole}" has no valid GitHub assignee mapping.`
          });
          return;
        }

        session.approve();
        const compiled = compileGitHubRuleBundle(effectiveCommitPayload.ruleSpec, { mappedTriageLogin });
        const proofToken = crypto.randomBytes(24).toString('base64url');
        if (proofSessions.size >= 200) {
          const oldest = proofSessions.keys().next().value;
          if (oldest) proofSessions.delete(oldest);
        }

        let commitReceipt;
        if (backendMode === 'GITHUB_LIVE' && liveDriver) {
          const live = await liveDriver.provisionBoardWorkspace(effectiveCommitPayload, compiled);
          const allowedTriggerIds = new Set([
            ...live.subtaskNumbers.map((n) => `#${n}`),
            ...live.blockerNumbers.map((n) => `#${n}`),
            ...live.unrelatedNumbers.map((n) => `#${n}`)
          ]);
          proofSessions.set(proofToken, {
            proofToken,
            isLive: true,
            projectShortName: live.projectShortName,
            milestoneNumber: live.milestoneNumber,
            milestoneTitle: live.milestoneTitle,
            boardName: effectiveCommitPayload.boardName,
            releaseIssueId: `#${live.releaseIssueNumber}`,
            releaseIssueNumber: live.releaseIssueNumber,
            releaseIssueUrl: live.releaseIssueUrl,
            actionsUrl: live.actionsUrl,
            latestActionsRunUrl: live.actionsUrl,
            subtaskNumbers: live.subtaskNumbers,
            blockerNumbers: live.blockerNumbers,
            unrelatedNumbers: live.unrelatedNumbers,
            allowedTriggerIds,
            counts: live.counts,
            workflowName: compiled.workflowName,
            workflowSha256: compiled.sha256,
            requireLinkedBlockerClosed: compiled.requireLinkedBlockerClosed,
            enableRegressionGuard: compiled.enableRegressionGuard,
            enableCriticalBugTriage: compiled.enableCriticalBugTriage,
            triageLabels: triageRule?.triggerLabels || ['bug', 'p1'],
            mappedTriageLogin: compiled.mappedTriageLogin,
            targetState: compiled.targetState,
            reviewState: compiled.reviewState,
            targetLabel: compiled.targetLabel,
            triageNumbers: [],
            triageMeta: new Map(),
            triggerHistory: []
          });

          commitReceipt = {
            sessionId,
            sessionState: 'committed_readonly',
            backendMode: 'GITHUB_LIVE',
            backendNotice: `Live GitHub Issues + Actions run ${live.projectShortName} provisioned in public repo ${live.repo} with native sub-issues, blocked_by link, and per-run rule config.`,
            workspaceId: live.projectShortName,
            workspaceUrl: `${origin}/proof/${proofToken}`,
            githubIssueUrl: live.releaseIssueUrl,
            githubActionsUrl: live.actionsUrl,
            readbackUrl: `${origin}/api/proof/${proofToken}/readback`,
            proofToken,
            proofTriggerUrl: `${origin}/api/proof/${proofToken}/trigger`,
            workflow: {
              workflowName: compiled.workflowName,
              sha256: compiled.sha256,
              requireLinkedBlockerClosed: compiled.requireLinkedBlockerClosed,
              enableRegressionGuard: compiled.enableRegressionGuard,
              enableCriticalBugTriage: compiled.enableCriticalBugTriage,
              mappedTriageLogin: compiled.mappedTriageLogin,
              targetState: compiled.targetState,
              targetLabel: compiled.targetLabel
            },
            counts: live.counts,
            releaseCard: {
              id: `#${live.releaseIssueNumber}`,
              subtaskIds: live.subtaskNumbers.map((n) => `#${n}`),
              blockerIds: live.blockerNumbers.map((n) => `#${n}`),
              unrelatedIds: live.unrelatedNumbers.map((n) => `#${n}`),
              state: 'In Review'
            },
            writeEndpointForFreezeTest: `${origin}/api/adapter/sessions/${sessionId}/write`
          };
        } else {
          const runId = `gh_local_${crypto.randomBytes(3).toString('hex')}`;
          let seq = 1;
          const cardMap = new Map();
          const subIssues = [];
          const allCards = [];
          for (const card of effectiveCommitPayload.cards) {
            const num = seq++;
            const item = {
              number: num,
              sourceCardId: card.id,
              title: card.name,
              state: card.listName === 'Done' ? 'closed' : 'open',
              state_reason: card.listName === 'Done' ? 'completed' : null,
              labels: [`run:${runId}`, `status:${card.listName.toLowerCase().replace(/\s+/g, '-')}`]
            };
            cardMap.set(card.id, item);
            allCards.push(item);
            for (const cl of card.checklists || []) {
              for (const ci of cl.items || []) {
                subIssues.push({
                  number: seq++,
                  title: ci.name,
                  state: ci.complete ? 'closed' : 'open',
                  state_reason: ci.complete ? 'completed' : null,
                  labels: [`run:${runId}`]
                });
              }
            }
          }
          const releaseIssue = cardMap.get(effectiveCommitPayload.ruleSpec.targetCardId);
          const blockers = [];
          const blockerNums = new Set();
          for (const card of effectiveCommitPayload.cards) {
            for (const l of card.links || []) {
              const target = cardMap.get(l.targetCardId);
              if (target) {
                blockers.push(target);
                blockerNums.add(target.number);
              }
            }
          }
          const unrelated = allCards.filter(
            (c) => c.number !== releaseIssue.number && !blockerNums.has(c.number) && c.state === 'closed'
          ).slice(0, 1);

          const allowedTriggerIds = new Set([
            ...subIssues.map((s) => `#${s.number}`),
            ...blockers.map((b) => `#${b.number}`),
            ...unrelated.map((u) => `#${u.number}`)
          ]);
          const counts = {
            totalIssues: allCards.length + subIssues.length,
            importedCards: allCards.length,
            translatedSubtasks: subIssues.length,
            subtaskLinks: subIssues.length,
            dependencyLinks: blockers.length
          };
          const record = {
            proofToken,
            isLive: false,
            projectShortName: runId,
            boardName: effectiveCommitPayload.boardName,
            releaseIssueId: `#${releaseIssue.number}`,
            allowedTriggerIds,
            counts,
            workflowName: compiled.workflowName,
            workflowSha256: compiled.sha256,
            requireLinkedBlockerClosed: compiled.requireLinkedBlockerClosed,
            enableRegressionGuard: compiled.enableRegressionGuard,
            enableCriticalBugTriage: compiled.enableCriticalBugTriage,
            triageLabels: triageRule?.triggerLabels || ['bug', 'p1'],
            mappedTriageLogin: compiled.mappedTriageLogin,
            targetState: compiled.targetState,
            reviewState: compiled.reviewState,
            targetLabel: compiled.targetLabel,
            runConfig: compiled.runConfig,
            nextSeq: seq,
            localState: { releaseIssue, subIssues, blockers, unrelated, triageIssues: [] },
            triggerHistory: []
          };
          proofSessions.set(proofToken, record);
          commitReceipt = {
            sessionId,
            sessionState: 'committed_readonly',
            backendMode: 'LOCAL_SANDBOX_FIXTURE',
            backendNotice: 'Local isolated GitHub fixture workspace running the exact GitHub rule evaluator.',
            workspaceId: runId,
            workspaceUrl: `${origin}/proof/${proofToken}`,
            readbackUrl: `${origin}/api/proof/${proofToken}/readback`,
            proofToken,
            proofTriggerUrl: `${origin}/api/proof/${proofToken}/trigger`,
            workflow: {
              workflowName: compiled.workflowName,
              sha256: compiled.sha256,
              requireLinkedBlockerClosed: compiled.requireLinkedBlockerClosed,
              enableRegressionGuard: compiled.enableRegressionGuard,
              enableCriticalBugTriage: compiled.enableCriticalBugTriage,
              mappedTriageLogin: compiled.mappedTriageLogin,
              targetState: compiled.targetState,
              targetLabel: compiled.targetLabel
            },
            counts,
            releaseCard: buildLocalSnapshot(record).releaseCard,
            writeEndpointForFreezeTest: `${origin}/api/adapter/sessions/${sessionId}/write`
          };
        }

        session.freezeAfterCommit(commitReceipt);
        sendJson(res, 200, commitReceipt);
      } catch (err) {
        const code = err instanceof SessionFrozenError ? 403 : err.statusCode || 400;
        sendJson(res, code, { error: err.message, code: err.name });
      }
      return;
    }

    const proofPageMatch = url.pathname.match(/^\/proof\/([A-Za-z0-9_-]{24,64})$/);
    if (req.method === 'GET' && proofPageMatch) {
      const record = proofSessions.get(proofPageMatch[1]);
      if (!record) {
        sendHtml(res, 404, '<h1>Proof session not found</h1>');
        return;
      }
      try {
        const snapshot = record.isLive ? await readLiveGitHubSnapshot(record) : buildLocalSnapshot(record);
        sendHtml(res, 200, renderBoundedYouTrackProofPage({ proofToken: record.proofToken, initialSnapshot: snapshot }));
      } catch (err) {
        sendHtml(res, 502, `<h1>GitHub readback failed</h1><p>${err.message}</p>`);
      }
      return;
    }

    const proofReadbackMatch = url.pathname.match(/^\/api\/proof\/([A-Za-z0-9_-]{24,64})\/readback$/);
    if (req.method === 'GET' && proofReadbackMatch) {
      const record = proofSessions.get(proofReadbackMatch[1]);
      if (!record) {
        sendJson(res, 404, { error: 'Proof session not found.' });
        return;
      }
      try {
        const snapshot = record.isLive ? await readLiveGitHubSnapshot(record) : buildLocalSnapshot(record);
        sendJson(res, 200, snapshot);
      } catch (err) {
        sendJson(res, 502, { error: err.message });
      }
      return;
    }

    const proofTriggerMatch = url.pathname.match(/^\/api\/proof\/([A-Za-z0-9_-]{24,64})\/trigger$/);
    if (req.method === 'POST' && proofTriggerMatch) {
      const limit = triggerRateLimit(req);
      if (!limit.allowed) {
        sendJson(res, 429, { error: 'Trigger rate limit exceeded.', retryAfterSeconds: limit.retryAfterSeconds });
        return;
      }
      const record = proofSessions.get(proofTriggerMatch[1]);
      if (!record) {
        sendJson(res, 404, { error: 'Proof session not found.' });
        return;
      }
      try {
        const body = await readJsonBody(req);
        const verdict = evaluateGitHubProofTriggerGuard(record, body.issueId, body.state, body.stateReason);
        if (!verdict.allowed) {
          sendJson(res, verdict.status, { error: verdict.error });
          return;
        }
        const issueNumber = Number(verdict.issueId.replace(/^#/, ''));
        const ghState = verdict.state === 'Done' ? 'closed' : 'open';
        const t0 = performance.now();

        if (record.isLive && liveDriver) {
          const prevRunId = await liveDriver.getLatestActionsRunId();
          await liveDriver.setIssueState(issueNumber, ghState, { stateReason: verdict.stateReason });
          const conv = await liveDriver.waitForActionsConvergence(prevRunId, { timeoutMs: 45000 });
          if (conv.actionsRunUrl) record.latestActionsRunUrl = conv.actionsRunUrl;
          const snapshot = await readLiveGitHubSnapshot(record);
          const roundTripMs = Number((performance.now() - t0).toFixed(2));
          record.triggerHistory.push({
            issueId: verdict.issueId,
            setState: verdict.state === 'Done' && verdict.stateReason !== 'completed'
              ? `Closed (${verdict.stateReason})`
              : verdict.state,
            observedReleaseState: snapshot.releaseCard.state,
            actionsPending: conv.pending,
            actionsRunUrl: conv.actionsRunUrl,
            roundTripMs,
            timestamp: new Date().toISOString()
          });
          sendJson(res, 200, {
            ok: true,
            issueId: verdict.issueId,
            state: verdict.state,
            actionsPending: conv.pending,
            actionsRunUrl: conv.actionsRunUrl,
            observedReleaseState: snapshot.releaseCard.state,
            roundTripMs,
            snapshot
          });
        } else {
          const allLocal = [
            ...record.localState.subIssues,
            ...record.localState.blockers,
            ...record.localState.unrelated
          ];
          const item = allLocal.find((i) => i.number === issueNumber);
          if (!item) {
            sendJson(res, 404, { error: 'Issue not found.' });
            return;
          }
          item.state = ghState;
          item.state_reason = ghState === 'closed' ? verdict.stateReason : null;
          evaluateGitHubRulesInMemory({
            config: record.runConfig,
            releaseIssue: record.localState.releaseIssue,
            subIssues: record.localState.subIssues,
            blockers: record.localState.blockers
          });
          const snapshot = buildLocalSnapshot(record);
          const roundTripMs = Number((performance.now() - t0).toFixed(2));
          record.triggerHistory.push({
            issueId: verdict.issueId,
            setState: verdict.state === 'Done' && verdict.stateReason !== 'completed'
              ? `Closed (${verdict.stateReason})`
              : verdict.state,
            observedReleaseState: snapshot.releaseCard.state,
            roundTripMs,
            timestamp: new Date().toISOString()
          });
          sendJson(res, 200, {
            ok: true,
            issueId: verdict.issueId,
            state: verdict.state,
            observedReleaseState: snapshot.releaseCard.state,
            roundTripMs,
            snapshot
          });
        }
      } catch (err) {
        sendJson(res, err.statusCode || 502, { error: err.message });
      }
      return;
    }

    const proofShipMatch = url.pathname.match(/^\/api\/proof\/([A-Za-z0-9_-]{24,64})\/ship$/);
    if (req.method === 'POST' && proofShipMatch) {
      const record = proofSessions.get(proofShipMatch[1]);
      if (!record) {
        sendJson(res, 404, { error: 'Proof session not found.' });
        return;
      }
      try {
        const t0 = performance.now();
        if (record.isLive && liveDriver) {
          const current = await liveDriver.readIssue(record.releaseIssueNumber);
          const currentState = deriveReleaseStateFromGitHubIssue(current, record.targetState, record.reviewState);
          if (currentState !== record.targetState) {
            sendJson(res, 409, {
              error: `Release #${record.releaseIssueNumber} must reach "${record.targetLabel}" natively before marking shipped Done.`
            });
            return;
          }
          await liveDriver.markReleaseShippedDone(record.releaseIssueNumber, {
            readyLabel: record.targetLabel,
            doneLabel: 'status:done'
          });
          const snapshot = await readLiveGitHubSnapshot(record);
          const roundTripMs = Number((performance.now() - t0).toFixed(2));
          record.triggerHistory.push({
            issueId: record.releaseIssueId,
            setState: 'Done (shipped)',
            observedReleaseState: snapshot.releaseCard.state,
            roundTripMs,
            timestamp: new Date().toISOString()
          });
          sendJson(res, 200, { ok: true, roundTripMs, snapshot });
        } else {
          const rel = record.localState.releaseIssue;
          const currentState = deriveReleaseStateFromGitHubIssue(rel, record.targetState, record.reviewState);
          if (currentState !== record.targetState) {
            sendJson(res, 409, { error: `Release must reach ${record.targetState} natively before marking shipped Done.` });
            return;
          }
          rel.labels = rel.labels.filter((l) => l !== record.targetLabel).concat('status:done');
          rel.state = 'closed';
          rel.state_reason = 'completed';
          const snapshot = buildLocalSnapshot(record);
          const roundTripMs = Number((performance.now() - t0).toFixed(2));
          record.triggerHistory.push({
            issueId: record.releaseIssueId,
            setState: 'Done (shipped)',
            observedReleaseState: snapshot.releaseCard.state,
            roundTripMs,
            timestamp: new Date().toISOString()
          });
          sendJson(res, 200, { ok: true, roundTripMs, snapshot });
        }
      } catch (err) {
        sendJson(res, err.statusCode || 502, { error: err.message });
      }
      return;
    }

    const proofTriageMatch = url.pathname.match(/^\/api\/proof\/([A-Za-z0-9_-]{24,64})\/triage$/);
    if (req.method === 'POST' && proofTriageMatch) {
      const record = proofSessions.get(proofTriageMatch[1]);
      if (!record) {
        sendJson(res, 404, { error: 'Proof session not found.' });
        return;
      }
      if (!record.enableCriticalBugTriage) {
        sendJson(res, 400, { error: 'Critical bug triage is not enabled on this workspace.' });
        return;
      }
      try {
        const body = await readJsonBody(req);
        const mode = String(body.mode || 'unowned');
        if (!['unowned', 'owned', 'replay'].includes(mode)) {
          sendJson(res, 400, { error: 'Triage mode must be "unowned", "owned", or "replay".' });
          return;
        }
        const t0 = performance.now();

        if (record.isLive && liveDriver) {
          if (mode === 'replay') {
            const num = Number(String(body.issueId || '').replace(/^#/, ''));
            if (!record.triageNumbers.includes(num)) {
              sendJson(res, 403, { error: 'Replay is restricted to triage issues in this workspace.' });
              return;
            }
            const prevRunId = await liveDriver.getLatestActionsRunId();
            await liveDriver.addLabels(num, ['p1']);
            await liveDriver.setIssueState(num, 'open');
            const conv = await liveDriver.waitForActionsConvergence(prevRunId, { timeoutMs: 30000 });
            if (conv.actionsRunUrl) record.latestActionsRunUrl = conv.actionsRunUrl;
            const snapshot = await readLiveGitHubSnapshot(record);
            const roundTripMs = Number((performance.now() - t0).toFixed(2));
            record.triggerHistory.push({
              issueId: `#${num}`,
              setState: 'Triage replay',
              observedReleaseState: snapshot.releaseCard.state,
              actionsRunUrl: conv.actionsRunUrl,
              roundTripMs,
              timestamp: new Date().toISOString()
            });
            sendJson(res, 200, { ok: true, issueId: `#${num}`, roundTripMs, snapshot });
            return;
          }
          if (record.triageNumbers.length >= 4) {
            sendJson(res, 429, { error: 'Maximum synthetic triage fixture issues reached for this workspace.' });
            return;
          }
          const preOwnedLogin = mode === 'owned' ? record.mappedTriageLogin : null;
          const prevRunId = await liveDriver.getLatestActionsRunId();
          const created = await liveDriver.createIssue({
            title: mode === 'owned'
              ? `[${record.projectShortName}] Payment retry timeout on SEPA debit (already owned)`
              : `[${record.projectShortName}] Checkout 500 on EUR webhook retry (unowned)`,
            body: `Synthetic critical bug fixture for run \`${record.projectShortName}\`.`,
            labels: [`run:${record.projectShortName}`, ...record.triageLabels],
            milestone: record.milestoneNumber,
            assignees: preOwnedLogin ? [preOwnedLogin] : []
          });
          record.triageNumbers.push(created.number);
          record.triageMeta.set(created.number, { initialAssignee: preOwnedLogin });
          const conv = await liveDriver.waitForActionsConvergence(prevRunId, { timeoutMs: 45000 });
          if (conv.actionsRunUrl) record.latestActionsRunUrl = conv.actionsRunUrl;
          const snapshot = await readLiveGitHubSnapshot(record);
          const roundTripMs = Number((performance.now() - t0).toFixed(2));
          record.triggerHistory.push({
            issueId: `#${created.number}`,
            setState: mode === 'owned' ? `Bug filed (owned: ${preOwnedLogin})` : 'Bug filed (unowned)',
            observedReleaseState: snapshot.releaseCard.state,
            actionsRunUrl: conv.actionsRunUrl,
            roundTripMs,
            timestamp: new Date().toISOString()
          });
          sendJson(res, 200, { ok: true, issueId: `#${created.number}`, roundTripMs, snapshot });
        } else {
          if (mode === 'replay') {
            const num = Number(String(body.issueId || '').replace(/^#/, ''));
            const candidate = record.localState.triageIssues.find((t) => t.number === num);
            if (!candidate) {
              sendJson(res, 404, { error: 'Triage issue not found.' });
              return;
            }
            evaluateGitHubRulesInMemory({ config: record.runConfig, releaseIssue: null, triageCandidate: candidate });
            const snapshot = buildLocalSnapshot(record);
            const roundTripMs = Number((performance.now() - t0).toFixed(2));
            record.triggerHistory.push({
              issueId: `#${num}`,
              setState: 'Triage replay',
              observedReleaseState: snapshot.releaseCard.state,
              roundTripMs,
              timestamp: new Date().toISOString()
            });
            sendJson(res, 200, { ok: true, issueId: `#${num}`, roundTripMs, snapshot });
            return;
          }
          const preOwned = mode === 'owned';
          const candidate = {
            number: record.nextSeq++,
            title: preOwned
              ? 'Payment retry timeout on SEPA debit (already owned)'
              : 'Checkout 500 on EUR webhook retry (unowned)',
            state: 'open',
            labels: [`run:${record.projectShortName}`, ...record.triageLabels],
            assignees: preOwned ? ['existing-owner'] : [],
            initialAssignee: preOwned ? 'existing-owner' : null
          };
          record.localState.triageIssues.push(candidate);
          evaluateGitHubRulesInMemory({ config: record.runConfig, releaseIssue: null, triageCandidate: candidate });
          const snapshot = buildLocalSnapshot(record);
          const roundTripMs = Number((performance.now() - t0).toFixed(2));
          record.triggerHistory.push({
            issueId: `#${candidate.number}`,
            setState: preOwned ? 'Bug filed (owned: existing-owner)' : 'Bug filed (unowned)',
            observedReleaseState: snapshot.releaseCard.state,
            roundTripMs,
            timestamp: new Date().toISOString()
          });
          sendJson(res, 200, { ok: true, issueId: `#${candidate.number}`, roundTripMs, snapshot });
        }
      } catch (err) {
        sendJson(res, err.statusCode || 502, { error: err.message });
      }
      return;
    }

    const writeProbeMatch = url.pathname.match(/^\/api\/adapter\/sessions\/([^/]+)\/write$/);
    if (req.method === 'POST' && writeProbeMatch) {
      const session = sessions.get(writeProbeMatch[1]);
      if (!session) {
        sendJson(res, 404, { error: 'Session not found.' });
        return;
      }
      try {
        session.assertWritable();
        sendJson(res, 400, { error: 'Session is not committed yet; use /api/adapter/commit.' });
      } catch (err) {
        sendJson(res, 403, { error: err.message, sessionState: session.state });
      }
      return;
    }

    const readbackProxyMatch = url.pathname.match(/^\/api\/adapter\/sessions\/([^/]+)\/readback$/);
    if (req.method === 'GET' && readbackProxyMatch) {
      const session = sessions.get(readbackProxyMatch[1]);
      if (!session || !session.commitResult) {
        sendJson(res, 404, { error: 'Committed session readback not found.' });
        return;
      }
      const rb = await fetch(session.commitResult.readbackUrl);
      const data = await rb.json();
      sendJson(res, rb.status, data);
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  });

  return server;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT || process.env.GITHUB_PEER_PORT || 4104);
  const host = process.env.HOST || '0.0.0.0';
  const server = createGitHubPeerServer({ port });
  server.listen(port, host, () => {
    console.log(`GitHub Profile 0.2 Peer listening at http://${host}:${port}`);
  });
}
