import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../scripts/migrate';
import { createApp } from '../src/app';
import { exec, pool } from '../src/db/pool';

const app = createApp();
let n = 0;
const phone = () => String(7000000000 + 996000 + ++n);
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
beforeAll(async () => { await migrate(true); });
afterAll(async () => { await pool.end(); });

describe('products closed to a shop by its categories', () => {
  it('says how many were left out, and shows nothing hidden once the limit is removed', async () => {
    const d = (await request(app).post('/api/v1/auth/register').send({ role: 'distributor', phone: phone(), email: `d${n}@t.local`, name: 'Owner', password: 'password123', business_name: 'Dist ' + n }).expect(201)).body;
    const r = (await request(app).post('/api/v1/auth/register').send({ role: 'retailer', phone: phone(), email: `r${n}@t.local`, name: 'Ret', password: 'password123', shop_name: 'Shop ' + n, pincode: '400001' }).expect(201)).body;
    await request(app).put('/api/v1/distributor/pincodes').set(auth(d.access_token)).send({ pincodes: ['400001'] }).expect(200);
    await request(app).put('/api/v1/retailer/primary').set(auth(r.access_token)).send({ distributor_id: d.id }).expect(200);

    const mk = async (name: string) => (await exec(pool, "INSERT INTO categories (name, name_key, parent_id, parent_key, status) VALUES (?,?,NULL,0,'active')", [name, name.toLowerCase() + n])).insertId as number;
    const [open, closed] = [await mk('Open'), await mk('Closed')];
    for (const [name, cat] of [['Open item', open], ['Closed one', closed], ['Closed two', closed]] as [string, number][]) {
      const id = (await request(app).post('/api/v1/catalog').set(auth(d.access_token)).send({ name, price: '10', stock_qty: 5, gst_rate_bps: 500 }).expect(201)).body.id;
      await exec(pool, 'UPDATE products SET category_id = ? WHERE id = ?', [cat, id]);
    }
    const list = async () => (await request(app).get(`/api/v1/retailer/stores/${d.id}/products`).set(auth(r.access_token)).expect(200)).body;

    expect((await list()).hidden_by_category).toBe(0);                        // no limit: everything is shown, nothing is hidden
    await exec(pool, 'INSERT INTO retailer_categories (retailer_id, category_id) VALUES (?,?)', [r.id, open]);
    const limited = await list();
    expect(limited.products.map((p: any) => p.name)).toEqual(['Open item']);
    expect(limited.hidden_by_category).toBe(2);                               // the two "Closed" products
    await exec(pool, 'DELETE FROM retailer_categories WHERE retailer_id = ?', [r.id]);
    const open_ = await list();
    expect(open_.products).toHaveLength(3); expect(open_.hidden_by_category).toBe(0);
  });
});
