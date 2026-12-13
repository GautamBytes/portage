import {
  validateProfile02Manifest,
  validateProfile02Network,
  toSchemaMetadata,
  toDesignatedCommitPayload
} from '/packages/contract/domain.mjs';

export class ConsentRequiredError extends Error {
  constructor(origin, manifestUrl) {
    super(`User consent required before contacting peer origin ${origin}`);
    this.name = 'ConsentRequiredError';
    this.origin = origin;
    this.manifestUrl = manifestUrl;
  }
}

export function normalizeManifestUrl(inputUrl) {
  const trimmed = String(inputUrl || '').trim();
  if (!trimmed) {
    throw new Error('Enter a destination Profile 0.2 URL.');
  }
  const parsed = new URL(trimmed);
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Peer URL must use http or https.');
  }
  if (parsed.pathname === '/' || parsed.pathname === '') {
    parsed.pathname = '/agent-manifest.json';
  }
  return {
    origin: parsed.origin,
    manifestUrl: parsed.toString()
  };
}

export class BrowserAgenticRuntime {
  constructor({ routerEndpoint = '/api/router/propose' } = {}) {
    this.routerEndpoint = routerEndpoint;
    this.consentedOrigins = new Set();
    this.loadedPeers = new Map();
    this.localManifest = null;
    this.localNetwork = null;
  }

  async bootLocalNetwork() {
    const manifestRes = await fetch('/agent-manifest.json');
    const manifest = await manifestRes.json();
    const manifestCheck = validateProfile02Manifest(manifest);
    if (!manifestCheck.valid) {
      throw new Error(`Invalid local manifest: ${manifestCheck.errors.join(' ')}`);
    }
    const netPath = manifest.networks[0].hocon;
    const netRes = await fetch(new URL(netPath, window.location.origin));
    const network = await netRes.json();
    const netCheck = validateProfile02Network(network);
    if (!netCheck.valid) {
      throw new Error(`Invalid local network: ${netCheck.errors.join(' ')}`);
    }
    this.localManifest = manifest;
    this.localNetwork = network;
    return { manifest, network };
  }

  grantOriginConsent(origin) {
    this.consentedOrigins.add(origin);
  }

  hasOriginConsent(origin) {
    return this.consentedOrigins.has(origin);
  }

  async loadPeer(inputUrl, { bypassConsentCheck = false } = {}) {
    const { origin, manifestUrl } = normalizeManifestUrl(inputUrl);
    if (!bypassConsentCheck && !this.consentedOrigins.has(origin)) {
      throw new ConsentRequiredError(origin, manifestUrl);
    }

    const manifestRes = await fetch(manifestUrl, { mode: 'cors' });
    if (!manifestRes.ok) {
      throw new Error(`Failed to fetch manifest from ${manifestUrl} (HTTP ${manifestRes.status}).`);
    }
    const manifest = await manifestRes.json();
    const manifestCheck = validateProfile02Manifest(manifest);
    if (!manifestCheck.valid) {
      throw new Error(`Peer manifest failed Profile 0.2 validation: ${manifestCheck.errors.join(' ')}`);
    }
    if (!manifest.portage_adapter) {
      throw new Error('Peer manifest is missing the portage_adapter contract section.');
    }

    const networkUrl = new URL(manifest.networks[0].hocon, manifestUrl).toString();
    const networkRes = await fetch(networkUrl, { mode: 'cors' });
    if (!networkRes.ok) {
      throw new Error(`Failed to fetch peer network JSON from ${networkUrl} (HTTP ${networkRes.status}).`);
    }
    const network = await networkRes.json();
    const netCheck = validateProfile02Network(network);
    if (!netCheck.valid) {
      throw new Error(`Peer network JSON failed validation: ${netCheck.errors.join(' ')}`);
    }

    const peer = { origin, manifestUrl, networkUrl, manifest, network };
    this.loadedPeers.set(origin, peer);
    return peer;
  }

  async requestRouterBrief(board, ruleSpec) {
    const schemaMetadata = toSchemaMetadata(board, ruleSpec);
    const res = await fetch(this.routerEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ schemaMetadata })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `Router error (HTTP ${res.status}).`);
    }
    const routerReply = await res.json();
    return { schemaMetadata, routerReply };
  }

  async negotiateWithPeer(peer, board, ruleSpec) {
    const { schemaMetadata, routerReply } = await this.requestRouterBrief(board, ruleSpec);
    const proposeUrl = new URL(peer.manifest.portage_adapter.endpoints.propose, peer.origin).toString();
    const res = await fetch(proposeUrl, {
      method: 'POST',
      mode: 'cors',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        schemaMetadata,
        routerBrief: routerReply.structuredBrief
      })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `Peer proposal failed (HTTP ${res.status}).`);
    }
    const proposal = await res.json();
    return { schemaMetadata, routerReply, proposal };
  }

  async commitApprovedImport(peer, proposal, board, ruleSpec) {
    const commitPath = peer.manifest.portage_adapter.endpoints.commit;
    if (!commitPath) {
      throw new Error('This peer cannot accept commits.');
    }
    const commitUrl = new URL(commitPath, peer.origin).toString();
    const commitPayload = toDesignatedCommitPayload(board, ruleSpec);
    const res = await fetch(commitUrl, {
      method: 'POST',
      mode: 'cors',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: proposal.sessionId,
        approved: true,
        commitPayload
      })
    });
    const receipt = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(receipt.error || `Commit failed (HTTP ${res.status}).`);
    }
    return receipt;
  }

  async verifySessionFrozen(receipt) {
    const res = await fetch(receipt.writeEndpointForFreezeTest, {
      method: 'POST',
      mode: 'cors',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ probe: 'post_commit_write_check' })
    });
    const data = await res.json().catch(() => ({}));
    return { rejectedWith403: res.status === 403, status: res.status, data };
  }
}
