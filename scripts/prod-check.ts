import 'dotenv/config';
import path from 'path';

// usage: npm run prod-check        (run it on the server, where the real settings are; it changes nothing and prints no secrets)
// A checklist of the settings that decide whether a live AAYME API is safe. FAIL = fix before launch. WARN = decide on purpose. OK = fine.
type Level = 'OK' | 'WARN' | 'FAIL';
const rows: [Level, string, string][] = [];
const e = process.env;
const add = (level: Level, what: string, note = '') => rows.push([level, what, note]);
const isLocal = (h?: string) => !h || ['localhost', '127.0.0.1', '::1'].includes(h);

e.NODE_ENV === 'production' ? add('OK', 'NODE_ENV=production') : add('FAIL', 'NODE_ENV is not "production"', 'security guards are relaxed outside production');
const jwt = e.JWT_SECRET ?? '';
jwt.length >= 32 && !jwt.startsWith('dev-') && !jwt.startsWith('change-me') ? add('OK', `JWT_SECRET is strong (${jwt.length} characters)`) : add('FAIL', 'JWT_SECRET is missing, short or a placeholder', 'use 48+ random characters');
e.CORS_ORIGIN ? add('OK', 'CORS_ORIGIN is set', e.CORS_ORIGIN) : add('WARN', 'CORS_ORIGIN is not set', 'the website origins aayme.com / www.aayme.com are used by default');
/^https?:\/\/\*|\*/.test(e.CORS_ORIGIN ?? '') ? add('FAIL', 'CORS_ORIGIN allows every site (*)') : undefined;
!e.TEST_OTP ? add('OK', 'TEST_OTP is not set') : add('FAIL', 'TEST_OTP is set', 'a fixed code bypasses the email second factor: remove it');
e.OTP_DEV_ECHO === '1' ? add('FAIL', 'OTP_DEV_ECHO=1 returns login codes in responses') : add('OK', 'login codes are not echoed in responses');
e.ADMIN_REQUIRE_2FA === '0' ? add('FAIL', 'ADMIN_REQUIRE_2FA=0 lets admins sign in without a second factor') : add('OK', 'admin second factor is on');
e.ENABLE_DOCS === '1' ? add('WARN', 'ENABLE_DOCS=1 publishes the API documentation') : add('OK', 'API docs are not public');
isLocal(e.DB_HOST) || e.DB_SSL === '1' ? add('OK', isLocal(e.DB_HOST) ? 'database is on this server' : 'database connection is encrypted (DB_SSL=1)') : add('WARN', `database ${e.DB_HOST} is reached over the network without DB_SSL=1`, 'if the API and database are both inside Hostinger, use DB_HOST=localhost');
e.DB_USER === 'root' && e.ALLOW_DB_ROOT !== '1' ? add('FAIL', 'the API connects to the database as root') : add('OK', 'the database user is not root');
e.RESEND_API_KEY || e.SMTP_HOST ? add('OK', `email is configured (${e.RESEND_API_KEY ? 'Resend' : 'SMTP'})`, 'verify with: npm run mail-test -- you@example.com') : add('FAIL', 'no email provider (SMTP_HOST or RESEND_API_KEY)', 'admin sign-in codes and password reset need it');
if (e.SMTP_HOST) {
  /\s/.test(e.SMTP_USER ?? '') ? add('FAIL', 'SMTP_USER contains a space or comment text') : add('OK', 'SMTP_USER is a clean value');
  const from = /<([^>]+)>/.exec(e.SMTP_FROM ?? '')?.[1] ?? e.SMTP_FROM ?? '';
  from && e.SMTP_USER && from.toLowerCase() !== e.SMTP_USER.toLowerCase() ? add('WARN', 'SMTP_FROM differs from SMTP_USER', 'Hostinger refuses a sender that is not the logged-in mailbox') : add('OK', 'SMTP_FROM matches the mailbox');
}
const up = e.UPLOAD_DIR ?? 'uploads';
(e.STORAGE ?? 'local') !== 'local' ? add('OK', `files go to ${e.STORAGE} storage`) : path.isAbsolute(up) && !path.resolve(up).startsWith(process.cwd()) ? add('OK', 'UPLOAD_DIR is outside the app folder, so redeploys keep uploads') : add('FAIL', 'UPLOAD_DIR is inside the app folder', 'a redeploy can delete uploaded files: use e.g. /home/<user>/aayme-uploads');
e.CRON_SECRET && e.CRON_SECRET.length >= 24 ? add('OK', 'CRON_SECRET is set') : add('WARN', 'CRON_SECRET is missing or short', 'only needed for the /cron endpoints');
e.TRUST_PROXY === '0' ? add('FAIL', 'TRUST_PROXY=0: behind a proxy every visitor shares one rate-limit and lock-out counter') : add('OK', `proxy headers are trusted (TRUST_PROXY=${e.TRUST_PROXY ?? '1, the production default'})`);
e.FREE_ONBOARDING === '0' ? add('OK', 'distributor onboarding is charged') : add('WARN', 'FREE_ONBOARDING is on (free testing period)', 'set FREE_ONBOARDING=0 when you start charging');
e.RAZORPAY_KEY_ID && e.RAZORPAY_KEY_SECRET && e.RAZORPAY_WEBHOOK_SECRET ? add('OK', 'online payments are configured (including the webhook secret)') : add('WARN', 'online payments (Razorpay) are not fully configured', 'fine if you only take cash / UPI on delivery for now');
!e.MSG91_AUTH_KEY ? add('WARN', 'SMS codes (MSG91) are not configured', 'codes go by email only, so accounts without an email cannot reset their password') : add('OK', 'SMS codes are configured');
Number(e.BCRYPT_COST ?? 12) >= 12 ? add('OK', `bcrypt cost ${e.BCRYPT_COST ?? 12}`) : add('WARN', `bcrypt cost ${e.BCRYPT_COST} is below 12`);
e.METRICS_TOKEN ? add('OK', 'METRICS_TOKEN is set') : add('WARN', 'METRICS_TOKEN is not set', '/metrics is closed without it, which is fine unless you scrape it');

const icon = { OK: '✔', WARN: '!', FAIL: '✘' } as const;
for (const [l, what, note] of rows) console.log(`${icon[l]} ${l.padEnd(4)} ${what}${note ? '  → ' + note : ''}`);
const fails = rows.filter((r) => r[0] === 'FAIL').length; const warns = rows.filter((r) => r[0] === 'WARN').length;
console.log(`\n${fails ? `${fails} problem(s) to fix before launch.` : 'No blocking problems.'} ${warns} item(s) to decide.`);
process.exit(fails ? 1 : 0);
