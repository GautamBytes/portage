import crypto from 'node:crypto';

const DEFAULT_LABELS = [
  ['status:backlog', 'd4c5f9'],
  ['status:in-progress', 'fbca04'],
  ['status:in-review', '5319e7'],
  ['status:ready', '0e8a16'],
  ['status:done', '1d76db'],
  ['regression-risk', 'd93f0b'],
  ['bug', 'd73a4a'],
  ['p1', 'b60205'],
  ['triage:assigned', '0075ca'],
  ['portage-release-gate', '2859ec']
];

function stateToGitHubStatusLabel(listName) {
  return `status:${String(listName || 'backlog').trim().toLowerCase().replace(/\s+/g, '-')}`;
}

export function deriveReleaseStateFromGitHubIssue(issue, targetState = 'Ready', reviewState = 'In Review') {
  const labels = new Set((issue?.labels || []).map((l) => (typeof l === 'string' ? l : l.name)));
  if (issue?.state === 'closed' || labels.has('status:done')) return 'Done';
  const targetLabel = `status:${String(targetState || 'Ready').toLowerCase().replace(/\s+/g, '-')}`;
  if (labels.has(targetLabel)) return targetState;
  return reviewState;
}

export function deriveItemStateFromGitHubIssue(issue) {
  if (issue?.state === 'closed' && issue?.state_reason === 'completed') return 'Done';
  if (issue?.state === 'closed') return `Closed (${issue.state_reason || 'not_planned'})`;
  return 'In Progress';
}

export class GitHubLiveDriver {
  constructor({ repo, token, apiBaseUrl = 'https://api.github.com' }) {
    this.repo = String(repo || '').trim();
    this.token = String(token || '').trim();
    this.apiBaseUrl = String(apiBaseUrl || 'https://api.github.com').replace(/\/+$/, '');
    this.ensuredBaseLabels = false;
  }

  get configured() {
    return Boolean(this.repo && this.repo.includes('/') && this.token);
  }

  get repoHtmlUrl() {
    return `https://github.com/${this.repo}`;
  }

  redact(text) {
    if (!this.token) return String(text || '');
    return String(text || '').split(this.token).join('[REDACTED]');
  }

  async request(apiPath, options = {}, { auth = true } = {}) {
    if (auth && !this.configured) {
      throw new Error('GitHub live driver requires GITHUB_SANDBOX_REPO and GITHUB_TOKEN.');
    }
    const headers = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'portage-github-peer',
      ...(auth ? { Authorization: `Bearer ${this.token}` } : {}),
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {})
    };
    const res = await fetch(`${this.apiBaseUrl}/repos/${this.repo}${apiPath}`, {
      ...options,
      headers
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { raw: text };
    }
    return { ok: res.ok, status: res.status, data };
  }

  async verifyConnectivity() {
    return this.request('');
  }

  async ensureLabel(name, color = 'ededed') {
    const res = await this.request('/labels', {
      method: 'POST',
      body: JSON.stringify({ name, color })
    });
    if (!res.ok && res.status !== 422) {
      throw new Error(this.redact(`Failed creating GitHub label "${name}": HTTP ${res.status}`));
    }
  }

  async ensureBaseLabels() {
    if (this.ensuredBaseLabels) return;
    for (const [name, color] of DEFAULT_LABELS) {
      await this.ensureLabel(name, color);
    }
    this.ensuredBaseLabels = true;
  }

  async createMilestone(title) {
    const res = await this.request('/milestones', {
      method: 'POST',
      body: JSON.stringify({ title })
    });
    if (!res.ok) {
      throw new Error(this.redact(`Failed creating milestone "${title}": HTTP ${res.status} ${JSON.stringify(res.data)}`));
    }
    return res.data;
  }

  async createIssue({ title, body = '', labels = [], milestone = null, state = 'open', stateReason = 'completed', assignees = [] }) {
    const payload = { title, body, labels };
    if (milestone) payload.milestone = milestone;
    if (assignees.length > 0) payload.assignees = assignees;
    const res = await this.request('/issues', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      throw new Error(this.redact(`Failed creating GitHub issue "${title}": HTTP ${res.status} ${JSON.stringify(res.data)}`));
    }
    if (state === 'closed') {
      await this.setIssueState(res.data.number, 'closed', { stateReason });
    }
    return res.data;
  }

  async setIssueState(issueNumber, ghState, { stateReason = 'completed' } = {}) {
    const body = ghState === 'closed'
      ? { state: 'closed', state_reason: stateReason || 'completed' }
      : { state: 'open' };
    const res = await this.request(`/issues/${issueNumber}`, {
      method: 'PATCH',
      body: JSON.stringify(body)
    });
    if (!res.ok) {
      throw new Error(this.redact(`Failed updating GitHub issue #${issueNumber}: HTTP ${res.status} ${JSON.stringify(res.data)}`));
    }
    return res.data;
  }

  async addLabels(issueNumber, labels) {
    if (!labels.length) return;
    const res = await this.request(`/issues/${issueNumber}/labels`, {
      method: 'POST',
      body: JSON.stringify({ labels })
    });
    if (!res.ok) {
      throw new Error(this.redact(`Failed adding labels on #${issueNumber}: HTTP ${res.status}`));
    }
  }

  async removeLabel(issueNumber, labelName) {
    const res = await this.request(`/issues/${issueNumber}/labels/${encodeURIComponent(labelName)}`, {
      method: 'DELETE'
    });
    if (!res.ok && res.status !== 404) {
      throw new Error(this.redact(`Failed removing label ${labelName} on #${issueNumber}: HTTP ${res.status}`));
    }
  }

  async linkSubIssue(parentNumber, subIssueDatabaseId) {
    const res = await this.request(`/issues/${parentNumber}/sub_issues`, {
      method: 'POST',
      body: JSON.stringify({ sub_issue_id: subIssueDatabaseId })
    });
    if (!res.ok) {
      throw new Error(this.redact(`Failed linking sub_issue to #${parentNumber}: HTTP ${res.status} ${JSON.stringify(res.data)}`));
    }
    return res.data;
  }

  async linkBlockedBy(releaseNumber, blockerDatabaseId) {
    const res = await this.request(`/issues/${releaseNumber}/dependencies/blocked_by`, {
      method: 'POST',
      body: JSON.stringify({ issue_id: blockerDatabaseId })
    });
    if (!res.ok) {
      throw new Error(this.redact(`Failed linking blocked_by on #${releaseNumber}: HTTP ${res.status} ${JSON.stringify(res.data)}`));
    }
    return res.data;
  }

  async putRunConfigFile(runId, runConfig) {
    const filePath = `.portage/runs/${encodeURIComponent(runId)}.json`;
    const contentB64 = Buffer.from(JSON.stringify(runConfig, null, 2), 'utf8').toString('base64');
    // Retry briefly on HTTP 409 in case two concurrent judge commits write to the repo default branch simultaneously.
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const existing = await this.request(`/contents/${filePath}`);
      const body = {
        message: `Portage per-run rule config for ${runId}`,
        content: contentB64
      };
      if (existing.ok && existing.data?.sha) {
        body.sha = existing.data.sha;
      }
      const put = await this.request(`/contents/${filePath}`, {
        method: 'PUT',
        body: JSON.stringify(body)
      });
      if (put.ok) return put.data;
      if (put.status !== 409 || attempt === 3) {
        throw new Error(this.redact(`Failed writing ${filePath}: HTTP ${put.status} ${JSON.stringify(put.data)}`));
      }
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
  }

  async getLatestActionsRunId() {
    const res = await this.request('/actions/runs?event=issues&per_page=5');
    if (!res.ok || !Array.isArray(res.data?.workflow_runs) || res.data.workflow_runs.length === 0) {
      return 0;
    }
    return res.data.workflow_runs[0].id || 0;
  }

  async waitForActionsConvergence(afterRunId, { timeoutMs = 45000 } = {}) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const res = await this.request('/actions/runs?event=issues&per_page=10');
      const runs = Array.isArray(res.data?.workflow_runs)
        ? res.data.workflow_runs.filter((r) => r.id > afterRunId)
        : [];
      if (runs.length > 0 && runs.every((r) => r.status === 'completed')) {
        const latest = runs[0];
        return {
          completed: true,
          pending: false,
          actionsRunId: latest.id,
          conclusion: latest.conclusion,
          actionsRunUrl: latest.html_url,
          elapsedMs: Date.now() - started
        };
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
    return {
      completed: false,
      pending: true,
      actionsRunId: null,
      conclusion: 'in_progress',
      actionsRunUrl: `${this.repoHtmlUrl}/actions`,
      elapsedMs: Date.now() - started
    };
  }

  async readIssue(issueNumber) {
    const res = await this.request(`/issues/${issueNumber}`);
    if (!res.ok) {
      throw new Error(this.redact(`Failed reading GitHub issue #${issueNumber}: HTTP ${res.status}`));
    }
    return res.data;
  }

  async readSubIssues(releaseNumber) {
    const res = await this.request(`/issues/${releaseNumber}/sub_issues?per_page=100`);
    if (!res.ok) return [];
    return Array.isArray(res.data) ? res.data : [];
  }

  async readBlockedBy(releaseNumber) {
    const res = await this.request(`/issues/${releaseNumber}/dependencies/blocked_by?per_page=100`);
    if (!res.ok) return [];
    return Array.isArray(res.data) ? res.data : [];
  }

  async markReleaseShippedDone(releaseNumber, { readyLabel = 'status:ready', doneLabel = 'status:done' } = {}) {
    await this.removeLabel(releaseNumber, readyLabel);
    await this.addLabels(releaseNumber, [doneLabel]);
    await this.setIssueState(releaseNumber, 'closed', { stateReason: 'completed' });
  }

  async provisionBoardWorkspace(commitPayload, compiled) {
    const check = await this.verifyConnectivity();
    if (!check.ok) {
      throw new Error(this.redact(`GitHub sandbox repo "${this.repo}" unreachable: HTTP ${check.status}`));
    }
    await this.ensureBaseLabels();

    const runId = `gh_${crypto.randomBytes(3).toString('hex')}`;
    const runLabel = `run:${runId}`;
    await this.ensureLabel(runLabel, 'ededed');
    const milestone = await this.createMilestone(runLabel);

    const cardIdToIssue = new Map();
    const createdSubtasks = [];
    const createdIssues = [];

    for (const card of commitPayload.cards) {
      const isTarget = card.id === commitPayload.ruleSpec.targetCardId;
      const statusLabel = stateToGitHubStatusLabel(card.listName);
      const labels = [runLabel, statusLabel];
      if (isTarget) labels.push('portage-release-gate');
      for (const lbl of card.labels || []) {
        const clean = String(lbl).toLowerCase();
        if (clean === 'p1' || clean === 'bug') labels.push(clean);
      }

      const issue = await this.createIssue({
        title: `[${runId}] ${card.name}`,
        body: `Imported by Portage (${commitPayload.boardName}). Run scope: \`${runId}\`.`,
        labels: [...new Set(labels)],
        milestone: milestone.number,
        state: card.listName === 'Done' ? 'closed' : 'open',
        stateReason: 'completed'
      });
      cardIdToIssue.set(card.id, issue);
      createdIssues.push({ ...issue, kind: isTarget ? 'release_card' : 'card', sourceCardId: card.id });

      for (const cl of card.checklists || []) {
        for (const item of cl.items || []) {
          const sub = await this.createIssue({
            title: `[${runId}] ${item.name}`,
            body: `Review checklist item translated to native GitHub sub-issue for \`${runId}\`.`,
            labels: [runLabel],
            milestone: milestone.number,
            state: item.complete ? 'closed' : 'open',
            stateReason: 'completed'
          });
          await this.linkSubIssue(issue.number, sub.id);
          createdSubtasks.push(sub);
          createdIssues.push({ ...sub, kind: 'subtask', sourceCardId: item.id });
        }
      }
    }

    let dependencyLinks = 0;
    const blockerIssues = [];
    const blockerNumSet = new Set();
    for (const card of commitPayload.cards) {
      const from = cardIdToIssue.get(card.id);
      if (!from) continue;
      for (const link of card.links || []) {
        const to = cardIdToIssue.get(link.targetCardId);
        if (to) {
          await this.linkBlockedBy(from.number, to.id);
          dependencyLinks += 1;
          blockerIssues.push(to);
          blockerNumSet.add(to.number);
        }
      }
    }

    const releaseIssue = cardIdToIssue.get(commitPayload.ruleSpec.targetCardId);
    const unrelatedDoneIssue = createdIssues.find(
      (i) =>
        i.kind === 'card' &&
        i.number !== releaseIssue.number &&
        !blockerNumSet.has(i.number) &&
        commitPayload.cards.find((c) => c.id === i.sourceCardId)?.listName === 'Done'
    ) || null;

    // Commit per-run rule config LAST so baseline issue creation never triggers premature rules.
    const runConfig = {
      ...compiled.runConfig,
      runId,
      milestoneNumber: milestone.number,
      releaseIssueNumber: releaseIssue.number
    };
    await this.putRunConfigFile(runId, runConfig);

    return {
      workspaceId: runId,
      projectShortName: runId,
      milestoneNumber: milestone.number,
      milestoneTitle: milestone.title,
      backendMode: 'GITHUB_LIVE',
      repo: this.repo,
      repoUrl: this.repoHtmlUrl,
      workspaceUrl: `${this.repoHtmlUrl}/issues?q=milestone%3A${encodeURIComponent(runLabel)}`,
      releaseIssueUrl: releaseIssue.html_url,
      actionsUrl: `${this.repoHtmlUrl}/actions`,
      releaseIssueNumber: releaseIssue.number,
      subtaskNumbers: createdSubtasks.map((s) => s.number),
      blockerNumbers: blockerIssues.map((b) => b.number),
      unrelatedNumbers: unrelatedDoneIssue ? [unrelatedDoneIssue.number] : [],
      runConfig,
      counts: {
        totalIssues: createdIssues.length,
        importedCards: commitPayload.cards.length,
        translatedSubtasks: createdSubtasks.length,
        subtaskLinks: createdSubtasks.length,
        dependencyLinks
      }
    };
  }
}
