import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../scripts/migrate';
import { createApp } from '../src/app';
import { pool } from '../src/db/pool';

const app = createApp();
let n = 0;
const phone = () => String(7000000000 + 994000 + ++n);
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
beforeAll(async () => { await migrate(true); process.env.FREE_ONBOARDING = '1'; });
afterAll(async () => { process.env.FREE_ONBOARDING = '0'; await pool.end(); });

describe('long product lists', () => {
  it('every list reports its total, so a screen can offer "show more", and import reaches products beyond the first page', async () => {
    const d = (await request(app).post('/api/v1/auth/register').send({ role: 'distributor', phone: phone(), email: `d${n}@t.local`, name: 'Owner', password: 'password123', business_name: 'Dist ' + n }).expect(201)).body;
    await request(app).put('/api/v1/distributor/pincodes').set(auth(d.access_token)).send({ pincodes: ['400001'] }).expect(200);
    const r = (await request(app).post('/api/v1/auth/register').send({ role: 'retailer', phone: phone(), email: `r${n}@t.local`, name: 'Ret', password: 'password123', shop_name: 'Shop ' + n, pincode: '400001' }).expect(201)).body;
    await request(app).put('/api/v1/retailer/primary').set(auth(r.access_token)).send({ distributor_id: d.id }).expect(200);
    const ids: number[] = [];
    for (let i = 1; i <= 5; i++) ids.push((await request(app).post('/api/v1/catalog').set(auth(d.access_token)).send({ name: `Item ${String(i).padStart(2, '0')}`, price: '10', stock_qty: 5, gst_rate_bps: 500 }).expect(201)).body.id);

    // the distributor's own catalogue
    const own = (await request(app).get('/api/v1/catalog').query({ limit: 2 }).set(auth(d.access_token)).expect(200)).body;
    expect(own.products).toHaveLength(2); expect(own.total).toBe(5);
    // what the retailer sees of it
    const shop = (await request(app).get(`/api/v1/retailer/stores/${d.id}/products`).query({ limit: 2 }).set(auth(r.access_token)).expect(200)).body;
    expect(shop.products).toHaveLength(2); expect(shop.total).toBe(5);
    expect((await request(app).get(`/api/v1/retailer/stores/${d.id}/products`).query({ limit: 500 }).set(auth(r.access_token)).expect(200)).body.products).toHaveLength(5);   // a longer page is allowed
    const list = (await request(app).get('/api/v1/store/distributor-products').query({ distributor_id: d.id, limit: 2 }).set(auth(r.access_token)).expect(200)).body;
    expect(list.products).toHaveLength(2); expect(list.total).toBe(5);

    // copying the LAST product works even though it is far past the first page
    const last = Math.max(...ids);
    const imp = (await request(app).post('/api/v1/store/products/import').set(auth(r.access_token)).send({ distributor_id: d.id, product_ids: [last], markup_percent: 10, stock_qty: 3 }).expect(201)).body;
    expect(imp.added).toBe(1);

    // the retailer's own products and a customer's view of the store
    for (let i = 1; i <= 3; i++) await request(app).post('/api/v1/store/products').set(auth(r.access_token)).send({ name: `Own ${i}`, price: '20', unit: 'pcs', stock_qty: 4 }).expect(201);
    const mine = (await request(app).get('/api/v1/store/products').query({ limit: 2 }).set(auth(r.access_token)).expect(200)).body;
    expect(mine.products).toHaveLength(2); expect(mine.total).toBe(4);
    const open = (await request(app).get(`/api/v1/browse/stores/${r.id}/products`).query({ limit: 3 }).expect(200)).body;
    expect(open.products).toHaveLength(3); expect(open.total).toBe(4);
  });
});
