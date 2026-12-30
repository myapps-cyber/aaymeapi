import request from 'supertest';
import bcrypt from 'bcryptjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../scripts/migrate';
import { createApp } from '../src/app';
import { exec, pool, q1 } from '../src/db/pool';

const app = createApp();
let n = 0;
const phone = () => String(9500000000 + ++n);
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


const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

describe('store About us and papers', () => {
  async function shop() {
    const a = await admin(); const d = await distributor(); const r = await liveRetailer(a, d);
    return { r, c: await customer() };
  }
  const upload = (r: { token: string }, qs: string, body: Buffer = PNG, type = 'image/png') => request(app).post(`/api/v1/store/me/documents${qs}`).set(auth(r.token)).set('Content-Type', type).send(body);

  it('the retailer writes About us and adds papers; a customer reads them', async () => {
    const { r, c } = await shop();
    expect((await store(r)).store.about_text).toBeNull();
    await request(app).put('/api/v1/store/me').set(auth(r.token)).send({ about_text: 'Serving Varanasi since 1998. Authorised dealer.' }).expect(200);
    const added = (await upload(r, '?kind=gst&title=GST%20certificate&number=09ABCDE1234F1Z5').expect(201)).body.documents;
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ kind: 'gst', title: 'GST certificate', number: '09ABCDE1234F1Z5' });
    await upload(r, '?kind=licence').expect(201);
    const mine = await store(r);
    expect(mine.store.about_text).toBe('Serving Varanasi since 1998. Authorised dealer.');
    expect(mine.store.documents.map((d: any) => d.kind)).toEqual(['gst', 'licence']);

    const about = (await request(app).get(`/api/v1/customer/stores/${r.id}/about`).set(auth(c.token)).expect(200)).body;
    expect(about.store.about_text).toContain('Varanasi');
    expect(about.store.name).toBeTruthy();
    expect(about.documents).toHaveLength(2);
    // the picture itself opens from its link, with no sign-in
    const pic = await request(app).get(added[0].url).expect(200);
    expect(pic.headers['content-type']).toBe('image/png');
  });

  it('refuses a file that is not a picture, an unknown kind, and more than 10 papers', async () => {
    const { r } = await shop();
    expect((await upload(r, '?kind=gst', Buffer.from('not an image at all'), 'image/png')).status).toBe(415);
    expect((await upload(r, '?kind=passport')).status).toBe(400);
    for (let i = 0; i < 10; i++) await upload(r, '?kind=other').expect(201);
    expect((await upload(r, '?kind=other')).status).toBe(409);
  });

  it('a retailer can remove a paper, but only their own', async () => {
    const a = await admin(); const d = await distributor();
    const r1 = await liveRetailer(a, d); const r2 = await liveRetailer(a, d);
    const doc = (await upload(r1, '?kind=fssai').expect(201)).body.documents[0];
    await request(app).delete(`/api/v1/store/me/documents/${doc.id}`).set(auth(r2.token)).expect(404);     // someone else's paper
    expect((await request(app).delete(`/api/v1/store/me/documents/${doc.id}`).set(auth(r1.token)).expect(200)).body.documents).toHaveLength(0);
  });

  it('a store that is not live has no About us for customers', async () => {
    const a = await admin(); const d = await distributor();
    const dormant = await liveRetailer(a, d, false);
    const c = await customer();
    expect((await request(app).get(`/api/v1/customer/stores/${dormant.id}/about`).set(auth(c.token))).status).toBe(404);
  });

  it('only a retailer can use the paper routes', async () => {
    const { c } = await shop();
    await request(app).post('/api/v1/store/me/documents?kind=gst').set(auth(c.token)).set('Content-Type', 'image/png').send(PNG).expect(403);
  });
});
