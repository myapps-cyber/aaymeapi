import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../scripts/migrate';
import { createApp } from '../src/app';
import { exec, pool, q1 } from '../src/db/pool';

const app = createApp();
let n = 0;
const phone = () => String(7500000000 + ++n);
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const login = async (p: string) => (await request(app).post('/api/v1/auth/login').send({ phone: p, password: 'password123' }).expect(200)).body.access_token as string;

async function admin() {
  const p = phone();
  await exec(pool, "INSERT INTO users (role, phone, name, password_hash) VALUES ('admin',?,?,?)", [p, 'Admin', await bcrypt.hash('password123', 4)]);
  return { id: (await q1<any>(pool, 'SELECT id FROM users WHERE phone = ?', [p]))!.id as number, token: await login(p) };
}
const retailer = async () => {
  const p = phone();
  const r = (await request(app).post('/api/v1/auth/register').send({ role: 'retailer', phone: p, email: `r${n}@t.local`, name: 'Ret ' + n, password: 'password123', shop_name: 'Shop ' + n, pincode: '400001' }).expect(201)).body;
  return { id: r.id as number, token: r.access_token as string, phone: p, email: `r${n}@t.local` };
};
const del = (a: { token: string }, id: number, password = 'password123') => request(app).delete(`/api/v1/admin/users/${id}`).set(auth(a.token)).send({ password });

beforeAll(async () => { await migrate(true); });
afterAll(async () => { await pool.end(); });

describe('admin deletes a user (anonymisation)', () => {
  it('removes the personal details, signs the person out, and frees the phone and email', async () => {
    const a = await admin(); const r = await retailer();
    await del(a, r.id).expect(204);
    const row = await q1<any>(pool, 'SELECT name, phone, email, is_active FROM users WHERE id = ?', [r.id]);
    expect(row).toMatchObject({ name: 'Deleted user', phone: `D${r.id}`, email: null, is_active: 0 });
    expect((await request(app).get('/api/v1/me').set(auth(r.token))).status).toBe(401);                       // signed out at once
    expect((await request(app).post('/api/v1/auth/login').send({ phone: r.phone, password: 'password123' })).status).toBe(401);
    // the same phone and email can be registered again
    await request(app).post('/api/v1/auth/register').send({ role: 'retailer', phone: r.phone, email: r.email, name: 'Back', password: 'password123', shop_name: 'New shop', pincode: '400001' }).expect(201);
    expect(await q1(pool, "SELECT 1 FROM audit_log WHERE action = 'admin.user_deleted' AND entity_id = ?", [r.id])).toBeTruthy();
  });

  it('needs the admin password, and refuses admins, yourself, unknown ids and a second delete', async () => {
    const a = await admin(); const other = await admin(); const r = await retailer();
    expect((await del(a, r.id, 'wrong-password')).status).toBe(401);
    expect((await q1<any>(pool, 'SELECT name FROM users WHERE id = ?', [r.id]))!.name).not.toBe('Deleted user');
    expect((await request(app).delete(`/api/v1/admin/users/${r.id}`).set(auth(a.token)).send({})).status).toBe(400);   // password missing
    expect((await del(a, other.id)).status).toBe(403);                                                                  // another admin
    expect((await del(a, a.id)).status).toBe(409);                                                                      // yourself
    expect((await del(a, 99999999)).status).toBe(404);
    await del(a, r.id).expect(204);
    expect((await del(a, r.id)).status).toBe(409);                                                                      // already deleted
  });

  it('is refused while the person still owes money, like deleting your own account', async () => {
    const a = await admin(); const r = await retailer();
    const d = await retailer();   // any user id works as the "distributor" side of a khata row for this check
    await exec(pool, "INSERT INTO retailer_distributor_relations (retailer_id, distributor_id, is_primary, status, requested_by, balance_due_paise) VALUES (?,?,1,'active','distributor',50000)", [r.id, d.id]);
    const res = await del(a, r.id);
    expect(res.status).toBe(409);
    expect(JSON.stringify(res.body)).toContain('OUTSTANDING_BALANCE');
    expect((await q1<any>(pool, 'SELECT name FROM users WHERE id = ?', [r.id]))!.name).not.toBe('Deleted user');
  });

  it('is for admins only', async () => {
    const a = await admin(); const r = await retailer(); const victim = await retailer();
    expect((await del(r, victim.id)).status).toBe(403);
    expect((await request(app).delete(`/api/v1/admin/users/${victim.id}`).send({ password: 'password123' })).status).toBe(401);
    expect((await q1<any>(pool, 'SELECT name FROM users WHERE id = ?', [victim.id]))!.name).not.toBe('Deleted user');
    await del(a, victim.id).expect(204);
  });
});
