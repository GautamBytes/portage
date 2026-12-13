import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setCorsHeaders, sendJson, readJsonBody, createRateLimiter } from '../../packages/contract/http-utils.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../..');
const publicDir = path.join(__dirname, 'public');

const MIME_TYPES = {
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8'
};

function serveFile(res, filePath) {
  if (!fs.existsSync(filePath)) {
    sendJson(res, 404, { error: 'Not found' });
    return;
  }
  const ext = path.extname(filePath);
  setCorsHeaders(res);
  res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
}

export function createWorkbenchServer({
  port = Number(process.env.PORTAGE_PORT || 4100),
  localDemoManifest,
  rejectorOrigin = process.env.FLATBOARD_ORIGIN || 'http://127.0.0.1:4101'
} = {}) {
  const routerRateLimit = createRateLimiter({ windowMs: 60_000, maxRequests: 60 });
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

    if (req.method === 'GET' && url.pathname === '/agent-manifest.json') {
      const manifest = JSON.parse(fs.readFileSync(path.join(publicDir, 'agent-manifest.json'), 'utf8'));
      manifest.brand = { ...manifest.brand, origin };
      sendJson(res, 200, manifest);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/health') {
      sendJson(res, 200, { ok: true, service: 'portage-workbench' });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/config') {
      sendJson(res, 200, {
        origin,
        rejectorOrigin,
        localDemoManifest,
        routerMode: process.env.PORTAGE_LLM_API_KEY ? 'scoped_server_llm' : 'deterministic_no_key_default',
        privacyDefault: 'schema_only_no_board_text'
      });
      return;
    }

    // Server-side scoped model router: accepts only schema metadata, never private board text, and keeps secrets off client assets.
    if (req.method === 'POST' && url.pathname === '/api/router/propose') {
      const limit = routerRateLimit(req);
      if (!limit.allowed) {
        sendJson(res, 429, { error: 'Rate limit exceeded.', retryAfterSeconds: limit.retryAfterSeconds });
        return;
      }
      try {
        const body = await readJsonBody(req);
        if (body.cards || body.boardName || body.rawBoard) {
          sendJson(res, 400, {
            error: 'Schema-only router rejects private board text. Send schemaMetadata only.'
          });
          return;
        }
        const meta = body.schemaMetadata;
        if (!meta || meta.privacyMode !== 'schema_only_no_board_text') {
          sendJson(res, 400, { error: 'Expected schemaMetadata with privacyMode=schema_only_no_board_text.' });
          return;
        }
        const predicates = meta.userDeclaredRule?.predicates || [];
        const targetState = meta.userDeclaredRule?.action?.targetState || 'Ready';
        const hasRegression = Boolean(meta.optionalRules?.regressionGuard?.enabled) || predicates.includes('regression_guard_on_reopen');
        const hasTriage = Boolean(meta.optionalRules?.criticalBugTriage?.enabled);
        sendJson(res, 200, {
          routerMode: process.env.PORTAGE_LLM_API_KEY ? 'scoped_server_llm' : 'deterministic_no_key_default',
          privacyVerified: true,
          structuredBrief: {
            requiredCapabilities: [
              'subtasks_or_checklist_events',
              ...(predicates.includes('linked_blocker_closed') ? ['dependency_links'] : []),
              'native_state_transition_rule',
              ...(hasRegression ? ['regression_guard_on_reopen'] : []),
              ...(hasTriage ? ['critical_bug_triage_fail_closed'] : [])
            ],
            targetState,
            predicates,
            guidance: predicates.includes('linked_blocker_closed')
              ? `Require destination peer to map checklist items to trackable subtasks, preserve blocker dependency, and install native rules enforcing every enabled safeguard.`
              : `Require destination peer to map checklist items to trackable subtasks and install native rules enforcing every enabled safeguard.`
          }
        });
      } catch (err) {
        sendJson(res, err.statusCode || 400, { error: err.message });
      }
      return;
    }

    if (req.method === 'GET' && url.pathname === '/fixtures/trello-release-board.json') {
      serveFile(res, path.join(rootDir, 'fixtures/trello-release-board.json'));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/contracts/portage-contract.v1.json') {
      serveFile(res, path.join(rootDir, 'packages/contract/portage-contract.v1.json'));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/packages/contract/domain.mjs') {
      serveFile(res, path.join(rootDir, 'packages/contract/domain.mjs'));
      return;
    }

    if (req.method === 'GET') {
      const rel = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
      const candidate = path.resolve(publicDir, rel);
      if (!candidate.startsWith(publicDir)) {
        sendJson(res, 403, { error: 'Forbidden' });
        return;
      }
      serveFile(res, candidate);
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  });

  return server;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT || process.env.PORTAGE_PORT || 4100);
  const host = process.env.HOST || '0.0.0.0';
  const server = createWorkbenchServer({ port });
  server.listen(port, host, () => {
    console.log(`Portage Workbench listening at http://${host}:${port}`);
  });
}
