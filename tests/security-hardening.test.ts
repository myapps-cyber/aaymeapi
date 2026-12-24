import request from 'supertest';
import bcrypt from 'bcryptjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../scripts/migrate';
import { createApp } from '../src/app';
import { exec, pool } from '../src/db/pool';
import { createOtp } from '../src/modules/auth/auth.routes';
import { env } from '../src/config/env';

const app = createApp();
let n = 0;
const phone = () => String(7000000000 + 980000 + ++n);
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const login = (p: string) => request(app).post('/api/v1/auth/login').send({ phone: p, password: 'password123' });

beforeAll(async () => { await migrate(true); });
afterAll(async () => { await pool.end(); });

describe('staff never sign in or reset with a code alone', () => {
  it('refuses code sign-in and code password reset for admin and company employee accounts', async () => {
    for (const role of ['admin', 'company_employee']) {
      const p = phone(); const email = `s${p}@t.local`;
      await exec(pool, 'INSERT INTO users (role, phone, email, email_verified_at, name, password_hash) VALUES (?,?,?,UTC_TIMESTAMP(),?,?)', [role, p, email, 'Staff', await bcrypt.hash('password123', 4)]);
      expect((await request(app).post('/api/v1/auth/otp/request').send({ identifier: email, purpose: 'login' }).expect(403)).body.error.code).toBe('STAFF_USE_PASSWORD');   // no code is even sent
      const code = await createOtp(pool, email, 'login');
      const res = await request(app).post('/api/v1/auth/otp/verify').send({ identifier: email, purpose: 'login', code });
      expect(res.status).toBe(403); expect(res.body.error.code).toBe('STAFF_USE_PASSWORD');
      const reset = await createOtp(pool, p, 'reset');
      const r2 = await request(app).post('/api/v1/auth/otp/verify').send({ identifier: p, purpose: 'reset', code: reset, new_password: 'brandnewpass1' });
      expect(r2.status).toBe(403);
      expect((await login(p)).status).toBeLessThan(500);
    }
  });
  it('still lets a retailer sign in with a code', async () => {
    const p = phone(); const email = `r${p}@t.local`;
    await request(app).post('/api/v1/auth/register').send({ role: 'retailer', phone: p, email, name: 'Owner', password: 'password123', shop_name: 'Shop', pincode: '110001' }).expect(201);
    const code = await createOtp(pool, email, 'login');
    await request(app).post('/api/v1/auth/otp/verify').send({ identifier: email, purpose: 'login', code }).expect(200);
  });
});

describe('employees stop with their distributor', () => {
  it('an employee token stops working when the distributor is suspended, and works again when restored', async () => {
    const adminPhone = phone();
    await exec(pool, "INSERT INTO users (role, phone, name, password_hash) VALUES ('admin',?,?,?)", [adminPhone, 'Admin', await bcrypt.hash('password123', 4)]);
    const a = (await login(adminPhone).expect(200)).body.access_token as string;
    const dp = phone();
    const d = (await request(app).post('/api/v1/auth/register').send({ role: 'distributor', phone: dp, email: `d${dp}@t.local`, name: 'Dee', password: 'password123', business_name: 'Dist ' + dp }).expect(201)).body;
    const ep = phone();
    await request(app).post('/api/v1/distributor/employees').set(auth(d.access_token)).send({ phone: ep, name: 'Agent', password: 'password123' }).expect(201);
    const e = (await login(ep).expect(200)).body;
    await request(app).get('/api/v1/me').set(auth(e.access_token)).expect(200);

    await request(app).post(`/api/v1/admin/users/${d.id}/status`).set(auth(a)).send({ is_active: false, reason: 'test' }).expect(200);
    await request(app).get('/api/v1/me').set(auth(e.access_token)).expect(401);                                                        // at once, not after 15 minutes
    expect((await request(app).post('/api/v1/auth/refresh').send({ refresh_token: e.refresh_token })).status).toBe(401);

    await request(app).post(`/api/v1/admin/users/${d.id}/status`).set(auth(a)).send({ is_active: true }).expect(200);
    await request(app).get('/api/v1/me').set(auth(e.access_token)).expect(200);
  });
});

describe('asking for a code', () => {
  it('tells a stranger to sign up, tells a user with no way to receive a code what to do, and masks the email it used', async () => {
    const reqCode = (identifier: string) => request(app).post('/api/v1/auth/otp/request').send({ identifier, purpose: 'reset' });
    const none = await reqCode('9999999999');
    expect(none.status).toBe(404); expect(none.body.error.code).toBe('ACCOUNT_NOT_FOUND'); expect(none.body.error.message).toMatch(/Create an account/);
    // an account with an email gets a code and sees where it went, masked
    const p = phone(); const email = `masked${p}@example.com`;
    await request(app).post('/api/v1/auth/register').send({ role: 'retailer', phone: p, email, name: 'Owner', password: 'password123', shop_name: 'Shop', pincode: '110001' }).expect(201);
    const ok = await reqCode(email).expect(202);
    expect(ok.body.sent).toBe(true); expect(ok.body.email).toMatch(/^ma\*+@example\.com$/); expect(JSON.stringify(ok.body)).not.toContain(email);
    // no email and no SMS service (outside the test setup): nothing could be sent, so it says what to do instead of "sent"
    const q = phone();
    await exec(pool, "INSERT INTO users (role, phone, name, password_hash) VALUES ('retailer', ?, 'No Mail', ?)", [q, await bcrypt.hash('password123', 4)]);
    const saved = { k: process.env.MSG91_AUTH_KEY, t: process.env.MSG91_OTP_TEMPLATE };
    const wasTest = env.isTest; (env as any).isTest = false;       // the SMS service counts as "on" under test; look at it as production would
    try {
      const no = await reqCode(q);
      expect(no.status).toBe(422); expect(no.body.error.code).toBe('NO_CODE_CHANNEL');
    } finally { (env as any).isTest = wasTest; process.env.MSG91_AUTH_KEY = saved.k; process.env.MSG91_OTP_TEMPLATE = saved.t; }
  });
});
