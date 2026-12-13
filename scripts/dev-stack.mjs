import { createWorkbenchServer } from '../apps/workbench/server.mjs';
import { createFlatBoardServer } from '../peers/flatboard-rejector/server.mjs';
import { createYouTrackPeerServer } from '../peers/youtrack-peer/server.mjs';
import { createReferenceDestinationServer } from '../apps/reference-destination/server.mjs';

const ports = {
  workbench: Number(process.env.PORTAGE_PORT || 4100),
  rejector: Number(process.env.FLATBOARD_PORT || 4101),
  youtrackPeer: Number(process.env.YOUTRACK_PEER_PORT || 4102),
  referenceDest: Number(process.env.REFERENCE_DEST_PORT || 4103)
};

const refDest = createReferenceDestinationServer({ port: ports.referenceDest });
const rejector = createFlatBoardServer({ port: ports.rejector });
const backendMode = process.env.YOUTRACK_URL && process.env.YOUTRACK_TOKEN
  ? 'YOUTRACK_LIVE'
  : 'LOCAL_SANDBOX_FIXTURE';

const ytPeer = createYouTrackPeerServer({
  port: ports.youtrackPeer,
  referenceDestinationUrl: `http://127.0.0.1:${ports.referenceDest}`,
  youtrackUrl: process.env.YOUTRACK_URL || '',
  youtrackToken: process.env.YOUTRACK_TOKEN || '',
  backendMode
});
const workbench = createWorkbenchServer({
  port: ports.workbench,
  localDemoManifest: backendMode === 'LOCAL_SANDBOX_FIXTURE'
    ? `http://127.0.0.1:${ports.youtrackPeer}/agent-manifest.json`
    : undefined,
  rejectorOrigin: `http://127.0.0.1:${ports.rejector}`
});

function listen(server, port) {
  return new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
}

await Promise.all([
  listen(refDest, ports.referenceDest),
  listen(rejector, ports.rejector),
  listen(ytPeer, ports.youtrackPeer),
  listen(workbench, ports.workbench)
]);

console.log(`Portage local multi-origin stack running (Peer mode: ${backendMode}):`);
console.log(`  Portage Workbench (Screens 1 & 2): http://127.0.0.1:${ports.workbench}`);
console.log(`  Pre-loaded Rejector Peer:          http://127.0.0.1:${ports.rejector}/agent-manifest.json`);
console.log(`  Connect-by-URL Peer (paste in UI): http://127.0.0.1:${ports.youtrackPeer}/agent-manifest.json`);
if (backendMode === 'YOUTRACK_LIVE') {
  console.log(`  Live Destination (Screen 3):       ${process.env.YOUTRACK_URL}`);
} else {
  console.log(`  Reference Destination (Screen 3):  http://127.0.0.1:${ports.referenceDest} (LOCAL_SANDBOX_FIXTURE)`);
}

function shutdown() {
  workbench.close();
  rejector.close();
  ytPeer.close();
  refDest.close();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
