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
    centralHeader.writeUInt32LE(0, 38);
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

export function compileYouTrackWorkflow(ruleSpec) {
  const targetState = String(ruleSpec.targetListName || 'Ready');
  const closedState = String(ruleSpec.closedListName || 'Done');
  const requireBlocker = Boolean(ruleSpec.requireLinkedBlockerClosed);
  const workflowName = requireBlocker
    ? 'portage-release-gate-with-blocker'
    : 'portage-release-gate-subtasks-only';

  const ruleSource = `const entities = require('@jetbrains/youtrack-scripting-api/entities');

const TARGET_STATE = ${JSON.stringify(targetState)};
const CLOSED_STATE = ${JSON.stringify(closedState)};
const REQUIRE_LINKED_BLOCKER_CLOSED = ${JSON.stringify(requireBlocker)};
const GATE_TAG = 'portage-release-gate';

function isClosed(issue) {
  return Boolean(issue && issue.fields && issue.fields.State && issue.fields.State.name === CLOSED_STATE);
}

function hasGateTag(issue) {
  let matched = false;
  if (!issue || !issue.tags) return false;
  issue.tags.forEach(function(tag) {
    if (tag && tag.name === GATE_TAG) {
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
    if (hasGateTag(issue)) {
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

exports.rule = entities.Issue.onChange({
  title: 'Portage Release Readiness Gate',
  guard: function(ctx) {
    return ctx.issue.isChanged('State');
  },
  action: function(ctx) {
    const candidates = collectReleaseCandidates(ctx.issue);
    candidates.forEach(function(releaseIssue) {
      const currentState = releaseIssue.fields.State && releaseIssue.fields.State.name;
      if (currentState === TARGET_STATE || currentState === CLOSED_STATE) {
        return;
      }
      if (evaluateReleaseGate(releaseIssue)) {
        releaseIssue.fields.State = ctx.State[TARGET_STATE] || TARGET_STATE;
      }
    });
  },
  requirements: {
    State: {
      type: entities.State.fieldType,
      Ready: { name: TARGET_STATE },
      Done: { name: CLOSED_STATE }
    }
  }
});
`;

  const appManifestJson = JSON.stringify(
    {
      name: workflowName,
      title: requireBlocker
        ? 'Portage Release Gate (Subtasks + Blocker)'
        : 'Portage Release Gate (Subtasks Only)',
      version: '1.0.0',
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
      version: '1.0.0',
      description: 'Compiled by Portage from a user-declared release readiness rule.'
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
    targetState,
    closedState,
    ruleSource,
    appManifestJson,
    packageJson,
    zipBuffer,
    zipByteLength: zipBuffer.length,
    sha256
  };
}
