import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../scripts/migrate';
import { createApp } from '../src/app';
import { exec, pool } from '../src/db/pool';
import { inCustomersArea } from '../src/modules/store/customer.routes';
import { signAccess } from '../src/middleware/auth';

const app = createApp();
let n = 0;
const phone = () => String(7000000000 + 993000 + ++n);
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
beforeAll(async () => { await migrate(true); process.env.FREE_ONBOARDING = '1'; });
afterAll(async () => { process.env.FREE_ONBOARDING = '0'; await pool.end(); });

describe('a customer sees the stores in their own area', () => {
  it('the rule itself', () => {
    expect(inCustomersArea({ pincode: '135001' }, { pincode: '135003' }, null)).toBe(true);     // same pincode area
    expect(inCustomersArea({ pincode: '135001' }, { pincode: '221002' }, null)).toBe(false);    // another city
    expect(inCustomersArea({ pincode: '135001' }, { pincode: '221002' }, 900)).toBe(false);     // another city, far on the map
    expect(inCustomersArea({ pincode: '135001' }, { pincode: '136118' }, 18)).toBe(true);       // next area but 18 km away
    expect(inCustomersArea({}, { pincode: '221002' }, 12)).toBe(true);                          // no pincode, close on the map
    expect(inCustomersArea({}, { pincode: '221002' }, 900)).toBe(false);
    expect(inCustomersArea({}, { pincode: '221002' }, null)).toBe(true);                        // no place known: nothing to filter by
  });

  it('Yamunanagar customer sees the Yamunanagar store and not the Varanasi one', async () => {
    const mkRetailer = async (name: string, pin: string) => (await request(app).post('/api/v1/auth/register').send({ role: 'retailer', phone: phone(), email: `s${n}@t.local`, name: 'Owner', password: 'password123', shop_name: name, pincode: pin }).expect(201)).body;
    const ynr = await mkRetailer('Yamunanagar Mart', '135001'); const vns = await mkRetailer('Varanasi Mart', '221002');
    for (const r of [ynr, vns]) await request(app).post('/api/v1/store/products').set(auth(r.access_token)).send({ name: 'Item of ' + r.id, price: '10', unit: 'pcs', stock_qty: 5 }).expect(201);
    const c = (await request(app).post('/api/v1/customer/register').send({ name: 'Cust', phone: phone(), password: 'password123', pincode: '135001' }).expect(201)).body;

    const names = async (path: string, key: string) => ((await request(app).get(path).set(auth(c.access_token)).expect(200)).body[key] as any[]).map((x) => x.name ?? x.store_name);
    expect(await names('/api/v1/customer/stores', 'stores')).toEqual(['Yamunanagar Mart']);
    const home = (await request(app).get('/api/v1/customer/home').set(auth(c.access_token)).expect(200)).body;
    expect(home.nearby_stores.map((s: any) => s.name)).toEqual(['Yamunanagar Mart']);
    const prods = (await request(app).get('/api/v1/customer/products').set(auth(c.access_token)).expect(200)).body.products as any[];
    expect(new Set(prods.map((p) => p.store_name))).toEqual(new Set(['Yamunanagar Mart']));
    // someone not signed in who chose a pincode gets the same
    const anon = (await request(app).get('/api/v1/browse/stores').query({ pincode: '221002' }).expect(200)).body.stores.map((s: any) => s.name);
    expect(anon).toEqual(['Varanasi Mart']);
  });
});

describe('banners aimed at a category', () => {
  it('opens on that category only, and a banner for no category in particular opens on all', async () => {
    const adminPhone = phone();
    await exec(pool, "INSERT INTO users (role, phone, name, password_hash) VALUES ('admin', ?, 'A', 'x')", [adminPhone]);
    const aid = (await pool.query('SELECT id FROM users WHERE phone = ?', [adminPhone]) as any)[0][0].id as number;
    const admin = signAccess({ userId: aid, role: 'admin' });
    const make = async (title: string, target: string | null) => {
      const b = (await request(app).post('/api/v1/ads').set(auth(admin)).send({ title, position: 'category', target_category: target }).expect(201)).body;
      expect(b.target_category).toBe(target);
      await request(app).post(`/api/v1/ads/${b.id}/image`).set(auth(admin)).set('Content-Type', 'image/png').send(Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6300010000050001', 'hex')).expect(201);
    };
    await make('Snack sale', 'Snacks'); await make('Dairy week', 'Dairy'); await make('Everything', null);
    const titles = async (category?: string) => ((await request(app).get('/api/v1/browse/ads').query({ position: 'category', ...(category ? { category } : {}) }).expect(200)).body.banners as any[]).map((x) => x.title).sort();
    expect(await titles('Snacks')).toEqual(['Everything', 'Snack sale']);
    expect(await titles('dairy')).toEqual(['Dairy week', 'Everything']);       // not case-sensitive
    expect(await titles('Bakery')).toEqual(['Everything']);
    expect(await titles()).toEqual(['Everything']);
  });
});
