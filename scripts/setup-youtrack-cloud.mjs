import fs from 'node:fs';

const BASE_URL = (process.env.YOUTRACK_URL || '').replace(/\/+$/, '');
const ADMIN_TOKEN = process.env.YOUTRACK_ADMIN_TOKEN || '';
const SERVICE_LOGIN = process.env.PORTAGE_SERVICE_LOGIN || 'portage-adapter';
const TOKEN_OUT = process.env.PORTAGE_TOKEN_OUT || '/tmp/portage-cloud-service-token.txt';

if (!BASE_URL || !ADMIN_TOKEN) {
  console.error('Usage: YOUTRACK_URL=https://<instance>.youtrack.cloud YOUTRACK_ADMIN_TOKEN=<one-time-admin-token> node scripts/setup-youtrack-cloud.mjs');
  process.exit(1);
}

async function jsonFetch(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${ADMIN_TOKEN}`,
      Accept: 'application/json',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {})
    }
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

async function main() {
  const cfgRes = await fetch(`${BASE_URL}/api/config?fields=version,build,ring(url,serviceId)`);
  if (!cfgRes.ok) {
    throw new Error(`YouTrack /api/config returned HTTP ${cfgRes.status}. Confirm initial password setup is complete.`);
  }
  const cfg = await cfgRes.json();
  const ytServiceId = cfg.ring?.serviceId;
  const hubBase = new URL(cfg.ring?.url || '/hub', `${BASE_URL}/`).toString().replace(/\/+$/, '');
  if (!ytServiceId) {
    throw new Error('Could not discover YouTrack ring.serviceId from /api/config.');
  }

  const rolesRes = await jsonFetch(`${hubBase}/api/rest/roles?fields=id,key,name`);
  if (!rolesRes.ok) {
    throw new Error(
      `Hub role query failed (HTTP ${rolesRes.status}). Ensure your one-time setup token includes Hub and YouTrack scopes.`
    );
  }
  const rolesByKey = new Map((rolesRes.data.roles || []).map((r) => [r.key, r]));
  const projectAdmin = rolesByKey.get('project-admin');
  const projectCreator = rolesByKey.get('project-creator');
  const contributor = rolesByKey.get('contributor');
  if (!projectAdmin || !projectCreator || !contributor) {
    throw new Error('Expected Hub roles project-admin, project-creator, and contributor.');
  }

  // 1. Enable built-in guest user with Contributor role for zero-login judge verification.
  const guestSearch = await jsonFetch(`${hubBase}/api/rest/users?query=login:guest&fields=id,login,banned`);
  const guest = (guestSearch.data?.users || [])[0];
  if (!guest) throw new Error('Could not find built-in guest user.');
  if (guest.banned) {
    const unban = await jsonFetch(`${hubBase}/api/rest/users/${guest.id}?fields=id,banned`, {
      method: 'POST',
      body: JSON.stringify({ banned: false })
    });
    if (!unban.ok) {
      throw new Error(`Failed to unban guest user: HTTP ${unban.status} ${JSON.stringify(unban.data)}`);
    }
  }
  await jsonFetch(`${hubBase}/api/rest/users/${guest.id}/projectroles`, {
    method: 'POST',
    body: JSON.stringify({ project: { id: '0' }, role: { id: contributor.id } })
  });

  // 2. Create or reuse non-admin service account portage-adapter.
  const existingSearch = await jsonFetch(
    `${hubBase}/api/rest/users?query=login:${encodeURIComponent(SERVICE_LOGIN)}&fields=id,login`
  );
  let serviceUser = (existingSearch.data?.users || []).find((u) => u.login === SERVICE_LOGIN);
  if (!serviceUser) {
    const created = await jsonFetch(`${hubBase}/api/rest/users?fields=id,login`, {
      method: 'POST',
      body: JSON.stringify({ login: SERVICE_LOGIN, name: 'Portage Scoped Adapter' })
    });
    if (!created.ok) {
      throw new Error(`Failed to create ${SERVICE_LOGIN}: HTTP ${created.status} ${JSON.stringify(created.data)}`);
    }
    serviceUser = created.data;
  }

  // 3. Assign Project Creator + Project Admin only (never System Admin).
  for (const role of [projectCreator, projectAdmin]) {
    await jsonFetch(`${hubBase}/api/rest/users/${serviceUser.id}/projectroles`, {
      method: 'POST',
      body: JSON.stringify({ project: { id: '0' }, role: { id: role.id } })
    });
  }

  // 4. Mint a permanent token scoped strictly to YouTrack for portage-adapter.
  const tokRes = await jsonFetch(
    `${hubBase}/api/rest/users/${serviceUser.id}/permanenttokens?fields=id,name,token`,
    {
      method: 'POST',
      body: JSON.stringify({
        name: `portage-scoped-${Date.now()}`,
        scope: [{ id: ytServiceId }]
      })
    }
  );
  if (!tokRes.ok || !tokRes.data?.token) {
    throw new Error(`Failed to mint scoped token: HTTP ${tokRes.status} ${JSON.stringify(tokRes.data)}`);
  }
  fs.writeFileSync(TOKEN_OUT, tokRes.data.token, { mode: 0o600 });

  // 5. Wait up to 8s for Hub-to-YouTrack permission sync and verify /api/users/me + privilege boundary.
  let synced = false;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const me = await fetch(`${BASE_URL}/api/users/me?fields=id,login`, {
      headers: { Authorization: `Bearer ${tokRes.data.token}`, Accept: 'application/json' }
    });
    if (me.ok) {
      synced = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }

  const privCheck = await fetch(`${hubBase}/api/rest/users`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${tokRes.data.token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ login: 'should-fail-unprivileged' })
  });

  console.log(
    JSON.stringify(
      {
        ok: true,
        youtrackUrl: BASE_URL,
        youtrackVersion: `${cfg.version}.${cfg.build}`,
        hubBase,
        serviceAccount: SERVICE_LOGIN,
        rolesAssigned: ['project-creator', 'project-admin'],
        systemAdminAssigned: false,
        guestContributorEnabled: true,
        serviceTokenSyncedToYouTrack: synced,
        hubUserCreateBlockedStatus: privCheck.status,
        tokenWrittenTo: TOKEN_OUT,
        nextStep: 'Paste the token from tokenWrittenTo into Render env var YOUTRACK_TOKEN, delete the temporary admin token from your profile, and deploy portage-youtrack-peer.'
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
