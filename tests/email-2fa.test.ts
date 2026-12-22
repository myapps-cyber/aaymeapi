import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../scripts/migrate';
import { createApp } from '../src/app';
import { env } from '../src/config/env';
import { exec, pool } from '../src/db/pool';
import { createOtp } from '../src/modules/auth/auth.routes';

const app = createApp();
let n = 0;
const phone = () => String(7000000000 + 970000 + ++n);
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const retailer = async (verified = true) => {
  const p = phone();
  const r = await request(app).post('/api/v1/auth/register').send({ role: 'retailer', phone: p, email: `f${p}@t.local`, name: 'Owner', password: 'password123', shop_name: 'Shop ' + p, pincode: '110001' }).expect(201);
  if (verified) await exec(pool, 'UPDATE users SET email_verified_at = UTC_TIMESTAMP() WHERE id = ?', [r.body.id]);
  return { id: r.body.id as number, p, token: r.body.access_token as string };
};
const fresh = async (id: number) => { await exec(pool, 'DELETE FROM otps WHERE identifier = ?', [`2fa:${id}`]); return createOtp(pool, `2fa:${id}`, 'login'); };   // a new code without hitting the 3-per-10-minutes limit
const login = (p: string, extra: object = {}) => request(app).post('/api/v1/auth/login').send({ phone: p, password: 'password123', ...extra });

beforeAll(async () => { await migrate(true); (env as any).twoFactorMethod = 'email'; });   // the test config uses the authenticator-app mode; production uses the emailed code
afterAll(async () => { await pool.end(); });

describe('optional sign-in code by email', () => {
  it('is off by default, can be switched on with the password and an emailed code, then asks for a code at sign-in', async () => {
    const u = await retailer();
    expect((await login(u.p)).status).toBe(200);
    expect((await request(app).get('/api/v1/me').set(auth(u.token))).body).toMatchObject({ email_2fa: false, email_2fa_locked: false });

    await request(app).post('/api/v1/me/2fa/code').set(auth(u.token)).send({ password: 'wrong-one' }).expect(401);
    await request(app).post('/api/v1/me/2fa/code').set(auth(u.token)).send({ password: 'password123' }).expect(202);
    const code = await fresh(u.id);
    await request(app).put('/api/v1/me/2fa').set(auth(u.token)).send({ enabled: true, password: 'password123', code: '000000' }).expect(401);          // wrong code
    await request(app).put('/api/v1/me/2fa').set(auth(u.token)).send({ enabled: true, password: 'wrong-one', code }).expect(401);                         // wrong password
    await request(app).put('/api/v1/me/2fa').set(auth(u.token)).send({ enabled: true, password: 'password123', code }).expect(200);
    expect((await request(app).get('/api/v1/me').set(auth(u.token))).body.email_2fa).toBe(true);

    // now a password alone is not enough
    expect((await login(u.p)).body.error.code).toBe('TOTP_REQUIRED');
    expect((await login(u.p, { totp: '000000' })).body.error.code).toBe('BAD_OTP');
    const signIn = await fresh(u.id);
    expect((await login(u.p, { totp: signIn })).status).toBe(200);
    expect((await login(u.p, { totp: signIn })).status).toBe(401);                                                                                       // a code works once

    // switching it off needs the password and a fresh code too
    const off = await fresh(u.id);
    await request(app).put('/api/v1/me/2fa').set(auth(u.token)).send({ enabled: false, password: 'password123', code: off }).expect(200);
    expect((await login(u.p)).status).toBe(200);
  });

  it('needs a verified email before it can be switched on', async () => {
    const u = await retailer(false);
    expect((await request(app).post('/api/v1/me/2fa/code').set(auth(u.token)).send({ password: 'password123' })).body.error.code).toBe('EMAIL_NOT_VERIFIED');
  });
});
