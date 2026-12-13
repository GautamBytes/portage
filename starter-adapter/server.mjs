import http from 'node:http';
import { WWAW_PROFILE_02, PORTAGE_CONTRACT_VERSION } from '../packages/contract/domain.mjs';
import { setCorsHeaders, sendJson, readJsonBody } from '../packages/contract/http-utils.mjs';

// Minimal Profile 0.2 destination peer template for outside contributors.
// Implement /api/adapter/propose and /api/adapter/commit against your own destination backend.
export function createStarterPeerServer({ port = Number(process.env.STARTER_PORT || 4110) } = {}) {
  return http.createServer(async (req, res) => {
    setCorsHeaders(res);
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const host = req.headers.host || `127.0.0.1:${port}`;
    const origin = `http://${host}`;
    const url = new URL(req.url || '/', origin);

    if (req.method === 'GET' && url.pathname === '/agent-manifest.json') {
      sendJson(res, 200, {
        profile: WWAW_PROFILE_02,
        brand: {
          name: 'Starter Destination Peer',
          tagline: 'Minimal Portage Profile 0.2 adapter template',
          origin,
          role: 'destination-peer'
        },
        networks: [
          {
            name: 'starter_destination_importer',
            front_man: 'starter_negotiator',
            hocon: './starter.network.json',
            description: 'Template destination agent conforming to Portage Contract v1.0.0.'
          }
        ],
        peer_policy: 'open',
        portage_adapter: {
          contract_version: PORTAGE_CONTRACT_VERSION,
          destination_id: 'starter-destination',
          backend_mode: 'EXTERNAL_NATIVE',
          capabilities: {
            subtasks: true,
            dependency_links: true,
            native_rules: true
          },
          endpoints: {
            propose: '/api/adapter/propose',
            commit: '/api/adapter/commit',
            readback: '/api/adapter/sessions/{sessionId}/readback'
          }
        }
      });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/starter.network.json') {
      sendJson(res, 200, {
        profile: WWAW_PROFILE_02,
        network_name: 'starter_destination_importer',
        tools: [
          {
            name: 'starter_negotiator',
            instructions: 'Receive schema-only metadata, map checklists to subtasks, and compile a native destination rule.'
          }
        ]
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/adapter/propose') {
      const body = await readJsonBody(req);
      const predicates = body.schemaMetadata?.userDeclaredRule?.predicates || [];
      sendJson(res, 200, {
        sessionId: 'sess_starter_example',
        destinationId: 'starter-destination',
        destinationName: 'Starter Destination Peer',
        backendMode: 'EXTERNAL_NATIVE',
        status: 'READY_FOR_APPROVAL',
        canApproveCommit: false,
        summary: `Template proposal received ${predicates.length} rule predicates. Wire /api/adapter/commit to your real destination backend.`,
        items: [
          {
            aspect: 'user_rule',
            label: 'Native rule',
            disposition: 'Translated',
            detail: 'Replace this template handler with your destination native rule compiler.'
          }
        ],
        consequence: 'Template peer only. Implement /api/adapter/commit and isolated workspace readback to pass conformance.'
      });
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.STARTER_PORT || 4110);
  createStarterPeerServer({ port }).listen(port, '127.0.0.1', () => {
    console.log(`Starter Destination Peer listening at http://127.0.0.1:${port}`);
  });
}
