import { z } from 'zod';
import { env } from '../config/env';

/*
 * What a password must NOT be. Length is already 8+; this refuses the passwords attackers try first (lists of the most used ones, a
 * single repeated character, an obvious run like 12345678 or abcdefgh, only digits) and one that contains the person's own phone number.
 * Under test the rule is off (the tests use one simple password everywhere) unless FORCE_PASSWORD_POLICY=1.
 */
const COMMON = new Set(`password password1 password12 password123 password1234 passw0rd p@ssw0rd p@ssword qwerty qwerty123 qwertyuiop qwerty1234 1qaz2wsx
12345678 123456789 1234567890 12341234 11111111 00000000 87654321 987654321 abc12345 abcd1234 abcdefgh admin123 admin@123 admin1234 welcome welcome1 welcome123
letmein iloveyou monkey123 dragon123 sunshine football cricket123 india123 india@123 indian123 mumbai123 delhi123 test1234 test@123 changeme change123 aayme aayme123
aayme@123 aayme1234 login123 user1234 pass1234 pass@123 shop1234 store123 retailer123 distributor123 customer123 hello123 hello@123 namaste123 ram12345 krishna123 shiv1234`.split(/\s+/));

const run = (p: string) => {
  const s = p.toLowerCase();
  const seq = '0123456789 abcdefghijklmnopqrstuvwxyz qwertyuiop asdfghjkl zxcvbnm';
  for (let i = 0; i + 6 <= s.length; i++) { const w = s.slice(i, i + 6); if (seq.includes(w) || seq.includes([...w].reverse().join(''))) return true; }
  return false;
};

/** Why this password is too weak, or null when it is fine. `phone` is the person's own number (a password must not contain it). */
export function weakPasswordReason(password: string, phone?: string): string | null {
  if (env.isTest && process.env.FORCE_PASSWORD_POLICY !== '1') return null;
  const p = password.trim().toLowerCase();
  if (COMMON.has(p)) return 'That password is one of the most common ones. Choose something else.';
  if (/^(.)\1+$/.test(p)) return 'A password cannot be one character repeated.';
  if (/^\d+$/.test(p)) return 'Use letters as well as numbers.';
  if (run(p) && p.replace(/[^a-z0-9]/g, '').length < 12) return 'Avoid simple runs like 123456 or abcdef. Mix it up, or make it longer.';
  if (phone && phone.length >= 6 && password.includes(phone)) return 'Do not use your phone number in your password.';
  return null;
}

/** For zod schemas: a new password (8-100 characters) that passes the rules above. */
export const newPassword = z.string().min(8).max(100).superRefine((v, ctx) => {
  const why = weakPasswordReason(v);
  if (why) ctx.addIssue({ code: 'custom', message: why });
});
