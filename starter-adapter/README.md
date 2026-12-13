# Portage Destination Adapter Contributor Guide

Build and host an independent destination peer that connects to an unmodified Portage workbench at runtime.

## Contract requirements

1. Serve `/agent-manifest.json` with `Access-Control-Allow-Origin: *` and `profile: "worldwide-agentic-web-mvp/0.2"`.
2. Include `networks[]` pointing to a CORS-reachable Profile 0.2 network JSON (`hocon` field).
3. Include `portage_adapter` matching `packages/contract/portage-contract.v1.json` (`contract_version: "1.0.0"`).
4. Accept schema-only metadata at `POST /api/adapter/propose` without requiring private board text.
5. Accept explicit user approval (`approved: true`) plus designated commit fields at `POST /api/adapter/commit`.
6. Provision an isolated disposable workspace, install the native rule (`all review items complete`, plus optional `linked blocker closed`), freeze the import session to read-only (return HTTP `403` on subsequent writes), and expose an independent read-only readback URL.

## Run the starter and verify conformance

```bash
node starter-adapter/server.mjs
node conformance/test-external-peer.mjs http://127.0.0.1:4110
```

## Independent contributor test status

No outside contributor has independently built and verified an external adapter against this contract yet. This repository provides the frozen schema, starter server, and standalone conformance checker (`conformance/test-external-peer.mjs`) required to run that test.
