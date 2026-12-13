import crypto from 'node:crypto';

export function resolveGitHubTriageOwner(targetRole, { repo = '', configuredLogin = '', backendMode = 'GITHUB_LIVE' } = {}) {
  const cleanRole = String(targetRole || '').trim().toLowerCase();
  if (!cleanRole) return null;
  if (cleanRole === 'oncall-triage') {
    if (configuredLogin && configuredLogin.trim()) return configuredLogin.trim();
    const ownerFromRepo = String(repo || '').split('/')[0]?.trim();
    if (ownerFromRepo) return ownerFromRepo;
    return backendMode === 'GITHUB_LIVE' ? null : 'octo-triage';
  }
  // Fail closed for any unmapped role.
  return null;
}

export function compileGitHubRuleBundle(ruleSpec, { mappedTriageLogin = null, runId = 'preview' } = {}) {
  const targetState = String(ruleSpec.targetListName || 'Ready');
  const reviewState = String(ruleSpec.reviewListName || 'In Review');
  const closedState = String(ruleSpec.closedListName || 'Done');
  const requireBlocker = Boolean(ruleSpec.requireLinkedBlockerClosed);
  const enableRegressionGuard = Boolean(ruleSpec.regressionGuard?.enabled);
  const riskLabel = String(ruleSpec.regressionGuard?.riskTag || 'regression-risk');
  const enableTriage = Boolean(ruleSpec.criticalBugTriage?.enabled);
  const triageLabels = enableTriage && Array.isArray(ruleSpec.criticalBugTriage?.triggerLabels)
    ? ruleSpec.criticalBugTriage.triggerLabels.map((l) => String(l).toLowerCase())
    : ['bug', 'p1'];
  const triageAssignedLabel = String(ruleSpec.criticalBugTriage?.assignedTag || 'triage:assigned');
  const triageLogin = enableTriage && typeof mappedTriageLogin === 'string' && mappedTriageLogin.trim()
    ? mappedTriageLogin.trim()
    : null;

  const targetLabel = `status:${targetState.toLowerCase().replace(/\s+/g, '-')}`;
  const reviewLabel = `status:${reviewState.toLowerCase().replace(/\s+/g, '-')}`;
  const doneLabel = `status:${closedState.toLowerCase().replace(/\s+/g, '-')}`;

  const runConfig = {
    schemaVersion: 'portage.github.rules.v1',
    runId,
    workflowFile: '.github/workflows/portage-rules.yml',
    completionSemantics: {
      githubState: 'closed',
      requiredStateReason: 'completed',
      rejectedStateReasons: ['not_planned', 'duplicate'],
      youtrackEquivalent: 'State=Done'
    },
    forwardGate: {
      enabled: true,
      requireLinkedBlockerClosed: requireBlocker,
      targetLabel,
      reviewLabel,
      doneLabel
    },
    regressionGuard: {
      enabled: enableRegressionGuard,
      riskLabel,
      preserveDone: true
    },
    criticalBugTriage: {
      enabled: enableTriage,
      triggerLabels: triageLabels,
      mappedAssignee: triageLogin,
      assignedLabel: triageAssignedLabel,
      preserveExistingOwner: true,
      failClosedOnMissingMapping: true
    }
  };

  const canonicalConfig = JSON.stringify(
    { ...runConfig, runId: '<isolated-run-id>' },
    null,
    2
  );
  const sha256 = crypto.createHash('sha256').update(canonicalConfig).digest('hex');

  const workflowNameParts = ['portage-gh-rules', requireBlocker ? 'blk' : 'sub'];
  if (enableRegressionGuard) workflowNameParts.push('rg');
  if (enableTriage) workflowNameParts.push('triage');

  return {
    workflowName: workflowNameParts.join('-'),
    ruleFilename: '.portage/runs/<runId>.json (executed by fixed .github/workflows/portage-rules.yml)',
    requireLinkedBlockerClosed: requireBlocker,
    enableRegressionGuard,
    enableCriticalBugTriage: enableTriage,
    mappedTriageLogin: triageLogin,
    targetState,
    reviewState,
    closedState,
    targetLabel,
    reviewLabel,
    doneLabel,
    riskLabel,
    runConfig,
    ruleSourcePreview: canonicalConfig,
    sha256
  };
}

// Pure evaluator mirroring .github/workflows/portage-rules.yml for deterministic unit tests and local fixture mode.
export function evaluateGitHubRulesInMemory({
  config,
  releaseIssue,
  subIssues = [],
  blockers = [],
  triageCandidate = null
}) {
  const isCompleted = (item) => Boolean(item && item.state === 'closed' && item.state_reason === 'completed');

  const actions = [];
  if (releaseIssue) {
    const labels = new Set(releaseIssue.labels || []);
    const readyLabel = config.forwardGate?.targetLabel || 'status:ready';
    const reviewLabel = config.forwardGate?.reviewLabel || 'status:in-review';
    const doneLabel = config.forwardGate?.doneLabel || 'status:done';
    const riskLabel = config.regressionGuard?.riskLabel || 'regression-risk';

    const isShippedDone = releaseIssue.state === 'closed' || labels.has(doneLabel);
    if (!isShippedDone) {
      const allSubsDone = subIssues.length > 0 && subIssues.every(isCompleted);
      const requireBlocker = Boolean(config.forwardGate?.requireLinkedBlockerClosed);
      const allBlockersDone = !requireBlocker || (blockers.length > 0 && blockers.every(isCompleted));
      const prereqsMet = allSubsDone && allBlockersDone;

      if (config.forwardGate?.enabled && prereqsMet && !labels.has(readyLabel)) {
        labels.delete(reviewLabel);
        labels.delete(riskLabel);
        labels.add(readyLabel);
        actions.push({ type: 'release_moved', to: readyLabel });
      } else if (config.regressionGuard?.enabled && !prereqsMet && labels.has(readyLabel)) {
        labels.delete(readyLabel);
        labels.add(reviewLabel);
        labels.add(riskLabel);
        actions.push({ type: 'release_regressed', to: reviewLabel, flag: riskLabel });
      }
      releaseIssue.labels = [...labels];
    }
  }

  if (triageCandidate && config.criticalBugTriage?.enabled) {
    if (triageCandidate.state === 'open') {
      const lowerLabels = new Set((triageCandidate.labels || []).map((l) => String(l).toLowerCase()));
      const reqLabels = (config.criticalBugTriage.triggerLabels || ['bug', 'p1']).map((l) => String(l).toLowerCase());
      const matches = reqLabels.every((r) => lowerLabels.has(r));
      const mapped = typeof config.criticalBugTriage.mappedAssignee === 'string'
        ? config.criticalBugTriage.mappedAssignee.trim()
        : '';
      const existingAssignees = Array.isArray(triageCandidate.assignees) ? triageCandidate.assignees : [];
      if (matches && mapped && existingAssignees.length === 0) {
        triageCandidate.assignees = [mapped];
        const assignedLabel = config.criticalBugTriage.assignedLabel || 'triage:assigned';
        if (!triageCandidate.labels.includes(assignedLabel)) {
          triageCandidate.labels.push(assignedLabel);
        }
        actions.push({ type: 'bug_assigned', assignee: mapped });
      }
    }
  }

  return { actions, releaseIssue, triageCandidate };
}
