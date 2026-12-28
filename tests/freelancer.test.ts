import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../scripts/migrate';
import { createApp } from '../src/app';
import { exec, pool, q, q1 } from '../src/db/pool';

const app = createApp();
let n = 0;
const phone = () => String(7600000000 + ++n);
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const today = () => new Date().toISOString().slice(0, 10);

async function admin() {
  const p = phone();
  const r = await exec(pool, "INSERT INTO users (role, phone, name, password_hash) VALUES ('admin',?,?,?)", [p, 'Admin', await bcrypt.hash('password123', 4)]);
  const t = (await request(app).post('/api/v1/auth/login').send({ phone: p, password: 'password123' }).expect(200)).body.access_token as string;
  return { id: r.insertId as number, token: t };
}
async function reg(role: 'distributor' | 'retailer') {
  const p = phone();
  const body = role === 'distributor'
    ? { role, phone: p, email: `d${p}@t.local`, name: 'Owner', password: 'password123', business_name: 'Biz ' + p }
    : { role, phone: p, email: `r${p}@t.local`, name: 'Retailer', password: 'password123', shop_name: 'Shop ' + p, pincode: '400001' };
  const r = (await request(app).post('/api/v1/auth/register').send(body).expect(201)).body;
  return { id: r.id as number, token: r.access_token as string, phone: p };
}
let k = 0;
const place = (r: { token: string }, did: number, items: { product_id: number; qty: number }[]) =>
  request(app).post('/api/v1/orders').set(auth(r.token)).set('Idempotency-Key', 'cm' + ++k).send({ distributor_id: did, items });
const move = (d: { token: string }, oid: number, to: string) => request(app).post(`/api/v1/orders/${oid}/transition`).set(auth(d.token)).send({ to });
const deliver = async (d: { token: string }, oid: number) => { for (const to of ['accepted', 'dispatched', 'out_for_delivery', 'delivered']) await move(d, oid, to).expect(200); };
const entries = (orderId: number) => q<any>(pool, 'SELECT * FROM commission_entries WHERE order_id = ? ORDER BY id', [orderId]);


const PW = 'password123';
const freelancerOf = async (a: { token: string }, percent = 2.5, over: object = {}) => {
  const p = phone();
  const r = (await request(app).post('/api/v1/admin/freelancers').set(auth(a.token)).send({ name: 'Free Lancer', phone: p, password: PW, commission_percent: percent, ...over }).expect(201)).body;
  const token = (await request(app).post('/api/v1/auth/login').send({ phone: p, password: PW }).expect(200)).body.access_token as string;
  return { id: r.id as number, token, phone: p };
};
/** The freelancer adds a retailer directly under itself. */
const addRetailer = async (f: { token: string }) => {
  const p = phone();
  const res = (await request(app).post('/api/v1/distributor/retailer-accounts').set(auth(f.token)).send({ phone: p, name: 'Ret', password: PW, shop_name: 'Shop ' + p, pincode: '400001' }).expect(201)).body;
  return { id: res.id as number, phone: p, token: (await request(app).post('/api/v1/auth/login').send({ phone: p, password: PW }).expect(200)).body.access_token as string };
};
const ledger = (fid: number) => q<any>(pool, 'SELECT * FROM freelancer_commission_entries WHERE freelancer_id = ? ORDER BY id', [fid]);

beforeAll(async () => { await migrate(true); });
afterAll(async () => { await pool.end(); });

describe('opening a freelancer', () => {
  it('the admin opens one with no plan, and it can sign in at once as a freelancer', async () => {
    const a = await admin(); const f = await freelancerOf(a, 3);
    const me = (await request(app).get('/api/v1/distributor/me').set(auth(f.token)).expect(200)).body;
    expect(me).toMatchObject({ is_freelancer: true, freelancer_commission_percent: 3 });
    const list = (await request(app).get('/api/v1/admin/freelancers').set(auth(a.token)).expect(200)).body.freelancers;
    expect(list.find((x: any) => x.id === f.id)).toMatchObject({ commission_percent: 3, retailers: 0, net_commission: '0.00' });
  });

  it('a company employee with the right power opens one too; one without is refused', async () => {
    const a = await admin();
    const mk = async (actions: string[]) => {
      const p = phone();
      await request(app).post('/api/v1/admin/staff').set(auth(a.token)).send({ phone: p, name: 'Emp', password: PW, actions, grantable: [] }).expect(201);
      return { token: (await request(app).post('/api/v1/auth/login').send({ phone: p, password: PW }).expect(200)).body.access_token as string };
    };
    const ok = await mk(['create_distributors']); const no = await mk([]);
    const body = { name: 'By Employee', phone: phone(), password: PW, commission_percent: 1 };
    const made = (await request(app).post('/api/v1/staff/onboarding/freelancer').set(auth(ok.token)).send(body).expect(201)).body;
    expect(made.commission_percent).toBe(0);                       // the rate is the admin's to set, whatever the employee sent
    const rate = (await request(app).get('/api/v1/admin/freelancers').set(auth(a.token)).expect(200)).body.freelancers.find((x: any) => x.id === made.id).commission_percent;
    expect(rate).toBe(0);
    expect((await request(app).post('/api/v1/staff/onboarding/freelancer').set(auth(no.token)).send({ ...body, phone: phone() })).status).toBe(403);
    expect((await request(app).post('/api/v1/staff/onboarding/freelancer').set(auth(ok.token)).send(body)).status).toBe(409);   // phone already used
  });

  it('refuses a commission above 50 percent and only the admin changes the rate', async () => {
    const a = await admin(); const f = await freelancerOf(a);
    expect((await request(app).post('/api/v1/admin/freelancers').set(auth(a.token)).send({ name: 'X Y', phone: phone(), password: PW, commission_percent: 60 })).status).toBe(400);
    expect((await request(app).put(`/api/v1/admin/freelancers/${f.id}/commission`).set(auth(f.token)).send({ percent: 40 })).status).toBe(403);
    await request(app).put(`/api/v1/admin/freelancers/${f.id}/commission`).set(auth(a.token)).send({ percent: 4 }).expect(200);
    expect((await request(app).get('/api/v1/distributor/me').set(auth(f.token)).expect(200)).body.freelancer_commission_percent).toBe(4);
  });

  it('the freelancer area is for freelancers only', async () => {
    const a = await admin(); const f = await freelancerOf(a); const d = await reg('distributor'); const r = await reg('retailer');
    await request(app).get('/api/v1/freelancer/summary').set(auth(f.token)).expect(200);
    expect((await request(app).get('/api/v1/freelancer/summary').set(auth(d.token))).status).toBe(403);
    expect((await request(app).get('/api/v1/freelancer/summary').set(auth(r.token))).status).toBe(403);
    expect((await request(app).get('/api/v1/freelancer/summary')).status).toBe(401);
  });

  it('has no catalogue, and is not a store a retailer can see', async () => {
    const a = await admin(); const f = await freelancerOf(a);
    expect((await request(app).post('/api/v1/catalog').set(auth(f.token)).send({ name: 'Rice', price: '10', stock_qty: 5, gst_rate_bps: 0 })).status).toBe(403);
    await request(app).put('/api/v1/distributor/pincodes').set(auth(f.token)).send({ pincodes: ['400001'] });
    const r = await addRetailer(f);
    const home = (await request(app).get('/api/v1/retailer/stores').set(auth(r.token)).expect(200)).body;
    expect(home.primary_distributor).toBeNull();
    expect(home.linked_distributors).toEqual([]);
    expect(home.nearby_distributors.map((x: any) => x.id)).not.toContain(f.id);
    expect((await request(app).get(`/api/v1/retailer/stores/${f.id}/products`).set(auth(r.token))).status).toBe(404);
  });
});

describe('retailers under a freelancer', () => {
  it('are listed with their shop, and each is tied to the freelancer', async () => {
    const a = await admin(); const f = await freelancerOf(a); const r1 = await addRetailer(f); const r2 = await addRetailer(f);
    const mine = (await request(app).get('/api/v1/freelancer/retailers').set(auth(f.token)).expect(200)).body.retailers;
    expect(mine.map((x: any) => x.id).sort()).toEqual([r1.id, r2.id].sort());
    expect((await request(app).get('/api/v1/freelancer/summary').set(auth(f.token)).expect(200)).body.retailers).toBe(2);
    const link = await q1<any>(pool, 'SELECT is_primary, status FROM retailer_distributor_relations WHERE retailer_id = ? AND distributor_id = ?', [r1.id, f.id]);
    expect(link).toMatchObject({ is_primary: 0, status: 'active' });
  });
});

describe('commission on their orders', () => {
  async function setup(percent = 2.5) {
    const a = await admin(); const f = await freelancerOf(a, percent); const r = await addRetailer(f); const d = await reg('distributor');
    await request(app).put('/api/v1/distributor/pincodes').set(auth(d.token)).send({ pincodes: ['400001'] }).expect(200);
    const p = (await request(app).post('/api/v1/catalog').set(auth(d.token)).send({ name: 'Item ' + ++n, price: '100', stock_qty: 500, gst_rate_bps: 1800 }).expect(201)).body;
    return { a, f, r, d, p };
  }

  it('is earned when the order is delivered: the percent of the value excluding GST, once', async () => {
    const s = await setup();
    const o = (await place(s.r, s.d.id, [{ product_id: s.p.id, qty: 10 }]).expect(201)).body.order;
    expect(await ledger(s.f.id)).toHaveLength(0);                       // nothing until it is delivered
    await deliver(s.d, o.id);
    const e = await ledger(s.f.id);
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ kind: 'earned', order_id: o.id, retailer_id: s.r.id, basis_paise: 100000, rate_bps: 250, amount_paise: 2500 });
    const sum = (await request(app).get('/api/v1/freelancer/summary').set(auth(s.f.token)).expect(200)).body;
    expect(sum).toMatchObject({ commission_percent: 2.5, delivered_orders: 1, earned: '25.00', reversed: '0.00', net: '25.00' });
    const row = (await request(app).get('/api/v1/freelancer/retailers').set(auth(s.f.token)).expect(200)).body.retailers[0];
    expect(row).toMatchObject({ orders: 1, sales: '1000.00', commission: '25.00' });
    const earn = (await request(app).get('/api/v1/freelancer/earnings').set(auth(s.f.token)).expect(200)).body;
    expect(earn.entries[0]).toMatchObject({ kind: 'earned', amount: '25.00', rate_percent: 2.5 });
  });

  it('an approved return takes back its share, once; a rate change later does not touch what was earned', async () => {
    const s = await setup();
    const o = (await place(s.r, s.d.id, [{ product_id: s.p.id, qty: 10 }]).expect(201)).body.order;
    await deliver(s.d, o.id);
    await request(app).put(`/api/v1/admin/freelancers/${s.f.id}/commission`).set(auth(s.a.token)).send({ percent: 10 }).expect(200);
    const ret = (await request(app).post('/api/v1/returns').set(auth(s.r.token)).set('Idempotency-Key', 'fr' + ++k).send({ order_id: o.id, reason: 'Damaged', items: [{ product_id: s.p.id, qty: 4 }] }).expect(201)).body.return.id;
    await request(app).post(`/api/v1/returns/${ret}/resolve`).set(auth(s.d.token)).send({ action: 'approve' }).expect(200);
    const e = await ledger(s.f.id);
    expect(e.map((x: any) => [x.kind, Number(x.amount_paise)])).toEqual([['earned', 2500], ['reversal', -1000]]);   // 4 of 10 at the rate it earned at (2.5%), not the new 10%
    expect((await request(app).get('/api/v1/freelancer/summary').set(auth(s.f.token)).expect(200)).body).toMatchObject({ earned: '25.00', reversed: '-10.00', net: '15.00' });
  });

  it('a rate of zero earns nothing, and a retailer with no freelancer earns nobody anything', async () => {
    const s = await setup(0);
    const o = (await place(s.r, s.d.id, [{ product_id: s.p.id, qty: 5 }]).expect(201)).body.order;
    await deliver(s.d, o.id);
    expect(await ledger(s.f.id)).toHaveLength(0);
    const solo = await reg('retailer');
    const o2 = (await place(solo, s.d.id, [{ product_id: s.p.id, qty: 5 }]).expect(201)).body.order;
    await deliver(s.d, o2.id);
    expect((await q1<any>(pool, 'SELECT COUNT(*) n FROM freelancer_commission_entries WHERE order_id = ?', [o2.id]))!.n).toBe(0);
  });

  it('cannot order from a freelancer', async () => {
    const s = await setup();
    const res = await place(s.r, s.f.id, [{ product_id: s.p.id, qty: 1 }]);
    expect([403, 404]).toContain(res.status);
  });
});
