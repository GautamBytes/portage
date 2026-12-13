import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  validateProfile02Manifest,
  validateProfile02Network
} from '../packages/contract/domain.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

test('Portage workbench public manifest and network conform to Profile 0.2', () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(rootDir, 'apps/workbench/public/agent-manifest.json'), 'utf8')
  );
  const network = JSON.parse(
    fs.readFileSync(path.join(rootDir, 'apps/workbench/public/portage.network.json'), 'utf8')
  );
  assert.equal(validateProfile02Manifest(manifest).valid, true);
  assert.equal(validateProfile02Network(network).valid, true);
  assert.equal(manifest.llm_router.byok_required, false);
});

test('Workbench HTML references only existing public assets and contains no hardcoded secrets or Peer B URL', () => {
  const html = fs.readFileSync(path.join(rootDir, 'apps/workbench/public/index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(rootDir, 'apps/workbench/public/app.js'), 'utf8');
  const runtimeJs = fs.readFileSync(
    path.join(rootDir, 'apps/workbench/public/runtime/agentic-runtime.js'),
    'utf8'
  );

  assert.ok(fs.existsSync(path.join(rootDir, 'apps/workbench/public/styles.css')));
  assert.equal(html.includes('./styles.css'), true);
  assert.equal(html.includes('./app.js'), true);
  assert.equal(appJs.includes('YOUTRACK_TOKEN'), false);
  assert.equal(runtimeJs.includes('YOUTRACK_TOKEN'), false);
  assert.equal(appJs.includes('127.0.0.1:4102'), false);
  assert.equal(html.includes('127.0.0.1:4102'), false);
  const proofView = fs.readFileSync(path.join(rootDir, 'peers/youtrack-peer/proof-view.mjs'), 'utf8');
  assert.equal(proofView.includes('[hidden]{display:none!important}'), true);
});
