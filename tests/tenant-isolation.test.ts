import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../scripts/migrate';
import { createApp } from '../src/app';
import { pool } from '../src/db/pool';

/*
 * One business must never reach another's records, by any id. Two of everything (distributors, retailers, customers) and every
 * "B asks for A's thing" is expected to look like the thing does not exist (404) or to be refused (403): never 200.
 */
const app = createApp();
let n = 0;
const phone = () => String(7000000000 + 995000 + ++n);
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6300010000050001', 'hex');
const denied = (status: number) => expect([403, 404], `got ${status}`).toContain(status);

async function distributor() {
  const r = await request(app).post('/api/v1/auth/register').send({ role: 'distributor', phone: phone(), email: `d${n}@t.local`, name: 'Owner', password: 'password123', business_name: 'Dist ' + n }).expect(201);
  await request(app).put('/api/v1/distributor/pincodes').set(auth(r.body.access_token)).send({ pincodes: ['400001'] }).expect(200);
  return { id: r.body.id as number, token: r.body.access_token as string };
}
async function retailer() {
  const r = await request(app).post('/api/v1/auth/register').send({ role: 'retailer', phone: phone(), email: `r${n}@t.local`, name: 'Ret', password: 'password123', shop_name: 'Shop ' + n, pincode: '400001' }).expect(201);
  return { id: r.body.id as number, token: r.body.access_token as string };
}
async function customer() {
  const r = await request(app).post('/api/v1/customer/register').send({ name: 'Cust', phone: phone(), password: 'password123' }).expect(201);
  return { id: r.body.id as number, token: r.body.access_token as string };
}

beforeAll(async () => { await migrate(true); process.env.FREE_ONBOARDING = '1'; });
afterAll(async () => { process.env.FREE_ONBOARDING = '0'; await pool.end(); });

describe('distributor A vs distributor B', () => {
  it('B cannot read or change A’s products, orders, milestones, invoices or returns', async () => {
    const A = await distributor(); const B = await distributor(); const RA = await retailer();
    await request(app).put('/api/v1/retailer/primary').set(auth(RA.token)).send({ distributor_id: A.id }).expect(200);
    const pid = (await request(app).post('/api/v1/catalog').set(auth(A.token)).send({ name: 'Rice', price: '100', stock_qty: 50, gst_rate_bps: 500 }).expect(201)).body.id as number;
    const oid = (await request(app).post('/api/v1/orders').set(auth(RA.token)).set('Idempotency-Key', 'iso-1').send({ distributor_id: A.id, items: [{ product_id: pid, qty: 2 }] }).expect(201)).body.order.id as number;
    for (const to of ['accepted', 'dispatched', 'out_for_delivery', 'delivered']) await request(app).post(`/api/v1/orders/${oid}/transition`).set(auth(A.token)).send({ to }).expect(200);

    // products
    denied((await request(app).get(`/api/v1/catalog/${pid}`).set(auth(B.token))).status);
    denied((await request(app).patch(`/api/v1/catalog/${pid}`).set(auth(B.token)).send({ name: 'Hacked' })).status);
    denied((await request(app).delete(`/api/v1/catalog/${pid}`).set(auth(B.token))).status);
    denied((await request(app).post(`/api/v1/catalog/${pid}/stock`).set(auth(B.token)).send({ delta: 5, note: 'x' })).status);
    denied((await request(app).post(`/api/v1/catalog/${pid}/images`).set(auth(B.token)).set('Content-Type', 'image/png').send(PNG)).status);
    denied((await request(app).get(`/api/v1/catalog/${pid}/batches`).set(auth(B.token))).status);
    denied((await request(app).put(`/api/v1/catalog/${pid}/audience`).set(auth(B.token)).send({ retailer_ids: [] })).status);
    expect((await request(app).get(`/api/v1/catalog/${pid}`).set(auth(A.token))).body.product.name).toBe('Rice');   // untouched

    // orders and everything hanging off them
    for (const [m, url, body] of [
      ['get', `/api/v1/orders/${oid}`], ['get', `/api/v1/orders/${oid}/invoice-link`], ['get', `/api/v1/orders/${oid}/milestones`],
      ['put', `/api/v1/orders/${oid}/milestones`, { milestones: [{ label: 'All', percent: 100 }] }], ['post', `/api/v1/orders/${oid}/milestones/1/paid`, {}],
      ['post', `/api/v1/orders/${oid}/transition`, { to: 'dispatched' }], ['post', `/api/v1/orders/${oid}/assign`, { employee_id: 1 }],
    ] as [string, string, object?][]) {
      const res = await (request(app) as any)[m](url).set(auth(B.token)).send(body);
      denied(res.status);
    }
    const list = (await request(app).get('/api/v1/orders').set(auth(B.token)).expect(200)).body.orders as any[];
    expect(list.some((o) => o.id === oid)).toBe(false);

    // returns
    const ret = (await request(app).post('/api/v1/returns').set(auth(RA.token)).set('Idempotency-Key', 'iso-r1').send({ order_id: oid, reason: 'Damaged', items: [{ product_id: pid, qty: 1 }] }));
    expect(ret.status, JSON.stringify(ret.body)).toBe(201);
    const rid = ret.body.id ?? ret.body.return?.id;
    expect(rid).toBeTruthy();
    denied((await request(app).post(`/api/v1/returns/${rid}/resolve`).set(auth(B.token)).send({ action: 'approve' })).status);
  });

  it('B’s employee cannot reach A’s orders either', async () => {
    const A = await distributor(); const B = await distributor(); const RA = await retailer();
    await request(app).put('/api/v1/retailer/primary').set(auth(RA.token)).send({ distributor_id: A.id }).expect(200);
    const pid = (await request(app).post('/api/v1/catalog').set(auth(A.token)).send({ name: 'Oil', price: '50', stock_qty: 50, gst_rate_bps: 500 }).expect(201)).body.id as number;
    const oid = (await request(app).post('/api/v1/orders').set(auth(RA.token)).set('Idempotency-Key', 'iso-2').send({ distributor_id: A.id, items: [{ product_id: pid, qty: 1 }] }).expect(201)).body.order.id as number;
    const ep = phone();
    await request(app).post('/api/v1/distributor/employees').set(auth(B.token)).send({ phone: ep, name: 'Agent', password: 'password123' }).expect(201);
    const et = (await request(app).post('/api/v1/auth/login').send({ phone: ep, password: 'password123' }).expect(200)).body.access_token as string;
    denied((await request(app).get(`/api/v1/orders/${oid}`).set(auth(et))).status);
    denied((await request(app).post(`/api/v1/orders/${oid}/transition`).set(auth(et)).send({ to: 'accepted' })).status);
  });
});

describe('retailer A vs retailer B, customer A vs customer B', () => {
  it('a retailer cannot see or change another retailer’s store products, orders or customers', async () => {
    const A = await retailer(); const B = await retailer();
    const prod = (await request(app).post('/api/v1/store/products').set(auth(A.token)).send({ name: 'Soap', price: '20', unit: 'pcs', stock_qty: 5 }).expect(201)).body;
    denied((await request(app).put(`/api/v1/store/products/${prod.id}`).set(auth(B.token)).send({ name: 'Hacked', price: '1' })).status);
    denied((await request(app).delete(`/api/v1/store/products/${prod.id}`).set(auth(B.token))).status);
    denied((await request(app).post(`/api/v1/store/products/${prod.id}/images`).set(auth(B.token)).set('Content-Type', 'image/png').send(PNG)).status);
    expect(((await request(app).get('/api/v1/store/products').set(auth(B.token)).expect(200)).body.products as any[]).some((p) => p.id === prod.id)).toBe(false);
    const stillThere = (await request(app).get('/api/v1/store/products').set(auth(A.token)).expect(200)).body.products as any[];
    expect(stillThere.find((p) => p.id === prod.id).name).toBe('Soap');
  });

  it('a customer cannot read or cancel another customer’s order', async () => {
    const R = await retailer(); const C1 = await customer(); const C2 = await customer();
    const prod = (await request(app).post('/api/v1/store/products').set(auth(R.token)).send({ name: 'Milk', price: '30', unit: 'pcs', stock_qty: 9 }).expect(201)).body;
    const o = await request(app).post('/api/v1/customer/orders').set(auth(C1.token)).send({ retailer_id: R.id, items: [{ product_id: prod.id, qty: 1 }], payment_method: 'cod', address: '1 Main Road, Mumbai' });
    expect(o.status, JSON.stringify(o.body)).toBe(201);
    const id = o.body.id ?? o.body.order?.id;
    denied((await request(app).get(`/api/v1/customer/orders/${id}`).set(auth(C2.token))).status);
    denied((await request(app).post(`/api/v1/customer/orders/${id}/cancel`).set(auth(C2.token))).status);
    expect(((await request(app).get('/api/v1/customer/orders').set(auth(C2.token)).expect(200)).body.orders as any[]).some((x) => x.id === id)).toBe(false);
  });
});

describe('files and chat', () => {
  it('a user cannot read, list or delete someone else’s files', async () => {
    const A = await retailer(); const B = await distributor();
    const up = await request(app).post('/api/v1/files').query({ name: 'secret.txt' }).set(auth(A.token)).set('Content-Type', 'application/octet-stream').send(Buffer.from('private notes'));
    expect(up.status).toBe(201);
    const fid = up.body.id ?? up.body.file?.id;
    denied((await request(app).get(`/api/v1/files/${fid}`).set(auth(B.token))).status);
    denied((await request(app).delete(`/api/v1/files/${fid}`).set(auth(B.token))).status);
    expect(((await request(app).get('/api/v1/files').set(auth(B.token)).expect(200)).body.files as any[]).some((f) => f.id === fid)).toBe(false);
    await request(app).get(`/api/v1/files/${fid}`).set(auth(A.token)).expect(200);
  });
  it('a retailer cannot read the chat of a distributor they are not connected to', async () => {
    const A = await distributor(); const R = await retailer();
    denied((await request(app).get('/api/v1/chat/messages').query({ distributor_id: A.id }).set(auth(R.token))).status);
    denied((await request(app).post('/api/v1/chat/messages').set(auth(R.token)).send({ distributor_id: A.id, body: 'hi' })).status);
  });
});
