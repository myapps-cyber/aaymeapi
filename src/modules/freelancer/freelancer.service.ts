import { z } from 'zod';
import { Conn, exec, q, q1, withTx } from '../../db/pool';
import { hashPassword } from '../../utils/password';
import { newPassword } from '../../utils/passwordPolicy';
import { audit } from '../../utils/audit';
import { notifyUsers } from '../../services/notify';
import { assertIdentityFree, dupToConflict } from '../staff/staff.service';

/**
 * FREELANCER COMMISSION
 * A freelancer distributor brings retailers in and adds them under itself. When such a retailer's order is DELIVERED, the freelancer
 * earns the admin-set percent of the order value excluding GST (like platform commission, GST is not revenue). An approved return
 * takes back the same percent of what came back. Entries are append-only and safe to run twice.
 */

/** The freelancer a retailer was brought in by (an active link to a freelancer account), if any, and its current rate. */
export const freelancerOf = (c: Conn, retailerId: number) => q1<{ id: number; bps: number }>(c,
  `SELECT dp.user_id id, dp.freelancer_commission_bps bps FROM retailer_distributor_relations r JOIN distributor_profiles dp ON dp.user_id = r.distributor_id
   WHERE r.retailer_id = ? AND r.status = 'active' AND dp.is_freelancer = 1 ORDER BY r.id LIMIT 1`, [retailerId]);

const cut = (basis: number, bps: number) => Math.round((basis * bps) / 10000);

/** The order was delivered. Safe to call twice. */
export async function earnFreelancerCommission(c: Conn, orderId: number) {
  const o = await q1<any>(c, 'SELECT id, retailer_id FROM orders WHERE id = ?', [orderId]);
  if (!o) return;
  const f = await freelancerOf(c, o.retailer_id);
  if (!f || !Number(f.bps)) return;
  const items = await q<any>(c, 'SELECT unit_price_paise, qty FROM order_items WHERE order_id = ? AND qty > 0', [orderId]);
  const basis = items.reduce((t, i) => t + Number(i.unit_price_paise) * Number(i.qty), 0);
  const amount = cut(basis, Number(f.bps));
  if (!amount) return;
  await exec(c, `INSERT IGNORE INTO freelancer_commission_entries (freelancer_id, retailer_id, order_id, kind, dedupe_key, basis_paise, rate_bps, amount_paise, occurred_at)
    VALUES (?,?,?,'earned',?,?,?,?, UTC_TIMESTAMP())`, [f.id, o.retailer_id, orderId, `e:${orderId}`, basis, Number(f.bps), amount]);
}

/** A return was approved: take back the same share of what came back. Uses the rate the order earned at. Safe to call twice. */
export async function reverseFreelancerCommission(c: Conn, returnId: number) {
  const r = await q1<any>(c, 'SELECT id, order_id, retailer_id FROM order_returns WHERE id = ?', [returnId]);
  if (!r) return;
  const earned = await q1<any>(c, "SELECT freelancer_id, rate_bps FROM freelancer_commission_entries WHERE dedupe_key = ? AND kind = 'earned'", [`e:${r.order_id}`]);
  if (!earned) return;                                    // that order earned nothing for a freelancer, so nothing to take back
  const items = await q<any>(c, 'SELECT unit_price_paise, qty FROM order_return_items WHERE return_id = ?', [returnId]);
  const basis = items.reduce((t, i) => t + Number(i.unit_price_paise) * Number(i.qty), 0);
  const amount = cut(basis, Number(earned.rate_bps));
  if (!amount) return;
  await exec(c, `INSERT IGNORE INTO freelancer_commission_entries (freelancer_id, retailer_id, order_id, return_id, kind, dedupe_key, basis_paise, rate_bps, amount_paise, occurred_at)
    VALUES (?,?,?,?,'reversal',?,?,?,?, UTC_TIMESTAMP())`, [earned.freelancer_id, r.retailer_id, r.order_id, returnId, `r:${returnId}`, basis, Number(earned.rate_bps), -amount]);
}

/** What it takes to open a freelancer account. No plan, no payment, no categories: there is no catalogue to sell. */
export const freelancerBody = z.object({
  name: z.string().trim().min(2).max(120), phone: z.string().regex(/^\d{10}$/, '10-digit phone'), password: newPassword,
  email: z.string().trim().toLowerCase().email().max(190).optional(),
  business_name: z.string().trim().min(2).max(190).optional(),
  address: z.string().trim().min(3).max(255).optional(), city: z.string().trim().min(2).max(100).optional(), pincode: z.string().regex(/^\d{6}$/, 'Pincode is 6 digits').optional(),
  commission_percent: z.number().min(0).max(50).default(0),
});
export type FreelancerInput = z.infer<typeof freelancerBody>;

export const percentToBps = (p: number) => Math.round(p * 100);

/** Open the account. It never expires (the plan end is far away) because a freelancer pays no subscription. */
export async function createFreelancer(b: FreelancerInput, createdBy: number): Promise<number> {
  const hash = await hashPassword(b.password);
  let id: number;
  try {
    id = await withTx(async (c) => {
      await assertIdentityFree(c, b.phone, b.email);
      const u = await exec(c, "INSERT INTO users (role, phone, email, name, password_hash, created_by) VALUES ('distributor',?,?,?,?,?)", [b.phone, b.email ?? null, b.name, hash, createdBy]);
      await exec(c, `INSERT INTO distributor_profiles (user_id, business_name, address, city, pincode, permissions, subscription_ends_at, plan_name, is_freelancer, freelancer_commission_bps)
        VALUES (?,?,?,?,?,'{}','2099-12-31 00:00:00','Freelancer',1,?)`, [u.insertId, b.business_name ?? b.name, b.address ?? null, b.city ?? null, b.pincode ?? null, percentToBps(b.commission_percent)]);
      return u.insertId as number;
    });
  } catch (e) { return dupToConflict(e); }
  await audit(createdBy, 'freelancer.created', 'user', id, { commission_percent: b.commission_percent });
  notifyUsers([createdBy], 'Freelancer is live', `${b.name} can now add retailers.`, { type: 'link' });
  return id;
}
