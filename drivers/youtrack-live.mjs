import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import vm from 'node:vm';

const execFileAsync = promisify(execFile);

// Executes a compiled @jetbrains/youtrack-scripting-api Issue.onChange rule inside a sandboxed VM.
export function compileOnChangeRuleInVm(ruleSource, { resolveUser = null } = {}) {
  let registeredRule = null;

  const entities = {
    State: { fieldType: 'state[1]' },
    User: {
      fieldType: 'user[1]',
      findByLogin(login) {
        if (typeof resolveUser === 'function') {
          return resolveUser(login);
        }
        return null;
      }
    },
    Issue: {
      onChange(definition) {
        registeredRule = definition;
        return definition;
      }
    }
  };

  const sandbox = {
    exports: {},
    module: { exports: {} },
    require(specifier) {
      if (specifier === '@jetbrains/youtrack-scripting-api/entities') {
        return entities;
      }
      throw new Error(`Disallowed require in workflow VM: ${specifier}`);
    }
  };

  const script = new vm.Script(ruleSource, { filename: 'portage-release-gate.js' });
  script.runInNewContext(sandbox, { timeout: 250 });

  const rule = sandbox.exports.rule || registeredRule;
  if (!rule || typeof rule.guard !== 'function' || typeof rule.action !== 'function') {
    throw new Error('Compiled YouTrack rule did not export a valid Issue.onChange guard/action.');
  }
  return rule;
}

function resolveDefaultYouTrackAppBin() {
  if (process.env.YOUTRACK_APP_BIN) return process.env.YOUTRACK_APP_BIN;
  const localBin = path.resolve(process.cwd(), 'node_modules/.bin/youtrack-app');
  if (fs.existsSync(localBin)) return localBin;
  const tmpBin = '/tmp/portage-yt-cli/node_modules/.bin/youtrack-app';
  if (fs.existsSync(tmpBin)) return tmpBin;
  return 'youtrack-app';
}

export class YouTrackLiveDriver {
  constructor({
    baseUrl,
    token,
    youtrackAppBin = resolveDefaultYouTrackAppBin()
  }) {
    this.baseUrl = String(baseUrl || '').replace(/\/+$/, '');
    this.token = String(token || '');
    this.youtrackAppBin = youtrackAppBin;
    this.uploadedWorkflowKeys = new Set();
  }

  get configured() {
    return Boolean(this.baseUrl && this.token);
  }

  get appBinAvailable() {
    if (!this.youtrackAppBin) return false;
    if (path.isAbsolute(this.youtrackAppBin)) {
      return fs.existsSync(this.youtrackAppBin);
    }
    return true;
  }

  async request(apiPath, options = {}) {
    if (!this.configured) {
      throw new Error('YouTrack live driver requires YOUTRACK_URL and YOUTRACK_TOKEN.');
    }
    const res = await fetch(`${this.baseUrl}${apiPath}`, {
      ...options,
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: 'application/json',
        ...(options.body && !(options.body instanceof FormData)
          ? { 'Content-Type': 'application/json' }
          : {}),
        ...(options.headers || {})
      }
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text };
    }
    return { ok: res.ok, status: res.status, data: json };
  }

  async runCli(args) {
    try {
      const { stdout, stderr } = await execFileAsync(this.youtrackAppBin, args, {
        timeout: 30000,
        env: {
          ...process.env,
          YOUTRACK_HOST: this.baseUrl,
          YOUTRACK_TOKEN: this.token
        }
      });
      return { stdout: stdout.trim(), stderr: stderr.trim() };
    } catch (err) {
      const safeDetail = String(err.stderr || err.message || 'youtrack-app CLI error')
        .split(this.token)
        .join('[REDACTED]');
      throw new Error(`youtrack-app ${args.slice(0, 2).join(' ')} failed: ${safeDetail}`);
    }
  }

  async verifyConnectivity() {
    return this.request('/api/users/me?fields=id,login,name');
  }

  async ensureTag(tagName) {
    const search = await this.request(
      `/api/tags?fields=id,name&query=${encodeURIComponent(tagName)}`
    );
    const existing = Array.isArray(search.data)
      ? search.data.find((t) => t.name === tagName)
      : null;
    if (existing) return existing;

    const created = await this.request('/api/tags?fields=id,name', {
      method: 'POST',
      body: JSON.stringify({ name: tagName })
    });
    if (!created.ok) {
      throw new Error(`Failed to create YouTrack tag "${tagName}": HTTP ${created.status} ${JSON.stringify(created.data)}`);
    }
    return created.data;
  }

  async ensureStateFieldAndBundle(projectId, shortName, stateNames) {
    const cfList = await this.request(
      '/api/admin/customFieldSettings/customFields?fields=id,name,fieldType(id)'
    );
    const stateField = Array.isArray(cfList.data)
      ? cfList.data.find((f) => f.name === 'State' && f.fieldType?.id === 'state[1]')
      : null;
    if (!stateField) {
      throw new Error('Could not locate global State custom field in YouTrack.');
    }

    const sharedBundleName = 'Portage Release States';
    const existingBundles = await this.request(
      '/api/admin/customFieldSettings/bundles/state?fields=id,name,values(id,name,isResolved)'
    );
    let stateBundle = Array.isArray(existingBundles.data)
      ? existingBundles.data.find((b) => b.name === sharedBundleName)
      : null;

    if (!stateBundle) {
      const values = stateNames.map((name, idx) => ({
        name,
        isResolved: name === 'Done',
        ordinal: idx,
        $type: 'StateBundleElement'
      }));
      let bundleRes = await this.request(
        '/api/admin/customFieldSettings/bundles/state?fields=id,name,values(id,name,isResolved)',
        {
          method: 'POST',
          body: JSON.stringify({ name: sharedBundleName, values })
        }
      );
      if (!bundleRes.ok && bundleRes.status === 400) {
        bundleRes = await this.request(
          '/api/admin/customFieldSettings/bundles/state?fields=id,name,values(id,name,isResolved)',
          {
            method: 'POST',
            body: JSON.stringify({ name: `Portage States ${shortName}`, values })
          }
        );
      }
      if (!bundleRes.ok) {
        throw new Error(`Failed to create State bundle: HTTP ${bundleRes.status} ${JSON.stringify(bundleRes.data)}`);
      }
      stateBundle = bundleRes.data;
    }

    const existingFields = await this.request(
      `/api/admin/projects/${projectId}/customFields?fields=id,field(id,name)`
    );
    const existingStatePcf = Array.isArray(existingFields.data)
      ? existingFields.data.find((pcf) => pcf.field?.name === 'State')
      : null;

    if (existingStatePcf) {
      const updateRes = await this.request(
        `/api/admin/projects/${projectId}/customFields/${existingStatePcf.id}?fields=id,bundle(id,name)`,
        {
          method: 'POST',
          body: JSON.stringify({
            $type: 'StateProjectCustomField',
            bundle: { id: stateBundle.id, $type: 'StateBundle' },
            canBeEmpty: false
          })
        }
      );
      if (!updateRes.ok) {
        throw new Error(`Failed to update project State bundle: HTTP ${updateRes.status} ${JSON.stringify(updateRes.data)}`);
      }
    } else {
      const attachRes = await this.request(
        `/api/admin/projects/${projectId}/customFields?fields=id,field(name),bundle(id,name)`,
        {
          method: 'POST',
          body: JSON.stringify({
            $type: 'StateProjectCustomField',
            field: { id: stateField.id, $type: 'CustomField' },
            bundle: { id: stateBundle.id, $type: 'StateBundle' },
            canBeEmpty: false
          })
        }
      );
      if (!attachRes.ok) {
        throw new Error(`Failed to attach State field to project: HTTP ${attachRes.status} ${JSON.stringify(attachRes.data)}`);
      }
    }
    return stateBundle;
  }

  async createIsolatedProject({ name, shortName, leaderId }) {
    const res = await this.request('/api/admin/projects?fields=id,name,shortName', {
      method: 'POST',
      body: JSON.stringify({
        name,
        shortName,
        leader: { id: leaderId }
      })
    });
    if (!res.ok) {
      throw new Error(`Failed to create isolated YouTrack project: HTTP ${res.status} ${JSON.stringify(res.data)}`);
    }
    return res.data;
  }

  async uploadAndAttachWorkflowApp(compiled, projectShortName) {
    const uploadKey = `${compiled.workflowName}:${compiled.sha256}`;
    let uploadOut = { stdout: 'cached-in-instance' };

    if (!this.uploadedWorkflowKeys.has(uploadKey)) {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'portage-yt-app-'));
      try {
        fs.writeFileSync(path.join(tmpDir, 'manifest.json'), compiled.appManifestJson, 'utf8');
        fs.writeFileSync(path.join(tmpDir, compiled.ruleFilename), compiled.ruleSource, 'utf8');

        await this.runCli(['app', 'validate', '--directory', tmpDir]);
        uploadOut = await this.runCli(['app', 'upload', '--directory', tmpDir]);
        this.uploadedWorkflowKeys.add(uploadKey);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    }

    const attachOut = await this.runCli([
      'app',
      'attach',
      '--app',
      compiled.workflowName,
      '--project',
      projectShortName
    ]);
    const enableOut = await this.runCli([
      'app',
      'enable',
      '--app',
      compiled.workflowName,
      '--project',
      projectShortName
    ]);

    try {
      await this.runCli([
        'app',
        'detach',
        '--app',
        '@jetbrains/youtrack-workflow-subtasks',
        '--project',
        projectShortName
      ]);
    } catch {
      // Not attached on clean custom projects.
    }

    const reqErrors = await this.runCli([
      'app',
      'requirement-errors',
      '--app',
      compiled.workflowName,
      '--json'
    ]);
    return {
      uploadOut: uploadOut.stdout,
      attachOut: attachOut.stdout,
      enableOut: enableOut.stdout,
      requirementErrors: reqErrors.stdout ? JSON.parse(reqErrors.stdout) : null
    };
  }

  async deleteProjectIfPermitted(projectId) {
    try {
      const res = await this.request(`/api/admin/projects/${projectId}`, { method: 'DELETE' });
      return res.ok;
    } catch {
      return false;
    }
  }

  async createIssue({ projectId, summary, description = '', stateName, tagIds = [] }) {
    const res = await this.request(
      '/api/issues?fields=id,idReadable,summary,customFields(name,value(name)),tags(id,name)',
      {
        method: 'POST',
        body: JSON.stringify({
          project: { id: projectId },
          summary,
          description,
          customFields: [
            {
              name: 'State',
              $type: 'StateIssueCustomField',
              value: { name: stateName }
            }
          ],
          tags: tagIds.map((id) => ({ id }))
        })
      }
    );
    if (!res.ok) {
      throw new Error(`Failed to create YouTrack issue "${summary}": HTTP ${res.status} ${JSON.stringify(res.data)}`);
    }
    return res.data;
  }

  async applyLinkCommand(issueIdReadable, query) {
    const res = await this.request('/api/commands', {
      method: 'POST',
      body: JSON.stringify({
        query,
        issues: [{ idReadable: issueIdReadable }]
      })
    });
    if (!res.ok) {
      throw new Error(`Failed to run YouTrack command "${query}" on ${issueIdReadable}: HTTP ${res.status} ${JSON.stringify(res.data)}`);
    }
    return res.data;
  }

  async setIssueState(issueIdReadable, stateName) {
    const res = await this.request(
      `/api/issues/${issueIdReadable}?fields=id,idReadable,summary,customFields(name,value(name))`,
      {
        method: 'POST',
        body: JSON.stringify({
          customFields: [
            {
              name: 'State',
              $type: 'StateIssueCustomField',
              value: { name: stateName }
            }
          ]
        })
      }
    );
    if (!res.ok) {
      throw new Error(`Failed to set State="${stateName}" on ${issueIdReadable}: HTTP ${res.status} ${JSON.stringify(res.data)}`);
    }
    return res.data;
  }

  async readIssue(issueIdReadable) {
    const res = await this.request(
      `/api/issues/${issueIdReadable}?fields=id,idReadable,summary,customFields(name,value(name,login)),tags(name),links(direction,linkType(name,sourceToTarget,targetToSource),issues(idReadable,summary,customFields(name,value(name))))`
    );
    if (!res.ok) {
      throw new Error(`Failed to read issue ${issueIdReadable}: HTTP ${res.status}`);
    }
    const stateField = (res.data.customFields || []).find((f) => f.name === 'State');
    const assigneeField = (res.data.customFields || []).find((f) => f.name === 'Assignee');
    return {
      ...res.data,
      stateName: stateField?.value?.name || null,
      assigneeLogin: assigneeField?.value?.login || null
    };
  }

  async ensureAssigneeFieldAndUsers(projectId) {
    const existingFields = await this.request(
      `/api/admin/projects/${projectId}/customFields?fields=id,field(id,name),bundle(id,name,aggregatedUsers(id,login,name))`
    );
    let assigneePcf = Array.isArray(existingFields.data)
      ? existingFields.data.find((pcf) => pcf.field?.name === 'Assignee')
      : null;

    if (!assigneePcf) {
      const cfList = await this.request(
        '/api/admin/customFieldSettings/customFields?fields=id,name,fieldType(id)'
      );
      const assigneeField = Array.isArray(cfList.data)
        ? cfList.data.find((f) => f.name === 'Assignee' && f.fieldType?.id === 'user[1]')
        : null;
      if (!assigneeField) {
        throw new Error('Could not locate global Assignee custom field in YouTrack.');
      }
      const bundles = await this.request(
        '/api/admin/customFieldSettings/bundles/user?fields=id,name,aggregatedUsers(id,login,name)'
      );
      const userBundle = Array.isArray(bundles.data) && bundles.data.length > 0 ? bundles.data[0] : null;
      if (!userBundle) {
        throw new Error('Could not locate a user bundle for Assignee in YouTrack.');
      }
      const attachRes = await this.request(
        `/api/admin/projects/${projectId}/customFields?fields=id,field(name),bundle(id,name,aggregatedUsers(id,login,name))`,
        {
          method: 'POST',
          body: JSON.stringify({
            $type: 'UserProjectCustomField',
            field: { id: assigneeField.id, $type: 'CustomField' },
            bundle: { id: userBundle.id, $type: 'UserBundle' },
            canBeEmpty: true
          })
        }
      );
      if (!attachRes.ok) {
        throw new Error(`Failed attaching Assignee field: HTTP ${attachRes.status} ${JSON.stringify(attachRes.data)}`);
      }
      assigneePcf = attachRes.data;
    }

    const users = assigneePcf?.bundle?.aggregatedUsers || [];
    return {
      pcf: assigneePcf,
      assignableLogins: users.map((u) => u.login).filter(Boolean)
    };
  }

  async createCriticalBugIssue({ projectId, summary, stateName = 'In Progress', tagNames = [], assigneeLogin = null }) {
    const tagObjs = [];
    for (const tagName of tagNames) {
      const t = await this.ensureTag(tagName);
      tagObjs.push({ id: t.id });
    }
    const customFields = [
      {
        name: 'State',
        $type: 'StateIssueCustomField',
        value: { name: stateName }
      }
    ];
    if (assigneeLogin) {
      customFields.push({
        name: 'Assignee',
        $type: 'SingleUserIssueCustomField',
        value: { login: assigneeLogin }
      });
    }
    const res = await this.request(
      '/api/issues?fields=id,idReadable,summary,customFields(name,value(name,login)),tags(id,name)',
      {
        method: 'POST',
        body: JSON.stringify({
          project: { id: projectId },
          summary,
          customFields,
          tags: tagObjs
        })
      }
    );
    if (!res.ok) {
      throw new Error(`Failed creating critical bug issue "${summary}": HTTP ${res.status} ${JSON.stringify(res.data)}`);
    }
    const stateField = (res.data.customFields || []).find((f) => f.name === 'State');
    const assigneeField = (res.data.customFields || []).find((f) => f.name === 'Assignee');
    return {
      ...res.data,
      stateName: stateField?.value?.name || null,
      assigneeLogin: assigneeField?.value?.login || null
    };
  }

  async provisionBoardWorkspace(commitPayload, compiled) {
    const me = await this.verifyConnectivity();
    if (!me.ok) {
      throw new Error(`YouTrack auth failed: HTTP ${me.status}`);
    }
    const suffix = crypto.randomBytes(2).toString('hex').toUpperCase();
    const shortName = `PG${suffix}`;
    const project = await this.createIsolatedProject({
      name: `Portage ${shortName} (${commitPayload.boardName})`,
      shortName,
      leaderId: me.data.id
    });

    const stateNames = ['Backlog', 'In Progress', 'In Review', 'Ready', 'Done'];
    await this.ensureStateFieldAndBundle(project.id, shortName, stateNames);
    const gateTag = await this.ensureTag('portage-release-gate');
    if (compiled.enableRegressionGuard) {
      await this.ensureTag('regression-risk');
    }
    let assignableLogins = [me.data.login].filter(Boolean);
    if (compiled.enableCriticalBugTriage) {
      await this.ensureTag('bug');
      await this.ensureTag('p1');
      await this.ensureTag('triage:assigned');
      const assigneeInfo = await this.ensureAssigneeFieldAndUsers(project.id);
      if (assigneeInfo.assignableLogins.length > 0) {
        assignableLogins = assigneeInfo.assignableLogins;
      }
    }

    const cardIdToIssue = new Map();
    const createdSubtasks = [];
    const createdIssues = [];

    for (const card of commitPayload.cards) {
      const isTarget = card.id === commitPayload.ruleSpec.targetCardId;
      const issue = await this.createIssue({
        projectId: project.id,
        summary: card.name,
        stateName: stateNames.includes(card.listName) ? card.listName : 'Backlog',
        tagIds: isTarget ? [gateTag.id] : []
      });
      cardIdToIssue.set(card.id, issue);
      createdIssues.push({ ...issue, kind: isTarget ? 'release_card' : 'card', sourceCardId: card.id });

      for (const cl of card.checklists || []) {
        for (const item of cl.items || []) {
          const sub = await this.createIssue({
            projectId: project.id,
            summary: item.name,
            stateName: item.complete ? 'Done' : 'In Progress'
          });
          await this.applyLinkCommand(sub.idReadable, `subtask of ${issue.idReadable}`);
          createdSubtasks.push(sub);
          createdIssues.push({ ...sub, kind: 'subtask', sourceCardId: item.id });
        }
      }
    }

    let dependencyLinks = 0;
    const blockerIssues = [];
    const blockerIdSet = new Set();
    for (const card of commitPayload.cards) {
      const from = cardIdToIssue.get(card.id);
      if (!from) continue;
      for (const link of card.links || []) {
        const to = cardIdToIssue.get(link.targetCardId);
        if (to) {
          await this.applyLinkCommand(from.idReadable, `depends on ${to.idReadable}`);
          dependencyLinks += 1;
          blockerIssues.push(to);
          blockerIdSet.add(to.idReadable);
        }
      }
    }

    const appInstall = await this.uploadAndAttachWorkflowApp(compiled, shortName);
    const releaseIssue = cardIdToIssue.get(commitPayload.ruleSpec.targetCardId);
    const unrelatedDoneIssue = createdIssues.find(
      (i) =>
        i.kind === 'card' &&
        i.idReadable !== releaseIssue.idReadable &&
        !blockerIdSet.has(i.idReadable) &&
        commitPayload.cards.find((c) => c.id === i.sourceCardId)?.listName === 'Done'
    ) || null;

    return {
      workspaceId: project.id,
      projectShortName: shortName,
      backendMode: 'YOUTRACK_LIVE',
      workspaceUrl: `${this.baseUrl}/issues/${shortName}`,
      releaseIssueUrl: `${this.baseUrl}/issue/${releaseIssue.idReadable}`,
      releaseIssueId: releaseIssue.idReadable,
      subtaskIds: createdSubtasks.map((s) => s.idReadable),
      blockerIds: blockerIssues.map((b) => b.idReadable),
      unrelatedIssueIds: unrelatedDoneIssue ? [unrelatedDoneIssue.idReadable] : [],
      assignableLogins,
      defaultLeaderLogin: me.data.login || null,
      counts: {
        totalIssues: createdIssues.length,
        importedCards: commitPayload.cards.length,
        translatedSubtasks: createdSubtasks.length,
        subtaskLinks: createdSubtasks.length,
        dependencyLinks
      },
      appInstall
    };
  }
}
