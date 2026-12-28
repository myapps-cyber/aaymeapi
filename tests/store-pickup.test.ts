import request from 'supertest';
import bcrypt from 'bcryptjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../scripts/migrate';
import { createApp } from '../src/app';
import { exec, pool, q1 } from '../src/db/pool';

const app = createApp();
let n = 0;
const phone = () => String(9400000000 + ++n);
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const login = async (p: string) => (await request(app).post('/api/v1/auth/login').send({ phone: p, password: 'password123' }).expect(200)).body.access_token as string;

async function admin() {
  const p = phone();
  await exec(pool, "INSERT INTO users (role, phone, name, password_hash) VALUES ('admin',?,?,?)", [p, 'Admin', await bcrypt.hash('password123', 4)]);
  return login(p);
}
async function distributor() {
  const p = phone();
  const r = await request(app).post('/api/v1/auth/register').send({ role: 'distributor', phone: p, email: `d${p}@c.test`, name: 'Owner', password: 'password123', business_name: 'Dist ' + p }).expect(201);
  return { id: r.body.id as number, token: r.body.access_token as string };
}

/** A retailer whose store is live: a distributor sells them a plan and the admin confirms the payment. */
async function liveRetailer(a: string, d: { token: string }, subscribe = true) {
  const plan = (await request(app).post('/api/v1/admin/retailer-plans').set(auth(a)).send({ name: 'Store ' + ++n, days: 30, price: '500', commission_new: 10 }).expect(201)).body;
  const p = phone();
  const sale = (await request(app).post('/api/v1/sales/sell').set(auth(d.token)).send({ plan_id: plan.id, retailer: { name: 'Shop Owner', phone: p, shop_name: 'Store ' + p, pincode: '400001', password: 'password123' }, method: 'cash' }).expect(201)).body;
  if (subscribe) await request(app).post(`/api/v1/admin/subscription-sales/${sale.id}/confirm`).set(auth(a)).expect(200);
  return { id: sale.retailer_id as number, phone: p, token: await login(p) };
}
const store = async (r: { token: string }) => (await request(app).get('/api/v1/store/me').set(auth(r.token)).expect(200)).body;
const addProduct = (r: { token: string }, over: object = {}) => request(app).post('/api/v1/store/products').set(auth(r.token)).send({ name: 'Item ' + ++n, price: '100', mrp: '120', cost: '80', stock_qty: 50, category: 'Grocery', ...over });
async function customer(over: object = {}) {
  const p = phone();
  const r = await request(app).post('/api/v1/customer/register').send({ name: 'Customer ' + p, phone: p, password: 'password123', address: '1 Main Road', pincode: '400001', lat: 19.07, lng: 72.87, ...over });
  return { res: r, id: r.body.id as number, token: r.body.access_token as string, phone: p };
}

beforeAll(async () => { await migrate(true); });
afterAll(async () => { await pool.end(); });

describe('self pickup and home delivery', () => {
  async function shop() {
    const a = await admin(); const d = await distributor(); const r = await liveRetailer(a, d);
    const pid = (await addProduct(r).expect(201)).body.id as number;
    return { r, pid, c: await customer() };
  }
  const put = (r: { token: string }, body: object) => request(app).put('/api/v1/store/me').set(auth(r.token)).send(body);
  const order = (c: { token: string }, r: { id: number }, pid: number, over: object = {}) =>
    request(app).post('/api/v1/customer/orders').set(auth(c.token)).send({ retailer_id: r.id, items: [{ product_id: pid, qty: 1 }], payment_method: 'cod', address: '1 Main Road', ...over });

  it('a store offers both by default and says so', async () => {
    const { r } = await shop();
    expect((await store(r)).store).toMatchObject({ delivery_enabled: true, pickup_enabled: true });
  });

  it('a pickup order needs no address, costs no delivery fee, and is recorded as pickup', async () => {
    const { r, pid, c } = await shop();
    await put(r, { delivery_fee: '30' }).expect(200);
    const home = (await order(c, r, pid).expect(201)).body;
    const pick = (await order(c, r, pid, { fulfilment: 'pickup', address: undefined }).expect(201)).body;
    expect(home.total).toBe('130.00');
    expect(pick.total).toBe('100.00');
    const o = await q1<any>(pool, 'SELECT fulfilment, delivery_fee_paise, delivery_address FROM store_orders WHERE id = ?', [pick.id]);
    expect(o).toMatchObject({ fulfilment: 'pickup', delivery_fee_paise: 0, delivery_address: null });
    expect((await q1<any>(pool, 'SELECT fulfilment FROM store_orders WHERE id = ?', [home.id]))!.fulfilment).toBe('delivery');
  });

  it('a home delivery order still needs an address', async () => {
    const { r, pid, c } = await shop();
    expect((await order(c, r, pid, { address: undefined })).status).toBe(400);
  });

  it('refuses the option the shop has switched off, and refuses switching both off', async () => {
    const { r, pid, c } = await shop();
    await put(r, { pickup_enabled: false }).expect(200);
    expect((await order(c, r, pid, { fulfilment: 'pickup', address: undefined })).status).toBe(409);
    await order(c, r, pid).expect(201);
    await put(r, { pickup_enabled: true, delivery_enabled: false }).expect(200);
    expect((await order(c, r, pid)).status).toBe(409);
    await order(c, r, pid, { fulfilment: 'pickup', address: undefined }).expect(201);
    const both = await put(r, { pickup_enabled: false });
    expect(both.status).toBe(409);
    expect((await store(r)).store.pickup_enabled).toBe(true);        // unchanged
  });
});
