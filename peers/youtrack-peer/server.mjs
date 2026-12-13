import crypto from 'node:crypto';
import http from 'node:http';
import {
  WWAW_PROFILE_02,
  PORTAGE_CONTRACT_VERSION,
  ImportSession,
  SessionFrozenError
} from '../../packages/contract/domain.mjs';
import { setCorsHeaders, sendJson, sendHtml, readJsonBody, createRateLimiter } from '../../packages/contract/http-utils.mjs';
import { YouTrackLiveDriver } from '../../drivers/youtrack-live.mjs';
import { compileYouTrackWorkflow } from './workflow-compiler.mjs';
import { renderBoundedYouTrackProofPage } from './proof-view.mjs';

const ALLOWED_TRIGGER_STATES = new Set(['Done', 'In Progress']);

export function resolveYouTrackTriageOwner(targetRole, { backendMode, configuredLogin = '' } = {}) {
  const cleanRole = String(targetRole || '').trim().toLowerCase();
  if (!cleanRole) return null;
  if (cleanRole === 'oncall-triage') {
    if (configuredLogin && configuredLogin.trim()) return configuredLogin.trim();
    return backendMode === 'YOUTRACK_LIVE' ? 'portage-adapter' : 'portage-triage';
  }
  // Fail closed for any unmapped role.
  return null;
}

export function buildYouTrackProposal(schemaMetadata, backendMode, { configuredTriageLogin = '' } = {}) {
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

  const mappedTriageLogin = triageRule
    ? resolveYouTrackTriageOwner(triageRule.targetRole, { backendMode, configuredLogin: configuredTriageLogin })
    : null;
  const triageBlocked = Boolean(triageRule && !mappedTriageLogin);

  const compiled = compileYouTrackWorkflow(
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

  const items = [
    {
      aspect: 'cards_and_lists',
      label: 'Cards, states, and labels',
      disposition: 'Preserved',
      detail: `${schemaMetadata?.boardStats?.cardCount ?? 0} cards and ${schemaMetadata?.boardStats?.listCount ?? 0} workflow states preserved in an isolated workspace.`
    },
    {
      aspect: 'checklists',
      label: `Review checklist (${reviewCount} items)`,
      disposition: 'Translated',
      detail: 'Each review checklist item becomes a native YouTrack subtask linked via "subtask of" so closing each item fires an Issue.onChange event.'
    },
    {
      aspect: 'linked_blocker',
      label: 'Linked blocker relationship',
      disposition: requiresBlocker ? 'Translated' : 'Preserved',
      detail: requiresBlocker
        ? 'Trello card URL attachment becomes a native "depends on" dependency link; closing to State=Done satisfies the release gate.'
        : 'Preserved as a native "depends on" issue link (not gating Ready unless enabled).'
    },
    {
      aspect: 'user_rule',
      label: `Native workflow rule (-> ${targetState})`,
      disposition: 'Preserved',
      detail: `Compiled ${compiled.workflowName} (${compiled.ruleFilename}, sha256 ${compiled.sha256.slice(0, 12)}) to run natively on YouTrack after Portage closes.`
    }
  ];

  if (regressionGuard) {
    items.push({
      aspect: 'regression_guard',
      label: 'Release regression guard',
      disposition: 'Preserved',
      detail: `Reopening a real subtask or blocker moves a ${targetState} release back to ${reviewState} and adds "${regressionGuard.riskTag || 'regression-risk'}". Unrelated reopens stay ${targetState} and shipped ${closedState} stays ${closedState}.`
    });
  }

  if (triageRule) {
    items.push({
      aspect: 'critical_bug_triage',
      label: 'Critical bug triage',
      disposition: triageBlocked ? 'Blocked' : 'Translated',
      detail: triageBlocked
        ? `Fail closed: role "${triageRule.targetRole}" has no valid YouTrack Assignee mapping. Refusing to invent an owner.`
        : `Unowned ${(triageRule.triggerLabels || ['bug', 'p1']).join(' + ')} bugs auto-assign to valid YouTrack user "${mappedTriageLogin}" while preserving existing owners.`
    });
  }

  const canApproveCommit = !triageBlocked;
  return {
    destinationId: 'youtrack-native-peer',
    destinationName: 'YouTrack Native Workflow Peer',
    backendMode,
    status: canApproveCommit ? 'READY_FOR_APPROVAL' : 'BLOCKED',
    canApproveCommit,
    summary: triageBlocked
      ? `Blocked: Critical bug triage role "${triageRule.targetRole}" has no mapped YouTrack Assignee. Portage fails closed instead of guessing an owner.`
      : requiresBlocker
        ? `Translates ${reviewCount} review items into native subtasks, links the blocker via "depends on", and installs a native Issue.onChange workflow on YouTrack.`
        : `Translates ${reviewCount} review items into native subtasks and installs a native Issue.onChange workflow on YouTrack.`,
    items,
    compiledArtifact: {
      workflowName: compiled.workflowName,
      ruleFilename: compiled.ruleFilename,
      sha256: compiled.sha256,
      zipByteLength: compiled.zipByteLength,
      requireLinkedBlockerClosed: compiled.requireLinkedBlockerClosed,
      enableRegressionGuard: compiled.enableRegressionGuard,
      enableCriticalBugTriage: compiled.enableCriticalBugTriage,
      mappedTriageLogin,
      ruleSourcePreview: compiled.ruleSource
    },
    consequence: triageBlocked
      ? `Refused: YouTrack has no valid Assignee mapping for "${triageRule.targetRole}". Choose a mapped triage role or disable Critical bug triage.`
      : backendMode === 'LOCAL_SANDBOX_FIXTURE'
        ? 'Approved commit creates an isolated local sandbox workspace executing the compiled YouTrack JS workflow natively, then freezes Portage’s import session to read-only.'
        : 'Approved commit creates an isolated live JetBrains YouTrack project, uploads and attaches the native workflow app via youtrack-app CLI, opens a bounded high-entropy proof view without enabling global guest access, and freezes Portage’s import session to read-only.'
  };
}

export function evaluateProofTriggerGuard(proofRecord, issueId, state) {
  if (!proofRecord) {
    return { allowed: false, status: 404, error: 'Unknown proof session.' };
  }
  const cleanId = String(issueId || '').trim();
  const cleanState = String(state || '').trim();
  if (!ALLOWED_TRIGGER_STATES.has(cleanState)) {
    return { allowed: false, status: 400, error: 'Only "Done" or "In Progress" states are allowed on fixture triggers.' };
  }
  if (cleanId === proofRecord.releaseIssueId) {
    return {
      allowed: false,
      status: 403,
      error: 'Direct mutation of the release card is forbidden. Only JetBrains YouTrack native Issue.onChange workflow can transition it to Ready.'
    };
  }
  if (!proofRecord.allowedTriggerIds.has(cleanId)) {
    return {
      allowed: false,
      status: 403,
      error: `Issue "${cleanId}" is outside the bounded fixture trigger allowlist for project ${proofRecord.projectShortName}.`
    };
  }
  return { allowed: true, issueId: cleanId, state: cleanState };
}

export function createYouTrackPeerServer({
  port = Number(process.env.YOUTRACK_PEER_PORT || 4102),
  referenceDestinationUrl = process.env.REFERENCE_DESTINATION_URL || 'http://127.0.0.1:4103',
  youtrackUrl = process.env.YOUTRACK_URL || '',
  youtrackToken = process.env.YOUTRACK_TOKEN || '',
  youtrackTriageLogin = process.env.YOUTRACK_TRIAGE_LOGIN || '',
  backendMode = process.env.YOUTRACK_URL && process.env.YOUTRACK_TOKEN
    ? 'YOUTRACK_LIVE'
    : 'LOCAL_SANDBOX_FIXTURE'
} = {}) {
  const sessions = new Map();
  const proofSessions = new Map();
  const createdLiveProjects = [];
  const projectTtlMs = Number(process.env.PORTAGE_PROJECT_TTL_MS || 4 * 60 * 60 * 1000);
  const commitRateLimit = createRateLimiter({ windowMs: 60_000, maxRequests: 20 });
  const triggerRateLimit = createRateLimiter({ windowMs: 60_000, maxRequests: 60 });
  const liveDriver =
    backendMode === 'YOUTRACK_LIVE'
      ? new YouTrackLiveDriver({ baseUrl: youtrackUrl, token: youtrackToken })
      : null;

  async function sweepExpiredProjects() {
    if (!liveDriver) return;
    const cutoff = Date.now() - projectTtlMs;
    while (createdLiveProjects.length > 0 && createdLiveProjects[0].createdAtMs < cutoff) {
      const expired = createdLiveProjects.shift();
      await liveDriver.deleteProjectIfPermitted(expired.projectId);
    }
  }

  async function readLiveProofSnapshot(proofRecord) {
    const [releaseIssue, ...restIssues] = await Promise.all([
      liveDriver.readIssue(proofRecord.releaseIssueId),
      ...proofRecord.subtaskIds.map((id) => liveDriver.readIssue(id)),
      ...proofRecord.blockerIds.map((id) => liveDriver.readIssue(id)),
      ...(proofRecord.unrelatedIds || []).map((id) => liveDriver.readIssue(id)),
      ...(proofRecord.triageIssueIds || []).map((id) => liveDriver.readIssue(id))
    ]);

    const subCount = proofRecord.subtaskIds.length;
    const blkCount = proofRecord.blockerIds.length;
    const unrelCount = (proofRecord.unrelatedIds || []).length;

    const subtaskIssues = restIssues.slice(0, subCount);
    const blockerIssues = restIssues.slice(subCount, subCount + blkCount);
    const unrelatedIssues = restIssues.slice(subCount + blkCount, subCount + blkCount + unrelCount);
    const triageIssues = restIssues.slice(subCount + blkCount + unrelCount);

    const verifiedLinks = (releaseIssue.links || [])
      .filter((l) => Array.isArray(l.issues) && l.issues.length > 0)
      .map((l) => ({
        linkType: l.linkType?.name || 'Link',
        direction: l.direction,
        issues: l.issues.map((i) => ({
          id: i.idReadable,
          summary: i.summary
        }))
      }));

    return {
      backendMode: 'YOUTRACK_LIVE',
      proofMode: 'bounded_high_entropy_trigger_proxy',
      globalGuestEnabled: false,
      youtrackHost: liveDriver.baseUrl,
      projectShortName: proofRecord.projectShortName,
      youtrackProjectUrl: proofRecord.youtrackProjectUrl,
      boardName: proofRecord.boardName,
      workflow: {
        workflowName: proofRecord.workflowName,
        sha256: proofRecord.workflowSha256,
        requireLinkedBlockerClosed: proofRecord.requireLinkedBlockerClosed,
        enableRegressionGuard: proofRecord.enableRegressionGuard,
        enableCriticalBugTriage: proofRecord.enableCriticalBugTriage,
        mappedTriageLogin: proofRecord.mappedTriageLogin,
        targetState: proofRecord.targetState
      },
      counts: proofRecord.counts,
      allowedTriggerIds: [...proofRecord.allowedTriggerIds],
      releaseCard: {
        id: releaseIssue.idReadable,
        summary: releaseIssue.summary,
        state: releaseIssue.stateName,
        tags: (releaseIssue.tags || []).map((t) => t.name),
        verifiedLinks,
        subtaskStates: subtaskIssues.map((s) => ({
          id: s.idReadable,
          summary: s.summary,
          state: s.stateName
        })),
        blockerStates: blockerIssues.map((b) => ({
          id: b.idReadable,
          summary: b.summary,
          state: b.stateName
        })),
        unrelatedStates: unrelatedIssues.map((u) => ({
          id: u.idReadable,
          summary: u.summary,
          state: u.stateName
        }))
      },
      triageIssues: triageIssues.map((t) => ({
        id: t.idReadable,
        summary: t.summary,
        state: t.stateName,
        tags: (t.tags || []).map((tg) => tg.name),
        assignee: t.assigneeLogin || null,
        initialAssignee: proofRecord.triageMeta?.get(t.idReadable)?.initialAssignee || null
      })),
      triggerHistory: proofRecord.triggerHistory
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
        service: 'youtrack-peer',
        backendMode,
        proofRouteEnabled: true,
        globalGuestRequired: false,
        youtrackConfigured: Boolean(liveDriver && liveDriver.configured),
        youtrackHost: liveDriver ? liveDriver.baseUrl : null,
        youtrackAppBinAvailable: liveDriver ? liveDriver.appBinAvailable : null
      });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/agent-manifest.json') {
      sendJson(res, 200, {
        profile: WWAW_PROFILE_02,
        brand: {
          name: 'YouTrack Native Workflow Peer',
          tagline: 'Separately hosted destination peer compiling subtasks, dependencies, regression guard, and triage rules',
          origin,
          role: 'destination-peer'
        },
        networks: [
          {
            name: 'youtrack_native_importer',
            front_man: 'youtrack_behavior_compiler',
            hocon: './youtrack-peer.network.json',
            description:
              'Proposes subtask, dependency, regression guard, and triage mappings from schema metadata and compiles native Issue.onChange rules.'
          }
        ],
        peer_policy: 'open',
        portage_adapter: {
          contract_version: PORTAGE_CONTRACT_VERSION,
          destination_id: 'youtrack-native-peer',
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

    if (req.method === 'GET' && url.pathname === '/youtrack-peer.network.json') {
      sendJson(res, 200, {
        profile: WWAW_PROFILE_02,
        network_name: 'youtrack_native_importer',
        tools: [
          {
            name: 'youtrack_behavior_compiler',
            instructions:
              'Accept schema-only Portage metadata. Propose translating review checklists to subtasks, blocker links to depends-on dependencies, and compiling native Issue.onChange rules (release gate, regression guard, critical bug triage). Fail closed on unmapped triage roles.',
            tools: ['compile_youtrack_workflow', 'commit_isolated_workspace']
          },
          {
            name: 'compile_youtrack_workflow',
            instructions: 'Deterministically emit @jetbrains/youtrack-scripting-api Issue.onChange code.'
          },
          {
            name: 'commit_isolated_workspace',
            instructions: 'Provision an isolated destination workspace once approved, then freeze the import session to read-only.'
          }
        ]
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/adapter/propose') {
      try {
        const body = await readJsonBody(req);
        const schemaMetadata = body.schemaMetadata || body;
        const proposal = buildYouTrackProposal(schemaMetadata, backendMode, {
          configuredTriageLogin: youtrackTriageLogin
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

        const triageRule = body.commitPayload.ruleSpec.criticalBugTriage;
        const mappedTriageLogin = triageRule?.enabled
          ? resolveYouTrackTriageOwner(triageRule.targetRole, {
              backendMode,
              configuredLogin: youtrackTriageLogin
            })
          : null;
        if (triageRule?.enabled && !mappedTriageLogin) {
          sendJson(res, 422, {
            error: `Fail closed: role "${triageRule.targetRole}" has no valid YouTrack Assignee mapping.`
          });
          return;
        }

        session.approve();
        const compiled = compileYouTrackWorkflow(body.commitPayload.ruleSpec, { mappedTriageLogin });

        let commitReceipt;
        if (backendMode === 'YOUTRACK_LIVE' && liveDriver) {
          void sweepExpiredProjects();
          const live = await liveDriver.provisionBoardWorkspace(body.commitPayload, compiled);
          createdLiveProjects.push({ projectId: live.workspaceId, createdAtMs: Date.now() });

          const proofToken = crypto.randomBytes(24).toString('base64url');
          const allowedTriggerIds = new Set([
            ...live.subtaskIds,
            ...live.blockerIds,
            ...(live.unrelatedIssueIds || [])
          ]);
          if (proofSessions.size >= 200) {
            const oldestKey = proofSessions.keys().next().value;
            if (oldestKey) proofSessions.delete(oldestKey);
          }
          proofSessions.set(proofToken, {
            proofToken,
            projectId: live.workspaceId,
            projectShortName: live.projectShortName,
            youtrackProjectUrl: live.workspaceUrl,
            boardName: body.commitPayload.boardName,
            releaseIssueId: live.releaseIssueId,
            subtaskIds: live.subtaskIds,
            blockerIds: live.blockerIds,
            unrelatedIds: live.unrelatedIssueIds || [],
            allowedTriggerIds,
            assignableLogins: live.assignableLogins || [],
            defaultLeaderLogin: live.defaultLeaderLogin || null,
            counts: live.counts,
            workflowName: compiled.workflowName,
            workflowSha256: compiled.sha256,
            requireLinkedBlockerClosed: compiled.requireLinkedBlockerClosed,
            enableRegressionGuard: compiled.enableRegressionGuard,
            enableCriticalBugTriage: compiled.enableCriticalBugTriage,
            triageLabels: triageRule?.triggerLabels || ['bug', 'p1'],
            mappedTriageLogin: compiled.mappedTriageLogin,
            targetState: compiled.targetState,
            triageIssueIds: [],
            triageMeta: new Map(),
            triggerHistory: []
          });

          commitReceipt = {
            sessionId,
            sessionState: 'committed_readonly',
            backendMode: 'YOUTRACK_LIVE',
            backendNotice: `Live JetBrains YouTrack project ${live.projectShortName} provisioned via least-privileged adapter with native workflow attached via youtrack-app CLI. Bounded proof view avoids enabling global guest access.`,
            workspaceId: live.projectShortName,
            projectId: live.workspaceId,
            workspaceUrl: `${origin}/proof/${proofToken}`,
            youtrackProjectUrl: live.workspaceUrl,
            releaseIssueUrl: live.releaseIssueUrl,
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
              requirementErrors: live.appInstall.requirementErrors
            },
            counts: live.counts,
            releaseCard: {
              id: live.releaseIssueId,
              subtaskIds: live.subtaskIds,
              blockerIds: live.blockerIds,
              unrelatedIds: live.unrelatedIssueIds || [],
              state: 'In Review'
            },
            writeEndpointForFreezeTest: `${origin}/api/adapter/sessions/${sessionId}/write`
          };
        } else {
          const destRes = await fetch(`${referenceDestinationUrl}/api/workspaces`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              boardName: body.commitPayload.boardName,
              cards: body.commitPayload.cards,
              ruleSpec: body.commitPayload.ruleSpec,
              workflow: {
                workflowName: compiled.workflowName,
                sha256: compiled.sha256,
                mappedTriageLogin: compiled.mappedTriageLogin,
                ruleSource: compiled.ruleSource
              }
            })
          });

          const destData = await destRes.json();
          if (!destRes.ok) {
            sendJson(res, 502, { error: destData.error || 'Destination provisioning failed.' });
            return;
          }

          commitReceipt = {
            sessionId,
            sessionState: 'committed_readonly',
            backendMode: destData.backendMode,
            backendNotice: destData.backendNotice,
            workspaceId: destData.workspaceId,
            workspaceUrl: destData.workspaceUrl,
            readbackUrl: destData.readbackUrl,
            workflow: destData.workflow,
            counts: destData.counts,
            releaseCard: destData.releaseCard,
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

    // Bounded independent proof HTML view (Screen 3 for real YouTrack without global guest access).
    const proofPageMatch = url.pathname.match(/^\/proof\/([A-Za-z0-9_-]{24,64})$/);
    if (req.method === 'GET' && proofPageMatch) {
      const record = proofSessions.get(proofPageMatch[1]);
      if (!record || !liveDriver) {
        sendHtml(res, 404, '<h1>Proof session not found</h1>');
        return;
      }
      try {
        const snapshot = await readLiveProofSnapshot(record);
        sendHtml(
          res,
          200,
          renderBoundedYouTrackProofPage({
            proofToken: record.proofToken,
            initialSnapshot: snapshot
          })
        );
      } catch (err) {
        sendHtml(res, 502, `<h1>Live YouTrack readback failed</h1><p>${err.message}</p>`);
      }
      return;
    }

    // Bounded read-only readback directly from real YouTrack.
    const proofReadbackMatch = url.pathname.match(/^\/api\/proof\/([A-Za-z0-9_-]{24,64})\/readback$/);
    if (req.method === 'GET' && proofReadbackMatch) {
      const record = proofSessions.get(proofReadbackMatch[1]);
      if (!record || !liveDriver) {
        sendJson(res, 404, { error: 'Proof session not found.' });
        return;
      }
      try {
        const snapshot = await readLiveProofSnapshot(record);
        sendJson(res, 200, snapshot);
      } catch (err) {
        sendJson(res, 502, { error: err.message });
      }
      return;
    }

    // Bounded fixture trigger endpoint: strictly allowlists ONLY fixture subtasks, blocker, and unrelated control; never release card.
    const proofTriggerMatch = url.pathname.match(/^\/api\/proof\/([A-Za-z0-9_-]{24,64})\/trigger$/);
    if (req.method === 'POST' && proofTriggerMatch) {
      const limit = triggerRateLimit(req);
      if (!limit.allowed) {
        sendJson(res, 429, { error: 'Trigger rate limit exceeded.', retryAfterSeconds: limit.retryAfterSeconds });
        return;
      }
      const record = proofSessions.get(proofTriggerMatch[1]);
      if (!record || !liveDriver) {
        sendJson(res, 404, { error: 'Proof session not found.' });
        return;
      }
      try {
        const body = await readJsonBody(req);
        const verdict = evaluateProofTriggerGuard(record, body.issueId, body.state);
        if (!verdict.allowed) {
          sendJson(res, verdict.status, { error: verdict.error });
          return;
        }
        const t0 = performance.now();
        await liveDriver.setIssueState(verdict.issueId, verdict.state);
        const snapshot = await readLiveProofSnapshot(record);
        const roundTripMs = Number((performance.now() - t0).toFixed(2));
        record.triggerHistory.push({
          issueId: verdict.issueId,
          setState: verdict.state,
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
      } catch (err) {
        sendJson(res, err.statusCode || 502, { error: err.message });
      }
      return;
    }

    // Bounded ship endpoint: only marks release Done AFTER native workflow has already moved it to Ready.
    const proofShipMatch = url.pathname.match(/^\/api\/proof\/([A-Za-z0-9_-]{24,64})\/ship$/);
    if (req.method === 'POST' && proofShipMatch) {
      const limit = triggerRateLimit(req);
      if (!limit.allowed) {
        sendJson(res, 429, { error: 'Trigger rate limit exceeded.', retryAfterSeconds: limit.retryAfterSeconds });
        return;
      }
      const record = proofSessions.get(proofShipMatch[1]);
      if (!record || !liveDriver) {
        sendJson(res, 404, { error: 'Proof session not found.' });
        return;
      }
      try {
        const current = await liveDriver.readIssue(record.releaseIssueId);
        if (current.stateName !== record.targetState) {
          sendJson(res, 409, {
            error: `Release ${record.releaseIssueId} must reach "${record.targetState}" natively before marking shipped Done.`
          });
          return;
        }
        const t0 = performance.now();
        await liveDriver.setIssueState(record.releaseIssueId, 'Done');
        const snapshot = await readLiveProofSnapshot(record);
        const roundTripMs = Number((performance.now() - t0).toFixed(2));
        record.triggerHistory.push({
          issueId: record.releaseIssueId,
          setState: 'Done (shipped)',
          observedReleaseState: snapshot.releaseCard.state,
          roundTripMs,
          timestamp: new Date().toISOString()
        });
        sendJson(res, 200, { ok: true, roundTripMs, snapshot });
      } catch (err) {
        sendJson(res, err.statusCode || 502, { error: err.message });
      }
      return;
    }

    // Bounded synthetic critical-bug triage trigger endpoint (unowned, pre-owned negative control, or replay).
    const proofTriageMatch = url.pathname.match(/^\/api\/proof\/([A-Za-z0-9_-]{24,64})\/triage$/);
    if (req.method === 'POST' && proofTriageMatch) {
      const limit = triggerRateLimit(req);
      if (!limit.allowed) {
        sendJson(res, 429, { error: 'Trigger rate limit exceeded.', retryAfterSeconds: limit.retryAfterSeconds });
        return;
      }
      const record = proofSessions.get(proofTriageMatch[1]);
      if (!record || !liveDriver) {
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
        if (mode === 'replay') {
          const targetId = String(body.issueId || '');
          if (!record.triageIssueIds.includes(targetId)) {
            sendJson(res, 403, { error: 'Replay is restricted to triage issues in this workspace.' });
            return;
          }
          await liveDriver.setIssueState(targetId, 'In Progress');
          const snapshot = await readLiveProofSnapshot(record);
          const roundTripMs = Number((performance.now() - t0).toFixed(2));
          record.triggerHistory.push({
            issueId: targetId,
            setState: 'Triage replay',
            observedReleaseState: snapshot.releaseCard.state,
            roundTripMs,
            timestamp: new Date().toISOString()
          });
          sendJson(res, 200, { ok: true, issueId: targetId, roundTripMs, snapshot });
          return;
        }
        if (record.triageIssueIds.length >= 4) {
          sendJson(res, 429, { error: 'Maximum synthetic triage fixture issues reached for this workspace.' });
          return;
        }
        const distinctOther = (record.assignableLogins || []).find((l) => l !== record.mappedTriageLogin) || null;
        const preOwnedLogin = mode === 'owned' ? (distinctOther || record.defaultLeaderLogin || record.mappedTriageLogin) : null;
        const created = await liveDriver.createCriticalBugIssue({
          projectId: record.projectId,
          summary: mode === 'owned'
            ? 'Payment retry timeout on SEPA debit (already owned)'
            : 'Checkout 500 on EUR webhook retry (unowned)',
          stateName: 'In Progress',
          tagNames: record.triageLabels,
          assigneeLogin: preOwnedLogin
        });
        record.triageIssueIds.push(created.idReadable);
        record.triageMeta.set(created.idReadable, { initialAssignee: preOwnedLogin });
        const snapshot = await readLiveProofSnapshot(record);
        const roundTripMs = Number((performance.now() - t0).toFixed(2));
        record.triggerHistory.push({
          issueId: created.idReadable,
          setState: mode === 'owned' ? `Bug filed (owned: ${preOwnedLogin})` : 'Bug filed (unowned)',
          observedReleaseState: snapshot.releaseCard.state,
          roundTripMs,
          timestamp: new Date().toISOString()
        });
        sendJson(res, 200, { ok: true, issueId: created.idReadable, roundTripMs, snapshot });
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
  const port = Number(process.env.PORT || process.env.YOUTRACK_PEER_PORT || 4102);
  const host = process.env.HOST || '0.0.0.0';
  const server = createYouTrackPeerServer({ port });
  server.listen(port, host, () => {
    console.log(`YouTrack Profile 0.2 Peer listening at http://${host}:${port}`);
  });
}
