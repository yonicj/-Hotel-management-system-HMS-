import { execSync } from 'child_process';
import path from 'path';

export default async function globalSetup() {
  const repoRoot = path.resolve(__dirname, '../..');
  execSync('pnpm db:reset:e2e', {
    cwd: repoRoot,
    stdio: 'inherit',
  });
}
