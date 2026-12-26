import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../scripts/migrate';
import { createApp } from '../src/app';
import { exec, pool } from '../src/db/pool';
import { makeCategory, onboardDistributor } from './helpers/onboard';

/*
 * A distributor can keep its whole product list from a retailer. A retailer it adds by hand sees NO products until it chooses
 * categories or opens everything; the switch is per distributor-retailer link; and it beats the category rules.
 */
const app = createApp();
let n = 0, k = 0;
const phone = () => String(5300000000 + ++n);
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const login = async (p: string) => (await request(app).post('/api/v1/auth/login').send({ phone: p, password: 'password123' }).expect(200)).body.access_token as string;

async function shop() {
  const p = phone();
  await exec(pool, "INSERT INTO users (role, phone, name, password_hash) VALUES ('admin',?,?,?)", [p, 'Admin', await bcrypt.hash('password123', 4)]);
  const a = { token: await login(p) };
  const ep = phone();
  const s = (await request(app).post('/api/v1/admin/staff').set(auth(a.token)).send({ phone: ep, name: 'Emp', password: 'password123', actions: ['create_distributors', 'manage_distributors', 'review_products'], grantable: ['notifications_enabled'] }).expect(201)).body;
  const e = { id: s.id as number, token: await login(ep) };
  const cat = await makeCategory(app, a.token, 'Phones ' + ++k);
  const d = await onboardDistributor(app, a, e, { category_ids: [cat.id], review_required: false, permissions: { notifications_enabled: true } });
  const pid = (await request(app).post('/api/v1/catalog').set(auth(d.token)).send({ name: 'Phone', price: '100', stock_qty: 50, gst_rate_bps: 0, category_id: cat.id }).expect(201)).body.id as number;
  const loose = (await request(app).post('/api/v1/catalog').set(auth(d.token)).send({ name: 'Uncategorised cable', price: '10', stock_qty: 50, gst_rate_bps: 0 }).expect(201)).body.id as number;
  return { d, cat, pid, loose };
}
type Shop = Awaited<ReturnType<typeof shop>>;
const add = async (s: Shop, over: Record<string, unknown> = {}) => {
  const p = phone();
  const res = await request(app).post('/api/v1/distributor/retailer-accounts').set(auth(s.d.token)).send({ phone: p, name: 'Retailer', password: 'password123', shop_name: 'Shop ' + n, pincode: '400001', ...over }).expect(201);
  return { id: res.body.id as number, token: await login(p), body: res.body };
};
const products = async (r: { token: string }, did: number) => (await request(app).get(`/api/v1/retailer/stores/${did}/products`).set(auth(r.token)).expect(200)).body;
const order = (r: { token: string }, did: number, pid: number) =>
  request(app).post('/api/v1/orders').set(auth(r.token)).set('Idempotency-Key', 'hid' + ++k).send({ distributor_id: did, items: [{ product_id: pid, qty: 1 }] });
const setVisible = (s: Shop, rid: number, visible: boolean) => request(app).put(`/api/v1/distributor/retailers/${rid}/products-visibility`).set(auth(s.d.token)).send({ visible });

beforeAll(async () => { await migrate(true); });
afterAll(async () => { await pool.end(); });

describe('a retailer added by hand sees no products until the distributor opens them', () => {
  it('starts with none, even uncategorised products, and cannot order', async () => {
    const s = await shop(); const r = await add(s);
    expect(r.body.products_hidden).toBe(true);
    const list = await products(r, s.d.id);
    expect(list).toMatchObject({ products: [], total: 0, not_shared: true });
    expect((await order(r, s.d.id, s.pid)).status).toBe(403);
    expect((await order(r, s.d.id, s.loose)).body.error?.code ?? (await order(r, s.d.id, s.loose)).body.code).toBe('PRODUCTS_NOT_SHARED');
    const home = (await request(app).get('/api/v1/retailer/home').set(auth(r.token))).body;
    if (home.primary_distributor) expect(home.primary_distributor).toMatchObject({ product_count: 0, not_shared: true });
    expect((await request(app).get('/api/v1/retailer/stores/' + s.d.id + '/price-list.csv').set(auth(r.token)).expect(200)).text.split('\n').filter(Boolean).length).toBe(1);   // header only
  });

  it('is open at once when categories are chosen or show_products is true', async () => {
    const s = await shop();
    const withCats = await add(s, { category_ids: [s.cat.id] });
    expect(withCats.body.products_hidden).toBe(false);
    expect((await products(withCats, s.d.id)).total).toBeGreaterThan(0);
    const all = await add(s, { show_products: true });
    expect((await products(all, s.d.id)).total).toBe(2);
    expect((await order(all, s.d.id, s.pid)).status).toBe(201);
  });

  it('can be switched on and off later; the list tells the distributor which retailers see nothing', async () => {
    const s = await shop(); const r = await add(s);
    const find = async () => (await request(app).get('/api/v1/distributor/retailers').set(auth(s.d.token)).expect(200)).body.retailers.find((x: any) => x.id === r.id);
    expect((await find()).products_hidden).toBe(true);

    expect((await setVisible(s, r.id, true).expect(200)).body.products_hidden).toBe(false);
    expect((await find()).products_hidden).toBe(false);
    expect((await products(r, s.d.id)).total).toBe(2);

    await setVisible(s, r.id, false).expect(200);
    expect((await products(r, s.d.id)).not_shared).toBe(true);
    expect((await order(r, s.d.id, s.pid)).status).toBe(403);
  });

  it('choosing categories for a hidden retailer opens those categories', async () => {
    const s = await shop(); const r = await add(s);
    await request(app).put(`/api/v1/distributor/retailers/${r.id}/categories`).set(auth(s.d.token)).send({ category_ids: [s.cat.id] }).expect(200);
    expect((await products(r, s.d.id)).not_shared).toBe(false);
    expect((await products(r, s.d.id)).total).toBeGreaterThan(0);
    expect((await request(app).get(`/api/v1/distributor/retailers/${r.id}/categories`).set(auth(s.d.token)).expect(200)).body.products_hidden).toBe(false);
  });

  it('only the owning distributor can change it', async () => {
    const s = await shop(); const other = await shop(); const r = await add(s);
    expect((await setVisible(other, r.id, true)).status).toBe(404);                                      // another distributor's retailer
    expect((await request(app).put(`/api/v1/distributor/retailers/${r.id}/products-visibility`).set(auth(r.token)).send({ visible: true })).status).toBe(403);   // the retailer himself
    expect((await request(app).put(`/api/v1/distributor/retailers/${r.id}/products-visibility`).send({ visible: true })).status).toBe(401);
    expect((await products(r, s.d.id)).not_shared).toBe(true);
  });
});
