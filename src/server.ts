import { mailLastError, mailStatus } from './services/mailer';
import { storageStatus } from './services/storage';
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
let lastDbCode: string | null = null;      // only the error code is shown on /health (the full message stays in the log)
const dbWhere = `${env.db.user}@${env.db.host}:${env.db.port}/${env.db.database}`;
async function dbUp(): Promise<boolean> {
  try { await Promise.race([pool.query('SELECT 1'), new Promise((_, no) => setTimeout(() => no(new Error('database did not answer within 3 seconds')), 3000))]); return true; }
  catch (e: any) { lastDbCode = String(e?.code ?? 'UNREACHABLE'); logger.warn({ database: dbWhere, code: e?.code, reason: String(e?.sqlMessage ?? e?.message ?? e).slice(0, 200) }, 'database check failed'); return false; }
}
const http = createServer(async (req, res) => {
  // /health says whether the app is up, whether start-up finished, and whether the database answers: enough to see what is wrong without a log
  if ((req.url ?? '').split('?')[0] === '/health') {
    const db = await dbUp();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    const st = await storageStatus();
    res.end(JSON.stringify({ ok: true, ready, db, ...(db ? {} : { db_problem: lastDbCode }), ...st, mail: mailStatus(), ...(mailLastError() ? { mail_problem: mailLastError() } : {}) }));
    return;
  }
  if (!ready) {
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
  // pictures kept inside the app folder are deleted by the next deploy: say so in the log at every start (and on /health)
  storageStatus().then((st) => { if (!st.storage_persistent) logger.warn({ storage: st.storage }, st.storage_warning); }).catch(() => {});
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
    catch (err: any) {
      lastDbCode = String(err?.code ?? 'STARTUP_FAILED');
      logger.fatal({ attempt, database: dbWhere, code: err?.code, reason: String(err?.sqlMessage ?? err?.message ?? err).slice(0, 200) }, `startup could not finish: check DB_HOST, DB_PORT, DB_USER, DB_PASSWORD and DB_NAME; trying again in 15 seconds`);
      await new Promise((r) => setTimeout(r, 15_000));
    }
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
