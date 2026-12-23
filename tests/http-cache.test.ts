import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../scripts/migrate';
import { createApp } from '../src/app';
import { pool } from '../src/db/pool';

const app = createApp();
let n = 0;
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
beforeAll(async () => { await migrate(true); });
afterAll(async () => { await pool.end(); });

describe('cache headers', () => {
  it('signed-in answers and errors are never stored; /health is not cached', async () => {
    const p = String(7000000000 + 997000 + ++n);
    const r = await request(app).post('/api/v1/auth/register').send({ role: 'retailer', phone: p, email: `c${p}@t.local`, name: 'Owner', password: 'password123', shop_name: 'Shop', pincode: '110001' }).expect(201);
    expect((await request(app).get('/api/v1/me').set(auth(r.body.access_token))).headers['cache-control']).toBe('no-store');
    expect((await request(app).get('/api/v1/me')).headers['cache-control']).toBe('no-store');                    // even the 401
    expect((await request(app).post('/api/v1/auth/login').send({ phone: p, password: 'password123' })).headers['cache-control']).toBe('no-store');
    expect((await request(app).get('/health')).headers['cache-control']).toBe('no-store');
  });
  it('the public shop window may be kept briefly, and a signed-in customer’s browsing is never shared', async () => {
    const pub = await request(app).get('/api/v1/browse/stores');
    expect(pub.headers['cache-control']).toBe('public, max-age=30, stale-while-revalidate=120');
    expect((await request(app).get('/api/v1/browse/stores').set(auth('not-a-token'))).headers['cache-control']).toContain('public');   // browse ignores a token: same answer for everyone
    const c = (await request(app).post('/api/v1/customer/register').send({ name: 'Cust', phone: String(7000000000 + 997500 + ++n), password: 'password123' }).expect(201)).body;
    expect((await request(app).get('/api/v1/customer/stores').set(auth(c.access_token))).headers['cache-control']).toBe('no-store');
    expect((await request(app).get('/api/v1/public/network-rates')).headers['cache-control']).toBe('public, max-age=300');           // its own, longer rule is kept
  });
  it('browsers may remember the CORS permission check', async () => {
    const r = await request(app).options('/api/v1/me').set('Origin', 'http://localhost:3200').set('Access-Control-Request-Method', 'GET');
    expect(r.headers['access-control-max-age']).toBe('600');
  });
});
