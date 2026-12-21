import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../scripts/migrate';
import { createApp } from '../src/app';
import { pool } from '../src/db/pool';

const app = createApp();
let n = 0;
const phone = () => String(7000000000 + 950000 + ++n);
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const user = async () => {
  const p = phone();
  const r = await request(app).post('/api/v1/auth/register').send({ role: 'retailer', phone: p, email: `p${p}@t.local`, name: 'Owner', password: 'password123', shop_name: 'Shop ' + p, pincode: '110001' }).expect(201);
  return { p, token: r.body.access_token as string, refresh: r.body.refresh_token as string };
};
const login = (p: string, password: string) => request(app).post('/api/v1/auth/login').send({ phone: p, password });

beforeAll(async () => { await migrate(true); });
afterAll(async () => { await pool.end(); });

describe('change password while signed in', () => {
  it('needs the current password, then signs out the other devices', async () => {
    const u = await user();
    const other = (await login(u.p, 'password123').expect(200)).body;                       // a second device
    await request(app).put('/api/v1/me/password').set(auth(u.token)).send({ current_password: 'wrong-one', new_password: 'newpassword456' }).expect(401);
    await request(app).put('/api/v1/me/password').set(auth(u.token)).send({ current_password: 'password123', new_password: 'password123' }).expect(400);
    await request(app).put('/api/v1/me/password').set(auth(u.token)).send({ current_password: 'password123', new_password: 'short' }).expect(400);
    const done = await request(app).put('/api/v1/me/password').set(auth(u.token)).send({ current_password: 'password123', new_password: 'newpassword456', refresh_token: u.refresh }).expect(200);
    expect(done.body.changed).toBe(true);
    await login(u.p, 'password123').expect(401);                                           // the old password no longer works
    await login(u.p, 'newpassword456').expect(200);
    await request(app).post('/api/v1/auth/refresh').send({ refresh_token: other.refresh_token }).expect(401);      // the other device was signed out
    await request(app).post('/api/v1/auth/refresh').send({ refresh_token: u.refresh }).expect(200);                // this one stays
  });
  it('needs a sign-in', async () => { await request(app).put('/api/v1/me/password').send({ current_password: 'a', new_password: 'bbbbbbbb' }).expect(401); });
});
