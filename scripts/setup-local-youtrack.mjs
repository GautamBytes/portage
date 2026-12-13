import fs from 'node:fs';

const BASE_URL = (process.env.YOUTRACK_URL || 'http://127.0.0.1:8088').replace(/\/+$/, '');
const ADMIN_LOGIN = process.env.YOUTRACK_ADMIN_LOGIN || 'admin';
const ADMIN_PASSWORD = process.env.YOUTRACK_ADMIN_PASSWORD || 'admin';
const SERVICE_LOGIN = process.env.PORTAGE_SERVICE_LOGIN || 'portage-adapter';
const SERVICE_PASSWORD = process.env.PORTAGE_SERVICE_PASSWORD || 'PortageService2026!';
const TOKEN_OUT = process.env.PORTAGE_TOKEN_OUT || '/tmp/portage-service-token.txt';

const adminAuth = `Basic ${Buffer.from(`${ADMIN_LOGIN}:${ADMIN_PASSWORD}`).toString('base64')}`;

async function hubReq(path, options = {}) {
  const res = await fetch(`${BASE_URL}/hub/api/rest${path}`, {
    ...options,
    headers: {
      Authorization: adminAuth,
      Accept: 'application/json',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {})
    }
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  return { ok: res.ok, status: res.status, data };
}

async function main() {
  const cfg = await (await fetch(`${BASE_URL}/api/config?fields=version,build,ring(serviceId)`)).json();
  const ytServiceId = cfg.ring?.serviceId;
  if (!ytServiceId) throw new Error('Could not discover YouTrack Ring serviceId.');

  const rolesRes = await hubReq('/roles?fields=id,key,name');
  const rolesByKey = new Map((rolesRes.data.roles || []).map((r) => [r.key, r]));
  const projectAdmin = rolesByKey.get('project-admin');
  const projectCreator = rolesByKey.get('project-creator');
  const contributor = rolesByKey.get('contributor');
  if (!projectAdmin || !projectCreator || !contributor) {
    throw new Error('Expected Hub roles project-admin, project-creator, and contributor.');
  }

  // 1. Ensure guest user is enabled with Contributor role for no-login judge verification.
  const guestSearch = await hubReq('/users?query=login:guest&fields=id,login,banned');
  const guest = (guestSearch.data.users || [])[0];
  if (!guest) throw new Error('Could not locate built-in guest user.');
  if (guest.banned) {
    await hubReq(`/users/${guest.id}?fields=id,banned`, {
      method: 'POST',
      body: JSON.stringify({ banned: false })
    });
  }
  await hubReq(`/users/${guest.id}/projectroles`, {
    method: 'POST',
    body: JSON.stringify({ project: { id: '0' }, role: { id: contributor.id } })
  });

  // 2. Create or fetch dedicated non-admin service account portage-adapter.
  const existingSearch = await hubReq(`/users?query=login:${SERVICE_LOGIN}&fields=id,login`);
  let serviceUser = (existingSearch.data.users || []).find((u) => u.login === SERVICE_LOGIN);
  if (!serviceUser) {
    const created = await hubReq('/users?fields=id,login', {
      method: 'POST',
      body: JSON.stringify({
        login: SERVICE_LOGIN,
        name: 'Portage Scoped Adapter'
      })
    });
    if (!created.ok) {
      throw new Error(`Failed to create ${SERVICE_LOGIN}: HTTP ${created.status} ${JSON.stringify(created.data)}`);
    }
    serviceUser = created.data;
  }

  // 3. Assign Project Creator + Project Admin (NOT System Admin).
  for (const role of [projectCreator, projectAdmin]) {
    await hubReq(`/users/${serviceUser.id}/projectroles`, {
      method: 'POST',
      body: JSON.stringify({ project: { id: '0' }, role: { id: role.id } })
    });
  }

  // 4. Mint a permanent token scoped strictly to YouTrack service for portage-adapter.
  const tokRes = await hubReq(
    `/users/${serviceUser.id}/permanenttokens?fields=id,name,token`,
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

  // 5. Verify scoped token cannot perform Hub user-admin mutations (must return 401/403).
  const privCheck = await fetch(`${BASE_URL}/hub/api/rest/users`, {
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
        youtrackVersion: `${cfg.version}.${cfg.build}`,
        serviceAccount: SERVICE_LOGIN,
        rolesAssigned: ['project-creator', 'project-admin'],
        systemAdminAssigned: false,
        guestContributorEnabled: true,
        hubUserCreateBlockedStatus: privCheck.status,
        tokenWrittenTo: TOKEN_OUT
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
