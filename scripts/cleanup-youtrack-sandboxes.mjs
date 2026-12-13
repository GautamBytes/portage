const BASE_URL = (process.env.YOUTRACK_URL || 'http://127.0.0.1:8088').replace(/\/+$/, '');
const TOKEN = process.env.YOUTRACK_TOKEN || '';
const DRY_RUN = process.argv.includes('--dry-run');

if (!TOKEN) {
  console.error('Set YOUTRACK_TOKEN to clean up disposable Portage PG* projects.');
  process.exit(1);
}

async function yt(path, options = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      Accept: 'application/json',
      ...(options.headers || {})
    }
  });
  const text = await res.text();
  return { ok: res.ok, status: res.status, data: text ? JSON.parse(text) : null };
}

async function main() {
  const res = await yt('/api/admin/projects?fields=id,shortName,name');
  if (!res.ok) {
    throw new Error(`Failed to list projects: HTTP ${res.status}`);
  }
  const disposable = (res.data || []).filter((p) => /^PG[0-9A-F]{4}$/.test(p.shortName));
  const deleted = [];
  const failed = [];

  for (const proj of disposable) {
    if (DRY_RUN) {
      deleted.push({ id: proj.id, shortName: proj.shortName, dryRun: true });
      continue;
    }
    const del = await yt(`/api/admin/projects/${proj.id}`, { method: 'DELETE' });
    if (del.ok) {
      deleted.push({ id: proj.id, shortName: proj.shortName });
    } else {
      failed.push({ id: proj.id, shortName: proj.shortName, status: del.status });
    }
  }

  console.log(JSON.stringify({ totalMatched: disposable.length, deleted, failed }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
