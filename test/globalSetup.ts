import { execSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
    server.on('error', reject);
  });

// Every test run gets its own real Postgres in a temp folder, built from our real
// migrations. Nothing here can touch the development or production databases.
export default async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tx-test-pg-'));
  const port = await freePort();
  // Tests use TCP only. Avoid depending on a writable system socket directory.
  const pg = new EmbeddedPostgres({
    databaseDir: dir,
    user: 'tx',
    password: 'tx',
    port,
    persistent: false,
    initdbFlags: ['--encoding=UTF8'],
    postgresFlags: ['-c', 'unix_socket_directories='],
    onLog: () => {},
    onError: () => {},
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('tx_test');

  const url = `postgresql://tx:tx@localhost:${port}/tx_test`;
  execSync('npx prisma migrate deploy', { env: { ...process.env, DATABASE_URL: url }, stdio: 'pipe' });
  process.env.DATABASE_URL = url;

  return async () => {
    await pg.stop();
    // After cleanup, remove the embedded database's exit hooks. Its
    // beforeExit forces exit(0) on failed tests, and its synchronous exit
    // handler calls an async callback without a completion function.
    const requireFromPg = createRequire(createRequire(import.meta.url).resolve('embedded-postgres'));
    const hooks = requireFromPg('async-exit-hook');
    for (const event of ['beforeExit', 'exit']) {
      if (hooks.hookedEvents().includes(event)) hooks.unhookEvent(event);
    }
    fs.rmSync(dir, { recursive: true, force: true });
  };
}
