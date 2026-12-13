import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const outDir = path.join(rootDir, 'dist-pages');

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDir(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

fs.rmSync(outDir, { recursive: true, force: true });
copyDir(path.join(rootDir, 'apps/workbench/public'), outDir);

fs.mkdirSync(path.join(outDir, 'packages/contract'), { recursive: true });
fs.copyFileSync(
  path.join(rootDir, 'packages/contract/domain.mjs'),
  path.join(outDir, 'packages/contract/domain.mjs')
);

fs.mkdirSync(path.join(outDir, 'contracts'), { recursive: true });
fs.copyFileSync(
  path.join(rootDir, 'packages/contract/portage-contract.v1.json'),
  path.join(outDir, 'contracts/portage-contract.v1.json')
);

fs.mkdirSync(path.join(outDir, 'fixtures'), { recursive: true });
fs.copyFileSync(
  path.join(rootDir, 'fixtures/trello-release-board.json'),
  path.join(outDir, 'fixtures/trello-release-board.json')
);

fs.writeFileSync(path.join(outDir, '.nojekyll'), '', 'utf8');
console.log(`Built static GitHub Pages bundle at ${outDir}`);
