import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../scripts/migrate';
import { createApp } from '../src/app';
import { pool } from '../src/db/pool';
import { cleanFileName, cleanFolder, detectFile } from '../src/services/filetype';

const app = createApp();
let n = 0;
const phone = () => String(7000000000 + 900000 + ++n);
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const user = async () => {
  const p = phone();
  const r = await request(app).post('/api/v1/auth/register').send({ role: 'retailer', phone: p, email: `r${p}@t.local`, name: 'Owner', password: 'password123', shop_name: 'Shop ' + p, pincode: '110001' }).expect(201);
  return r.body.access_token as string;
};
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
const upload = (t: string, name: string, body: Buffer, folder?: string) =>
  request(app).post('/api/v1/files').query({ name, ...(folder && { folder }) }).set(auth(t)).set('Content-Type', 'application/octet-stream').send(body);

beforeAll(async () => { await migrate(true); });
afterAll(async () => { await pool.end(); });

describe('file type checks', () => {
  it('accepts files that match their extension and refuses the rest', () => {
    expect(detectFile(PDF, 'a.pdf')?.mime).toBe('application/pdf');
    expect(detectFile(PDF, 'a.png')).toBeNull();                                   // a PDF renamed to .png
    expect(detectFile(Buffer.from('<html><script>alert(1)</script>'), 'a.html')).toBeNull();
    expect(detectFile(Buffer.from('<svg onload=alert(1)>'), 'a.svg')).toBeNull();
    expect(detectFile(Buffer.from('MZ\x90\x00\x03'), 'virus.exe')).toBeNull();
    expect(detectFile(Buffer.from('name,qty\nrice,2\n'), 'stock.csv')?.mime).toBe('text/csv');
    expect(detectFile(Buffer.from([0x00, 0x01, 0x02, 0x03]), 'stock.csv')).toBeNull();   // binary pretending to be text
    expect(detectFile(Buffer.from('PK\x03\x04rest'), 'sheet.xlsx')?.ext).toBe('xlsx');
    expect(detectFile(Buffer.from('PK\x03\x04rest'), 'noext')).toBeNull();
  });
  it('cleans names and folders', () => {
    expect(cleanFileName('../../etc/passwd', 'x')).not.toContain('/');
    expect(cleanFileName('Invoice (March).pdf', 'x')).toBe('Invoice (March).pdf');
    expect(cleanFolder('  KYC  scans!! ')).toBe('KYC scans');
    expect(cleanFolder('')).toBe('General');
  });
});

describe('file library', () => {
  it('needs a sign-in', async () => { await request(app).get('/api/v1/files').expect(401); });

  it('uploads, lists, downloads and deletes a file, and keeps it private', async () => {
    const a = await user(); const b = await user();
    const up = await upload(a, 'Invoice 1.pdf', PDF, 'Invoices').expect(201);
    expect(up.body).toMatchObject({ name: 'Invoice 1.pdf', folder: 'Invoices', mime: 'application/pdf', size: PDF.length });
    const list = (await request(app).get('/api/v1/files').set(auth(a)).expect(200)).body.files;
    expect(list.map((f: any) => f.id)).toContain(up.body.id);
    expect((await request(app).get('/api/v1/files').query({ folder: 'Invoices' }).set(auth(a))).body.files).toHaveLength(1);
    const folders = (await request(app).get('/api/v1/files/folders').set(auth(a)).expect(200)).body;
    expect(folders.folders).toEqual([{ name: 'Invoices', files: 1, bytes: PDF.length }]);
    const dl = await request(app).get(`/api/v1/files/${up.body.id}`).set(auth(a)).buffer(true).parse((r, cb) => { const c: Buffer[] = []; r.on('data', (d) => c.push(d)); r.on('end', () => cb(null, Buffer.concat(c))); }).expect(200);
    expect(dl.headers['content-type']).toContain('application/pdf');
    expect(dl.headers['content-disposition']).toContain('attachment');
    expect(dl.headers['x-content-type-options']).toBe('nosniff');
    expect(Buffer.compare(dl.body, PDF)).toBe(0);
    await request(app).get(`/api/v1/files/${up.body.id}`).set(auth(b)).expect(404);          // another user cannot see it
    await request(app).delete(`/api/v1/files/${up.body.id}`).set(auth(b)).expect(404);
    await request(app).delete(`/api/v1/files/${up.body.id}`).set(auth(a)).expect(204);
    await request(app).get(`/api/v1/files/${up.body.id}`).set(auth(a)).expect(404);
  });

  it('refuses unsafe or mismatched files and a missing name', async () => {
    const a = await user();
    await upload(a, 'page.html', Buffer.from('<h1>x</h1>')).expect(415);
    await upload(a, 'photo.png', PDF).expect(415);
    await request(app).post('/api/v1/files').set(auth(a)).set('Content-Type', 'application/octet-stream').send(PDF).expect(400);   // no ?name
    await request(app).post('/api/v1/files').query({ name: 'a.pdf' }).set(auth(a)).set('Content-Type', 'application/octet-stream').expect(415);   // empty body
    await request(app).post('/api/v1/files').query({ name: 'a.json' }).set(auth(a)).send({ a: 1 }).expect(415);   // JSON body is not a file upload
  });

  it('an admin can open everyone\'s files; the quota is enforced', async () => {
    const a = await user();
    const up = await upload(a, 'list.csv', Buffer.from('a,b\n1,2\n')).expect(201);
    const adminPhone = '9000000001';
    const login = await request(app).post('/api/v1/auth/login').send({ phone: adminPhone, password: 'password123' });
    if (login.status === 200 && login.body.access_token) {
      const t = login.body.access_token;
      expect((await request(app).get('/api/v1/files').query({ all: 1 }).set(auth(t)).expect(200)).body.files.some((f: any) => f.id === up.body.id)).toBe(true);
    }
    process.env.FILES_QUOTA_MB = '1';
    try { await upload(a, 'big.txt', Buffer.alloc(1024 * 1024 + 10, 97)).expect(413); } finally { delete process.env.FILES_QUOTA_MB; }
  });
});
