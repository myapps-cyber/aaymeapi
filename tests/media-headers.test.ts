import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../scripts/migrate';
import { createApp } from '../src/app';
import { pool, q1 } from '../src/db/pool';
import { EXT, storage } from '../src/services/storage';

const app = createApp();
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6300010000050001', 'hex');
beforeAll(async () => { await migrate(true); });
afterAll(async () => { await pool.end(); });

describe('/media headers', () => {
  it('a found picture is an image kept for a year; a picture whose file is gone is a plain, never-cached 404', async () => {
    const p = String(7000000000 + 998000);
    const d = (await request(app).post('/api/v1/auth/register').send({ role: 'distributor', phone: p, email: `m${p}@t.local`, name: 'Owner', password: 'password123', business_name: 'Media Dist' }).expect(201)).body;
    const pid = (await request(app).post('/api/v1/catalog').set({ Authorization: `Bearer ${d.access_token}` }).send({ name: 'Rice', price: '10', stock_qty: 5, gst_rate_bps: 500 }).expect(201)).body.id;
    await request(app).post(`/api/v1/catalog/${pid}/images`).set({ Authorization: `Bearer ${d.access_token}` }).set('Content-Type', 'image/png').send(PNG).expect(201);
    const row = (await q1<any>(pool, 'SELECT file_key, mime FROM product_images WHERE product_id = ?', [pid]))!;

    const ok = await request(app).get(`/api/v1/media/${row.file_key}`).expect(200);
    expect(ok.headers['content-type']).toBe('image/png');
    expect(ok.headers['cache-control']).toBe('public, max-age=31536000, immutable');

    await storage.remove(`${row.file_key}.${EXT[row.mime as keyof typeof EXT]}`);          // the file disappears (a wiped folder), the record stays
    const gone = await request(app).get(`/api/v1/media/${row.file_key}`).expect(404);
    expect(gone.headers['cache-control']).toBe('no-store');
    expect(gone.headers['content-type']).toMatch(/json/);
    expect(gone.headers['content-type']).not.toMatch(/image/);
  });
});
