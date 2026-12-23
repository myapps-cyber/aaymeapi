import request from 'supertest';
import jwt from 'jsonwebtoken';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../scripts/migrate';
import { createApp } from '../src/app';
import { env } from '../src/config/env';
import { pool } from '../src/db/pool';
import { weakPasswordReason } from '../src/utils/passwordPolicy';
import { allowKey } from '../src/utils/keyLimit';
import * as totp from '../src/utils/totp';

const app = createApp();
let n = 0;
const phone = () => String(7000000000 + 990000 + ++n);
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const retailer = (p: string, password = 'Zx9!kLm2pQ') => request(app).post('/api/v1/auth/register').send({ role: 'retailer', phone: p, email: `k${p}@t.local`, name: 'Owner', password, shop_name: 'Shop', pincode: '110001' });

beforeAll(async () => { await migrate(true); });
afterAll(async () => { delete process.env.FORCE_PASSWORD_POLICY; delete process.env.FORCE_KEY_LIMITS; (env as any).jwtSecretPrevious = null; await pool.end(); });

describe('JWT secret rotation', () => {
  it('accepts tokens signed with the previous secret only while it is set', async () => {
    const p = phone();
    const r = (await retailer(p).expect(201)).body;
    const claims = jwt.decode(r.access_token) as any;
    const OLD = 'dev-the-old-secret-before-rotation';
    const oldToken = jwt.sign({ userId: claims.userId, role: claims.role }, OLD, { algorithm: 'HS256', expiresIn: '10m' });
    await request(app).get('/api/v1/me').set(auth(oldToken)).expect(401);                       // unknown key: refused
    (env as any).jwtSecretPrevious = OLD;
    await request(app).get('/api/v1/me').set(auth(oldToken)).expect(200);                       // during rotation: accepted
    await request(app).get('/api/v1/me').set(auth(r.access_token)).expect(200);                 // current tokens still fine
    const garbage = jwt.sign({ userId: claims.userId, role: claims.role }, 'dev-some-other-secret-entirely', { algorithm: 'HS256' });
    await request(app).get('/api/v1/me').set(auth(garbage)).expect(401);                        // a third key is never accepted
    (env as any).jwtSecretPrevious = null;
    await request(app).get('/api/v1/me').set(auth(oldToken)).expect(401);                       // rotation finished
  });
  it('opens authenticator secrets sealed under the previous secret', () => {
    const sealed = totp.seal('JBSWY3DPEHPK3PXP');
    const cur = env.jwtSecret;
    (env as any).jwtSecret = 'dev-the-new-secret-after-rotation'; (env as any).jwtSecretPrevious = cur;
    try { expect(totp.open(sealed)).toBe('JBSWY3DPEHPK3PXP'); } finally { (env as any).jwtSecret = cur; (env as any).jwtSecretPrevious = null; }
  });
});

describe('password policy', () => {
  it('refuses common and patterned passwords, and one containing the phone number', async () => {
    process.env.FORCE_PASSWORD_POLICY = '1';
    for (const bad of ['password123', 'Qwerty123', '12345678', 'aaaaaaaa', 'abcdefgh']) expect(weakPasswordReason(bad), bad).toBeTruthy();
    expect(weakPasswordReason('Zx9!kLm2pQ')).toBeNull();
    const p = phone();
    expect((await retailer(p, 'password123')).status).toBe(400);
    expect((await retailer(p, `Xy${p}ab`)).body.error.code).toBe('WEAK_PASSWORD');
    const ok = await retailer(p, 'Zx9!kLm2pQ'); expect(ok.status).toBe(201);
    // changing the password goes through the same rule
    const t = ok.body.access_token as string;
    await request(app).put('/api/v1/me/password').set(auth(t)).send({ current_password: 'Zx9!kLm2pQ', new_password: 'password1234' }).expect(400);
    await request(app).put('/api/v1/me/password').set(auth(t)).send({ current_password: 'Zx9!kLm2pQ', new_password: 'Tr0ub4dor&3x' }).expect(200);
    delete process.env.FORCE_PASSWORD_POLICY;
  });
});

describe('per-account limits', () => {
  it('counts attempts per key regardless of address', () => {
    process.env.FORCE_KEY_LIMITS = '1';
    const k = `t:${phone()}`;
    for (let i = 0; i < 3; i++) expect(allowKey(k, 3, 60_000)).toBe(true);
    expect(allowKey(k, 3, 60_000)).toBe(false);
    expect(allowKey(`${k}:other`, 3, 60_000)).toBe(true);
    delete process.env.FORCE_KEY_LIMITS;
  });
  it('stops sign-in attempts on one phone number after too many', async () => {
    process.env.FORCE_KEY_LIMITS = '1';
    const p = phone(); let last = 0;
    for (let i = 0; i < 41; i++) last = (await request(app).post('/api/v1/auth/login').send({ phone: p, password: 'whatever-wrong' })).status;
    expect(last).toBe(429);
    delete process.env.FORCE_KEY_LIMITS;
  });
});
