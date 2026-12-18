import { createServer } from 'http';
import { migrate } from '../scripts/migrate';
import { createApp } from './app';
import { env } from './config/env';
import { pool } from './db/pool';
import { startJobs } from './jobs/subscriptionWarnings';
import { startReportWorker } from './modules/reports/jobs';
import { startSupportWorker } from './modules/support/support.service';
import { attachSocket } from './modules/chat/chat.routes';
import { logger } from './utils/logger';

const app = createApp();

/**
 * The port is opened first, straight away: a hosting panel (and any load balancer) wants to see the app listening within seconds of
 * start. The schema update and the background workers follow once the port is open. Until the schema is ready every request except
 * /health gets a 503 "starting", so nothing runs against a half-migrated database.
 */
let ready = false;
const http = createServer((req, res) => {
  if (!ready && !(req.url ?? '').startsWith('/health')) {
    res.writeHead(503, { 'Content-Type': 'application/json', 'Retry-After': '5' });
    res.end(JSON.stringify({ error: { code: 'STARTING', message: 'The server is starting. Try again in a few seconds.' } }));
    return;
  }
  app(req, res);
});

http.listen(env.port, () => logger.info({ port: env.port }, 'AAYME API listening'));

async function prepare() {
  // The schema updates itself: pending migrations are applied before requests are served (set AUTO_MIGRATE=0 to manage it by hand).
  if (process.env.AUTO_MIGRATE !== '0') await migrate();
  await attachSocket(http).catch((e) => logger.error({ err: e }, 'socket setup failed'));
  ready = true;
  logger.info('AAYME API ready');
  startJobs();
  startReportWorker();
  startSupportWorker();
  pool.query<any[]>("SELECT COUNT(*) n FROM information_schema.triggers WHERE trigger_schema = DATABASE() AND trigger_name LIKE 'trg\\_%\\_no\\_%'")
    .then(([rows]) => { if (Number(rows[0].n) < 8) logger.warn('Database does not enforce append-only ledger history (triggers missing). See DEPLOYMENT.md.'); })
    .catch(() => {});
}
// A database that is not reachable yet is retried instead of ending the process, so the host keeps the app up and /health answers.
(async function boot() {
  for (let attempt = 1; ; attempt++) {
    try { await prepare(); return; }
    catch (err) { logger.fatal({ err, attempt }, 'startup could not finish (migration or database problem); trying again in 15 seconds'); await new Promise((r) => setTimeout(r, 15_000)); }
  }
})();

// Finish in-flight requests, then close the DB pool, so deploys don't drop requests.
function shutdown(signal: string) {
  logger.info({ signal }, 'shutting down');
  http.close(async () => { await pool.end().catch(() => {}); process.exit(0); });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (e) => logger.error({ err: e }, 'unhandledRejection'));
