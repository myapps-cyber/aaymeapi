import 'dotenv/config';
import nodemailer from 'nodemailer';

// usage: npm run mail-test -- you@example.com
// Checks the SMTP settings in .env (or the server's environment): connects, logs in, and sends one test email. Prints the reason when it fails, never the password.
(async () => {
  const to = process.argv[2];
  const { SMTP_HOST, SMTP_PORT = '587', SMTP_SECURE, SMTP_USER, SMTP_PASS, SMTP_FROM } = process.env;
  if (!to || !to.includes('@')) { console.error('usage: mail-test <your email address>'); process.exit(1); }
  if (!SMTP_HOST) { console.error('SMTP_HOST is not set. Set SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS and SMTP_FROM first.'); process.exit(1); }
  console.log(`Trying ${SMTP_HOST}:${SMTP_PORT} (${SMTP_SECURE === '1' ? 'SSL' : 'STARTTLS'}) as ${SMTP_USER ? SMTP_USER : 'no login'}`);
  const t = nodemailer.createTransport({ host: SMTP_HOST, port: Number(SMTP_PORT), secure: SMTP_SECURE === '1', auth: SMTP_USER ? { user: SMTP_USER, pass: SMTP_PASS ?? '' } : undefined, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 15_000 });
  try {
    await t.verify();
    console.log('Connected and logged in.');
    await t.sendMail({ from: SMTP_FROM ?? SMTP_USER, to, subject: 'AAYME email test', text: 'If you can read this, AAYME can send sign-in codes by email.' });
    console.log(`Test email sent to ${to}. Check the inbox (and spam).`);
  } catch (e: any) {
    const hint: Record<string, string> = { EAUTH: 'Wrong SMTP_USER or SMTP_PASS (use the full mailbox address as the user).', ETIMEDOUT: 'Cannot reach the mail server: wrong SMTP_HOST or PORT, or the host blocks that port.', ECONNECTION: 'Cannot connect: check SMTP_HOST, SMTP_PORT and SMTP_SECURE (465 needs SMTP_SECURE=1; 587 needs 0).', ESOCKET: 'TLS problem: 465 needs SMTP_SECURE=1; 587 needs SMTP_SECURE=0.', EENVELOPE: 'The sender or recipient address was refused: SMTP_FROM must be the mailbox you log in with.' };
    console.error(`FAILED: ${e?.code ?? 'ERROR'}: ${String(e?.response ?? e?.message ?? e).slice(0, 200)}`);
    if (hint[e?.code]) console.error(hint[e.code]);
    process.exit(2);
  }
})();
