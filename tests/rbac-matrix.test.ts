import fs from 'fs';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../scripts/migrate';
import { createApp } from '../src/app';
import { exec, pool } from '../src/db/pool';
import { signAccess, Role } from '../src/middleware/auth';

/*
 * Access matrix: every route of the API, asked by nobody and by each of the six roles, against what the access rules say.
 * It reads the real router, so a NEW route is covered the moment it exists, and a route that forgets its guard fails here.
 * Set RBAC_REPORT=<file> to also write the whole matrix (which role gets past the guard on which route) as JSON for review.
 */
const app = createApp();

interface R { method: string; path: string }
function mountPath(layer: any): string {
  if (layer.regexp?.fast_slash) return '';
  let i = 0;
  const src = layer.regexp.source.replace(/\\\//g, '/').replace(/^\^/, '').replace(/\/\?\(\?=\/\|\$\)$/, '').replace(/\(\?:\/\(\[\^\/\]\+\?\)\)/g, () => '/:' + (layer.keys[i++]?.name ?? 'p')).replace(/\(\?:\(\[\^\/\]\+\?\)\)/g, () => ':' + (layer.keys[i++]?.name ?? 'p'));
  return src.replace(/\$$/, '');
}
function walk(stack: any[], prefix: string, out: R[]) {
  for (const l of stack) {
    if (l.route) {
      const paths: string[] = Array.isArray(l.route.path) ? l.route.path : [l.route.path];
      for (const p of paths) if (typeof p === 'string') for (const m of Object.keys(l.route.methods)) if (l.route.methods[m] && m !== '_all') out.push({ method: m.toUpperCase(), path: (prefix + p).replace(/\/+$/, '') || '/' });
    } else if (l.name === 'router' && l.handle?.stack) walk(l.handle.stack, prefix + mountPath(l), out);
  }
}
const routes = (): R[] => { const out: R[] = []; walk((app as any)._router.stack, '', out); return out.filter((r) => r.path.startsWith('/api/v1/')); };

/** Open to anyone by design (each has its own protection: a signed link, a secret, a signature, or it only shows public data). */
const PUBLIC: RegExp[] = [
  /^\/api\/v1\/auth\/(register|login|refresh|otp\/(request|verify))$/,
  /^\/api\/v1\/public\//, /^\/api\/v1\/browse\//, /^\/api\/v1\/media\/:key$/,
  /^\/api\/v1\/customer\/register$/,
  /^\/api\/v1\/orders\/:id\/invoice$/,                       // signed 10-minute link
  /^\/api\/v1\/payments\/webhook/, /^\/api\/v1\/ledger\/webhook\/payment$/, // gateway signature / shared secret
  /^\/api\/v1\/cron\//,                                      // CRON_SECRET
];
const isPublic = (r: R) => PUBLIC.some((p) => p.test(r.path));

/** Prefixes that only ONE role may use (everything under them must refuse all others with 403). */
const ONLY: [RegExp, Role[]][] = [
  [/^\/api\/v1\/admin\//, ['admin']],
  [/^\/api\/v1\/staff\//, ['company_employee']],
  [/^\/api\/v1\/store\//, ['retailer']],
  [/^\/api\/v1\/customer\/(?!register$)/, ['customer']],
  [/^\/api\/v1\/collections\//, ['distributor']], [/^\/api\/v1\/compliance\//, ['distributor']], [/^\/api\/v1\/inventory\//, ['distributor']],
  [/^\/api\/v1\/pricing\//, ['distributor']], [/^\/api\/v1\/reports\//, ['distributor']], [/^\/api\/v1\/commission\//, ['distributor']],
  [/^\/api\/v1\/sales\//, ['distributor']],
];

const roles: Role[] = ['admin', 'company_employee', 'distributor', 'employee', 'retailer', 'customer'];
const tokens: Record<string, string> = {};
const fill = (p: string) => p.replace(/:[a-zA-Z_]+\(([a-z]+)(?:\|[^)]*)?\)/g, '$1').replace(/:(id|[a-zA-Z]*Id|aid|retailerId|distributorId)\b/g, '987654').replace(/:[a-zA-Z_]+/g, 'x');
const call = (r: R, token?: string) => {
  const req = (request(app) as any)[r.method.toLowerCase()](fill(r.path));
  return (token ? req.set('Authorization', `Bearer ${token}`) : req).send(r.method === 'GET' || r.method === 'DELETE' ? undefined : {});
};

beforeAll(async () => {
  await migrate(true);
  const hash = await bcrypt.hash('password123', 4);
  const mk = async (role: string, n: number, owner: number | null = null) =>
    (await exec(pool, 'INSERT INTO users (role, phone, name, password_hash, owner_distributor_id) VALUES (?,?,?,?,?)', [role, String(6100000000 + n), role, hash, owner])).insertId as number;
  const ids: Record<string, number> = {};
  for (const [i, role] of roles.entries()) ids[role] = await mk(role, i, role === 'employee' ? null : null);
  await exec(pool, 'UPDATE users SET owner_distributor_id = ? WHERE id = ?', [ids.distributor, ids.employee]);
  for (const role of roles) tokens[role] = signAccess({ userId: ids[role], role, distributorId: role === 'distributor' ? ids.distributor : role === 'employee' ? ids.distributor : undefined });
});
afterAll(async () => { await pool.end(); });

describe('access matrix', () => {
  it('finds the routes', () => { expect(routes().length).toBeGreaterThan(300); });

  it('every route that is not public refuses a request with no sign-in (401)', async () => {
    const bad: string[] = [];
    for (const r of routes().filter((x) => !isPublic(x))) {
      const res = await call(r);
      if (res.status !== 401) bad.push(`${r.method} ${r.path} -> ${res.status}`);
    }
    expect(bad, bad.join('\n')).toEqual([]);
  }, 300_000);

  it('single-role areas refuse every other role with 403', async () => {
    const bad: string[] = []; const report: Record<string, string[]> = {};
    for (const r of routes().filter((x) => !isPublic(x))) {
      const allowedSet = ONLY.find(([re]) => re.test(r.path))?.[1];
      const pass: string[] = [];
      for (const role of roles) {
        const res = await call(r, tokens[role]);
        const gotPast = res.status !== 401 && res.status !== 403;
        if (gotPast) pass.push(role);
        if (allowedSet && !allowedSet.includes(role) && res.status !== 403) bad.push(`${r.method} ${r.path} as ${role} -> ${res.status} (expected 403)`);
        if (res.status === 401) bad.push(`${r.method} ${r.path} as ${role} -> 401 with a valid token`);
      }
      report[`${r.method} ${r.path}`] = pass;
    }
    if (process.env.RBAC_REPORT) fs.writeFileSync(process.env.RBAC_REPORT, JSON.stringify(report, null, 1));
    expect(bad, bad.join('\n')).toEqual([]);
  }, 900_000);
});
