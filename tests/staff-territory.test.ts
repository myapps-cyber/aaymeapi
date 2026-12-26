import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../scripts/migrate';
import { createApp } from '../src/app';
import { exec, pool } from '../src/db/pool';
import { zoneOfState } from '../src/utils/indiaZones';

const app = createApp();
let n = 0;
const phone = () => String(7400000000 + ++n);
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

async function admin() {
  const p = phone();
  await exec(pool, "INSERT INTO users (role, phone, name, password_hash) VALUES ('admin',?,?,?)", [p, 'Admin', await bcrypt.hash('password123', 4)]);
  return (await request(app).post('/api/v1/auth/login').send({ phone: p, password: 'password123' }).expect(200)).body.access_token as string;
}
const hire = (a: string, over: object) => request(app).post('/api/v1/admin/staff').set(auth(a)).send({ phone: phone(), name: 'Emp', password: 'password123', ...over });
const list = async (a: string, qs = '') => (await request(app).get(`/api/v1/admin/staff${qs}`).set(auth(a)).expect(200)).body;

beforeAll(async () => { await migrate(true); });
afterAll(async () => { await pool.end(); });

describe('company employee territory (zone / state / district)', () => {
  it('works out the zone from the state', () => {
    expect(zoneOfState('Haryana')).toBe('North');
    expect(zoneOfState('Uttar Pradesh')).toBe('Central');
    expect(zoneOfState('Kerala')).toBe('South');
    expect(zoneOfState('Atlantis')).toBeNull();
    expect(zoneOfState(null)).toBeNull();
  });

  it('saves state and district, filters by zone, state and district', async () => {
    const a = await admin();
    const e1 = (await hire(a, { name: 'North One', state: 'Haryana', district: 'Yamunanagar' }).expect(201)).body;
    const e2 = (await hire(a, { name: 'North Two', state: 'Punjab', district: '  Ludhiana ' }).expect(201)).body;
    const e3 = (await hire(a, { name: 'South One', state: 'Kerala' }).expect(201)).body;
    const e4 = (await hire(a, { name: 'No Territory' }).expect(201)).body;
    expect(e1).toMatchObject({ state: 'Haryana', district: 'Yamunanagar', zone: 'North' });
    expect(e2.district).toBe('Ludhiana');
    expect(e4).toMatchObject({ state: null, district: null, zone: null });

    const ids = (r: any) => r.staff.map((s: any) => s.id).sort();
    expect(ids(await list(a, '?zone=North'))).toEqual([e1.id, e2.id].sort());
    expect(ids(await list(a, '?zone=South'))).toEqual([e3.id]);
    expect(ids(await list(a, '?state=Haryana'))).toEqual([e1.id]);
    expect(ids(await list(a, '?state=Haryana&district=Yamunanagar'))).toEqual([e1.id]);
    expect(ids(await list(a, '?zone=North&state=Kerala'))).toEqual([]);          // contradictory filters match nobody
    expect(ids(await list(a, '?zone=unset'))).toEqual([e4.id]);
    expect(ids(await list(a, '?zone=Nowhere'))).toEqual([]);
    expect((await list(a)).staff.length).toBe(4);

    const all = await list(a);
    expect(all.zones.map((z: any) => z.zone)).toEqual(['North', 'Central', 'East', 'North-East', 'West', 'South']);
    expect(all.districts).toEqual(expect.arrayContaining([{ state: 'Haryana', district: 'Yamunanagar' }]));
  });

  it('refuses an unknown state and a district without a state', async () => {
    const a = await admin();
    expect((await hire(a, { state: 'Atlantis' })).status).toBe(400);
    expect((await hire(a, { district: 'Yamunanagar' })).status).toBe(400);
  });

  it('edits the territory: change, keep, and clear', async () => {
    const a = await admin();
    const e = (await hire(a, { state: 'Haryana', district: 'Ambala' }).expect(201)).body;
    const put = (body: object) => request(app).put(`/api/v1/admin/staff/${e.id}`).set(auth(a)).send(body);

    expect((await put({ name: 'Renamed' }).expect(200)).body).toMatchObject({ state: 'Haryana', district: 'Ambala' });         // left alone
    expect((await put({ state: 'Punjab' }).expect(200)).body).toMatchObject({ state: 'Punjab', district: null, zone: 'North' }); // new state drops the old district
    expect((await put({ district: 'Patiala' }).expect(200)).body).toMatchObject({ state: 'Punjab', district: 'Patiala' });
    expect((await put({ state: null }).expect(200)).body).toMatchObject({ state: null, district: null, zone: null });
    expect((await put({ district: 'Patiala' })).status).toBe(400);                                                               // no state, no district
  });

  it('only the admin can see or change it', async () => {
    const a = await admin();
    const e = (await hire(a, { state: 'Goa' }).expect(201)).body;
    const t = (await request(app).post('/api/v1/auth/login').send({ phone: e.phone, password: 'password123' }).expect(200)).body.access_token as string;
    expect((await request(app).get('/api/v1/admin/staff').set(auth(t))).status).toBe(403);                                       // the employee himself
    expect((await request(app).put(`/api/v1/admin/staff/${e.id}`).set(auth(t)).send({ state: 'Kerala' })).status).toBe(403);
    expect((await request(app).get('/api/v1/admin/staff')).status).toBe(401);                                                    // nobody
  });
});
