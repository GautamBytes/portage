import crypto from 'node:crypto';

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc ^= buffer[i];
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// Builds a standard uncompressed PKZIP archive with zero external dependencies.
export function buildZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const dataBuf = Buffer.isBuffer(entry.content)
      ? entry.content
      : Buffer.from(String(entry.content), 'utf8');
    const crc = crc32(dataBuf);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(dataBuf.length, 18);
    localHeader.writeUInt32LE(dataBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, dataBuf);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(dataBuf.length, 20);
    centralHeader.writeUInt32LE(dataBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt16LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + dataBuf.length;
  }

  const centralSize = centralParts.reduce((sum, b) => sum + b.length, 0);
  const endRecord = Buffer.alloc(22);
  endRecord.writeUInt32LE(0x06054b50, 0);
  endRecord.writeUInt16LE(0, 4);
  endRecord.writeUInt16LE(0, 6);
  endRecord.writeUInt16LE(entries.length, 8);
  endRecord.writeUInt16LE(entries.length, 10);
  endRecord.writeUInt32LE(centralSize, 12);
  endRecord.writeUInt32LE(offset, 16);
  endRecord.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, endRecord]);
}

export function compileYouTrackWorkflow(ruleSpec, { mappedTriageLogin = null } = {}) {
  const targetState = String(ruleSpec.targetListName || 'Ready');
  const reviewState = String(ruleSpec.reviewListName || 'In Review');
  const closedState = String(ruleSpec.closedListName || 'Done');
  const requireBlocker = Boolean(ruleSpec.requireLinkedBlockerClosed);
  const enableRegressionGuard = Boolean(ruleSpec.regressionGuard?.enabled);
  const riskTag = String(ruleSpec.regressionGuard?.riskTag || 'regression-risk');
  const enableTriage = Boolean(ruleSpec.criticalBugTriage?.enabled);
  const triageLabels = enableTriage && Array.isArray(ruleSpec.criticalBugTriage?.triggerLabels)
    ? ruleSpec.criticalBugTriage.triggerLabels.map((l) => String(l).toLowerCase())
    : ['bug', 'p1'];
  const triageAssignedTag = String(ruleSpec.criticalBugTriage?.assignedTag || 'triage:assigned');
  const triageLogin = enableTriage && typeof mappedTriageLogin === 'string' && mappedTriageLogin.trim()
    ? mappedTriageLogin.trim()
    : '';

  // Preserve exact v1 app names when optional rules are off for additive compatibility.
  let workflowName = requireBlocker
    ? 'portage-release-gate-with-blocker'
    : 'portage-release-gate-subtasks-only';
  if (enableRegressionGuard || enableTriage) {
    const parts = ['portage-rules', requireBlocker ? 'blk' : 'sub'];
    if (enableRegressionGuard) parts.push('rg');
    if (enableTriage) {
      const loginHash = crypto.createHash('sha256').update(`${triageLogin}:${triageLabels.join(',')}`).digest('hex').slice(0, 6);
      parts.push(`tr-${loginHash}`);
    }
    workflowName = parts.join('-');
  }

  const stateReqs = [
    `      Ready: { name: TARGET_STATE }`,
    `      Done: { name: CLOSED_STATE }`
  ];
  if (enableRegressionGuard) {
    stateReqs.push(`      InReview: { name: REVIEW_STATE }`);
  }
  const extraReqs = enableTriage
    ? `,\n    Assignee: {\n      type: entities.User.fieldType\n    }`
    : '';

  const ruleSource = `const entities = require('@jetbrains/youtrack-scripting-api/entities');

const TARGET_STATE = ${JSON.stringify(targetState)};
const REVIEW_STATE = ${JSON.stringify(reviewState)};
const CLOSED_STATE = ${JSON.stringify(closedState)};
const REQUIRE_LINKED_BLOCKER_CLOSED = ${JSON.stringify(requireBlocker)};
const ENABLE_REGRESSION_GUARD = ${JSON.stringify(enableRegressionGuard)};
const RISK_TAG = ${JSON.stringify(riskTag)};
const ENABLE_CRITICAL_BUG_TRIAGE = ${JSON.stringify(enableTriage)};
const TRIAGE_REQUIRED_TAGS = ${JSON.stringify(triageLabels)};
const TRIAGE_ASSIGNED_TAG = ${JSON.stringify(triageAssignedTag)};
const MAPPED_TRIAGE_LOGIN = ${JSON.stringify(triageLogin)};
const GATE_TAG = 'portage-release-gate';

function isClosed(issue) {
  return Boolean(issue && issue.fields && issue.fields.State && issue.fields.State.name === CLOSED_STATE);
}

function hasTag(issue, tagName) {
  let matched = false;
  if (!issue || !issue.tags) return false;
  const target = String(tagName || '').toLowerCase();
  issue.tags.forEach(function(tag) {
    if (tag && String(tag.name || '').toLowerCase() === target) {
      matched = true;
    }
  });
  return matched;
}

function collectReleaseCandidates(changedIssue) {
  const seen = {};
  const candidates = [];
  function add(issue) {
    if (!issue || seen[issue.id]) return;
    seen[issue.id] = true;
    if (hasTag(issue, GATE_TAG)) {
      candidates.push(issue);
    }
  }
  add(changedIssue);
  if (changedIssue.links && changedIssue.links['subtask of']) {
    changedIssue.links['subtask of'].forEach(add);
  }
  if (changedIssue.links && changedIssue.links['is required for']) {
    changedIssue.links['is required for'].forEach(add);
  }
  return candidates;
}

function evaluateReleaseGate(releaseIssue) {
  let subtaskCount = 0;
  let allSubtasksClosed = true;
  if (releaseIssue.links && releaseIssue.links['parent for']) {
    releaseIssue.links['parent for'].forEach(function(subtask) {
      subtaskCount += 1;
      if (!isClosed(subtask)) {
        allSubtasksClosed = false;
      }
    });
  }
  if (subtaskCount === 0 || !allSubtasksClosed) {
    return false;
  }

  if (REQUIRE_LINKED_BLOCKER_CLOSED) {
    let blockerCount = 0;
    let allBlockersClosed = true;
    if (releaseIssue.links && releaseIssue.links['depends on']) {
      releaseIssue.links['depends on'].forEach(function(blocker) {
        blockerCount += 1;
        if (!isClosed(blocker)) {
          allBlockersClosed = false;
        }
      });
    }
    if (blockerCount === 0 || !allBlockersClosed) {
      return false;
    }
  }

  return true;
}

function evaluateCriticalBugTriage(issue) {
  if (!ENABLE_CRITICAL_BUG_TRIAGE || !issue || hasTag(issue, GATE_TAG)) {
    return;
  }
  if (isClosed(issue)) {
    return;
  }
  for (let i = 0; i < TRIAGE_REQUIRED_TAGS.length; i += 1) {
    if (!hasTag(issue, TRIAGE_REQUIRED_TAGS[i])) {
      return;
    }
  }
  // Fail closed on missing owner mapping.
  if (!MAPPED_TRIAGE_LOGIN) {
    return;
  }
  // Preserve existing owner (never overwrite an already-assigned issue).
  if (issue.fields && issue.fields.Assignee) {
    return;
  }
  const assignee = entities.User && typeof entities.User.findByLogin === 'function'
    ? entities.User.findByLogin(MAPPED_TRIAGE_LOGIN)
    : null;
  if (!assignee) {
    return;
  }
  issue.fields.Assignee = assignee;
  if (typeof issue.addTag === 'function' && !hasTag(issue, TRIAGE_ASSIGNED_TAG)) {
    issue.addTag(TRIAGE_ASSIGNED_TAG);
  }
}

exports.rule = entities.Issue.onChange({
  title: 'Portage Native Workflow Rules',
  guard: function(ctx) {
    const stateChanged = ctx.issue.isChanged('State');
    if (stateChanged) return true;
    if (!ENABLE_CRITICAL_BUG_TRIAGE) return false;
    const reported = Boolean(ctx.issue.becomesReported);
    const tagsAdded = Boolean(ctx.issue.tags && ctx.issue.tags.added && ctx.issue.tags.added.isNotEmpty());
    return reported || tagsAdded;
  },
  action: function(ctx) {
    if (ctx.issue.isChanged('State')) {
      const candidates = collectReleaseCandidates(ctx.issue);
      candidates.forEach(function(releaseIssue) {
        const currentState = releaseIssue.fields.State && releaseIssue.fields.State.name;
        // Shipped Done always stays Done.
        if (currentState === CLOSED_STATE) {
          return;
        }
        const prereqsMet = evaluateReleaseGate(releaseIssue);
        if (prereqsMet) {
          if (currentState !== TARGET_STATE) {
            releaseIssue.fields.State = ctx.State.Ready || TARGET_STATE;
          }
          if (ENABLE_REGRESSION_GUARD && hasTag(releaseIssue, RISK_TAG) && typeof releaseIssue.removeTag === 'function') {
            releaseIssue.removeTag(RISK_TAG);
          }
        } else if (ENABLE_REGRESSION_GUARD && currentState === TARGET_STATE) {
          releaseIssue.fields.State = ctx.State.InReview || REVIEW_STATE;
          if (typeof releaseIssue.addTag === 'function' && !hasTag(releaseIssue, RISK_TAG)) {
            releaseIssue.addTag(RISK_TAG);
          }
        }
      });
    }
    if (ENABLE_CRITICAL_BUG_TRIAGE) {
      evaluateCriticalBugTriage(ctx.issue);
    }
  },
  requirements: {
    State: {
      type: entities.State.fieldType,
${stateReqs.join(',\n')}
    }${extraReqs}
  }
});
`;

  const titleParts = [requireBlocker ? 'Release Gate (Subtasks + Blocker)' : 'Release Gate (Subtasks Only)'];
  if (enableRegressionGuard) titleParts.push('Regression Guard');
  if (enableTriage) titleParts.push('Critical Bug Triage');

  const appManifestJson = JSON.stringify(
    {
      name: workflowName,
      title: `Portage: ${titleParts.join(' + ')}`,
      version: '1.1.0',
      vendor: {
        name: 'Portage',
        url: 'https://portage.open-agentic-web.local',
        email: 'portage@open-agentic-web.local'
      }
    },
    null,
    2
  );

  const packageJson = JSON.stringify(
    {
      name: workflowName,
      version: '1.1.0',
      description: 'Compiled by Portage from user-declared board workflow rules.'
    },
    null,
    2
  );

  const zipBuffer = buildZipBuffer([
    { name: 'manifest.json', content: appManifestJson },
    { name: 'package.json', content: packageJson },
    { name: 'portage-release-gate.js', content: ruleSource }
  ]);

  const sha256 = crypto.createHash('sha256').update(ruleSource).digest('hex');

  return {
    workflowName,
    ruleFilename: 'portage-release-gate.js',
    requireLinkedBlockerClosed: requireBlocker,
    enableRegressionGuard,
    enableCriticalBugTriage: enableTriage,
    mappedTriageLogin: triageLogin || null,
    targetState,
    reviewState,
    closedState,
    ruleSource,
    appManifestJson,
    packageJson,
    zipBuffer,
    zipByteLength: zipBuffer.length,
    sha256
  };
}
