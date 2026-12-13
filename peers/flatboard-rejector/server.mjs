import http from 'node:http';
import {
  WWAW_PROFILE_02,
  PORTAGE_CONTRACT_VERSION
} from '../../packages/contract/domain.mjs';
import { setCorsHeaders, sendJson, readJsonBody } from '../../packages/contract/http-utils.mjs';

export function buildFlatBoardProposal(schemaMetadata) {
  const predicates = schemaMetadata?.userDeclaredRule?.predicates || ['all_review_items_complete'];
  const requiresBlocker = predicates.includes('linked_blocker_closed');
  const hasRegressionGuard = Boolean(schemaMetadata?.optionalRules?.regressionGuard?.enabled) || predicates.includes('regression_guard_on_reopen');
  const hasTriage = Boolean(schemaMetadata?.optionalRules?.criticalBugTriage?.enabled);
  const targetState = schemaMetadata?.userDeclaredRule?.action?.targetState || 'Ready';
  const checklistItemCount = schemaMetadata?.targetCardShape?.reviewItemCount || 0;

  const items = [
    {
      aspect: 'cards_and_lists',
      label: 'Cards, lists, and labels',
      disposition: 'Preserved',
      detail: `${schemaMetadata?.boardStats?.cardCount ?? 0} cards and ${schemaMetadata?.boardStats?.listCount ?? 0} columns map 1:1.`
    },
    {
      aspect: 'checklists',
      label: `Review checklist (${checklistItemCount} items)`,
      disposition: 'Translated',
      detail: 'Flattened into plain markdown bullets inside card description; individual completion events are lost.'
    },
    {
      aspect: 'linked_blocker',
      label: 'Linked blocker relationship',
      disposition: requiresBlocker ? 'Blocked' : 'Translated',
      detail: requiresBlocker
        ? 'FlatBoard stores card links only as static URLs and cannot query linked blocker state.'
        : 'Converted to a plain URL reference in description.'
    },
    {
      aspect: 'user_rule',
      label: `Native rule (-> ${targetState})`,
      disposition: 'Blocked',
      detail: requiresBlocker
        ? `Cannot enforce "all review items complete AND linked blocker closed -> ${targetState}" natively. Cards would stay in In Review forever without manual moves.`
        : `Cannot enforce "all review items complete -> ${targetState}" natively. No destination-side automation exists.`
    }
  ];

  if (hasRegressionGuard) {
    items.push({
      aspect: 'regression_guard',
      label: 'Release regression guard',
      disposition: 'Blocked',
      detail: 'FlatBoard cannot watch reopened prerequisites or demote a Ready release back to In Review with regression-risk.'
    });
  }

  if (hasTriage) {
    items.push({
      aspect: 'critical_bug_triage',
      label: 'Critical bug triage',
      disposition: 'Blocked',
      detail: 'FlatBoard has no automated owner triage rule and cannot assign unowned critical bugs or enforce fail-closed owner mappings.'
    });
  }

  return {
    destinationId: 'flatboard-lite',
    destinationName: 'FlatBoard Lite',
    backendMode: 'REJECTOR_ONLY',
    status: 'BLOCKED',
    canApproveCommit: false,
    summary:
      'FlatBoard Lite imports cards and labels but has no native issue-change workflow engine. Your declared workflow rules cannot run after import.',
    items,
    consequence: `Refused: FlatBoard Lite would preserve all ${schemaMetadata?.boardStats?.cardCount ?? 0} cards, but your declared ${targetState} workflow rules would silently stop working after migration.`
  };
}

export function createFlatBoardServer({ port = Number(process.env.FLATBOARD_PORT || 4101) } = {}) {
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
      sendJson(res, 200, {
        profile: WWAW_PROFILE_02,
        brand: {
          name: 'FlatBoard Lite',
          tagline: 'Minimal Kanban board peer (no native workflow automation)',
          origin,
          role: 'destination-peer'
        },
        networks: [
          {
            name: 'flatboard_importer',
            front_man: 'flatboard_schema_negotiator',
            hocon: './flatboard.network.json',
            description: 'Evaluates board schema compatibility and flags unsupported workflow rules.'
          }
        ],
        peer_policy: 'open',
        portage_adapter: {
          contract_version: PORTAGE_CONTRACT_VERSION,
          destination_id: 'flatboard-lite',
          backend_mode: 'REJECTOR_ONLY',
          capabilities: {
            subtasks: false,
            dependency_links: false,
            native_rules: false
          },
          endpoints: {
            propose: '/api/adapter/propose',
            commit: null,
            readback: null
          }
        }
      });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/flatboard.network.json') {
      sendJson(res, 200, {
        profile: WWAW_PROFILE_02,
        network_name: 'flatboard_importer',
        tools: [
          {
            name: 'flatboard_schema_negotiator',
            instructions:
              'Receive schema-only Portage metadata. Preserve cards and labels, flatten checklists to markdown bullets, and block any user-declared native workflow rule with explicit consequence text.',
            tools: ['flatboard_evaluate_schema']
          },
          {
            name: 'flatboard_evaluate_schema',
            instructions: 'Deterministic compatibility check against FlatBoard Lite capabilities.'
          }
        ]
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/adapter/propose') {
      try {
        const body = await readJsonBody(req);
        const proposal = buildFlatBoardProposal(body.schemaMetadata || body);
        sendJson(res, 200, proposal);
      } catch (err) {
        sendJson(res, err.statusCode || 400, { error: err.message });
      }
      return;
    }

    if (req.method === 'GET' && url.pathname === '/health') {
      sendJson(res, 200, { ok: true, service: 'flatboard-rejector' });
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  });

  return server;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT || process.env.FLATBOARD_PORT || 4101);
  const host = process.env.HOST || '0.0.0.0';
  const server = createFlatBoardServer({ port });
  server.listen(port, host, () => {
    console.log(`FlatBoard Rejector Peer listening at http://${host}:${port}`);
  });
}
