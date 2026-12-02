// Starts the API for Playwright on its own port and database, so E2E never touches the developer's data.
// Locally the SpacecraftE2E database is dropped first (the API re-creates it through migrations), which makes
// every run start from an empty database: the seeded-admin test then always finds a fresh admin.
// In CI the job provides a throwaway SQL Server and ConnectionStrings__Default, so nothing is dropped.
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..', '..', '..');
const env = { ...process.env };

if (!process.env.CI) {
  const password = readDotEnv(join(root, '.env'), 'MSSQL_SA_PASSWORD');
  if (!password) {
    console.error('MSSQL_SA_PASSWORD not found in .env. Run ./scripts/dev-up.ps1 -ServicesOnly first.');
    process.exit(1);
  }

  // The password reaches sqlcmd through the environment (docker exec -e NAME), never the command line.
  const drop = spawnSync(
    'docker',
    [
      'exec',
      '-e',
      'SQLCMDPASSWORD',
      'spacecraft-sqlserver-1',
      '/opt/mssql-tools18/bin/sqlcmd',
      '-S',
      'localhost',
      '-U',
      'sa',
      '-C',
      '-b',
      '-Q',
      "IF DB_ID('SpacecraftE2E') IS NOT NULL BEGIN ALTER DATABASE SpacecraftE2E SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE SpacecraftE2E; END",
    ],
    { stdio: 'inherit', env: { ...env, SQLCMDPASSWORD: password } },
  );
  if (drop.status !== 0) {
    console.error(
      'Could not reset the E2E database. Is the SQL Server container running (./scripts/dev-up.ps1 -ServicesOnly)?',
    );
    process.exit(1);
  }

  env.ConnectionStrings__Default = `Server=127.0.0.1,14333;Database=SpacecraftE2E;User Id=sa;Password=${password};TrustServerCertificate=true;Encrypt=true`;
}

const api = spawn(
  'dotnet',
  ['run', '--project', join(root, 'server/src/Spacecraft.Api'), '--no-launch-profile'],
  {
    stdio: 'inherit',
    env,
  },
);

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => api.kill(signal));
}
api.on('exit', (code) => process.exit(code ?? 0));

function readDotEnv(path, name) {
  try {
    for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
      const match = new RegExp(`^\\s*${name}=(.*)$`).exec(line);
      if (match) return match[1].trim();
    }
  } catch {
    // Missing .env: handled by the caller.
  }
  return null;
}
