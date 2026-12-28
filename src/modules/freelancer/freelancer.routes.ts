import { Router } from 'express';
import { z } from 'zod';
import { pool, q, q1, exec } from '../../db/pool';
import { authenticate, requireRole } from '../../middleware/auth';
import { audit } from '../../utils/audit';
import { AppError, asyncHandler, notFound } from '../../utils/errors';
import { idParam } from '../../utils/http';
import { fromPaise } from '../../utils/money';
import { createFreelancer, freelancerBody, percentToBps } from './freelancer.service';

const money = (p: unknown) => fromPaise(Number(p ?? 0));

// =============================================================================================
// The freelancer's own area: the retailers they brought in, the orders those retailers placed, and what they earned.
// =============================================================================================
export const freelancerRouter = Router();
freelancerRouter.use(authenticate, requireRole('distributor'));
freelancerRouter.use(asyncHandler(async (req, _res, next) => {
  const d = await q1<any>(pool, 'SELECT is_freelancer FROM distributor_profiles WHERE user_id = ?', [req.auth!.userId]);
  if (!d?.is_freelancer) throw new AppError(403, 'NOT_FREELANCER', 'This area is for freelancer accounts');
  next();
}));

freelancerRouter.get('/summary', asyncHandler(async (req, res) => {
  const me = req.auth!.userId;
  const d = (await q1<any>(pool, 'SELECT freelancer_commission_bps bps FROM distributor_profiles WHERE user_id = ?', [me]))!;
  const retailers = Number((await q1<any>(pool, "SELECT COUNT(*) n FROM retailer_distributor_relations WHERE distributor_id = ? AND status = 'active'", [me]))!.n);
  const t = (await q1<any>(pool, `SELECT COALESCE(SUM(CASE WHEN kind = 'earned' THEN amount_paise END), 0) earned, COALESCE(SUM(CASE WHEN kind = 'reversal' THEN amount_paise END), 0) reversed,
    COALESCE(SUM(amount_paise), 0) net, COUNT(DISTINCT CASE WHEN kind = 'earned' THEN order_id END) orders FROM freelancer_commission_entries WHERE freelancer_id = ?`, [me]))!;
  const month = (await q1<any>(pool, 'SELECT COALESCE(SUM(amount_paise), 0) net FROM freelancer_commission_entries WHERE freelancer_id = ? AND occurred_at >= DATE_FORMAT(UTC_TIMESTAMP(), "%Y-%m-01")', [me]))!;
  res.json({
    commission_percent: Number(d.bps) / 100, retailers, delivered_orders: Number(t.orders),
    earned: money(t.earned), reversed: money(t.reversed), net: money(t.net), this_month: money(month.net),
  });
}));

// Every retailer under this freelancer, with what they bought (delivered orders, value excluding GST) and what it earned.
freelancerRouter.get('/retailers', asyncHandler(async (req, res) => {
  const me = req.auth!.userId;
  const rows = await q<any>(pool, `
    SELECT u.id, u.name, u.phone, rp.shop_name, rp.pincode, r.created_at linked_at,
      (SELECT COUNT(DISTINCT e.order_id) FROM freelancer_commission_entries e WHERE e.freelancer_id = ? AND e.retailer_id = u.id AND e.kind = 'earned') orders,
      (SELECT COALESCE(SUM(CASE WHEN e.kind = 'earned' THEN e.basis_paise ELSE -e.basis_paise END), 0) FROM freelancer_commission_entries e WHERE e.freelancer_id = ? AND e.retailer_id = u.id) sales,
      (SELECT COALESCE(SUM(e.amount_paise), 0) FROM freelancer_commission_entries e WHERE e.freelancer_id = ? AND e.retailer_id = u.id) commission
    FROM retailer_distributor_relations r JOIN users u ON u.id = r.retailer_id JOIN retailer_profiles rp ON rp.user_id = u.id
    WHERE r.distributor_id = ? AND r.status = 'active' ORDER BY rp.shop_name`, [me, me, me, me]);
  res.json({ retailers: rows.map((r) => ({ id: r.id, name: r.name, phone: r.phone, shop_name: r.shop_name, pincode: r.pincode, linked_at: r.linked_at,
    orders: Number(r.orders), sales: money(r.sales), commission: money(r.commission) })) });
}));

freelancerRouter.get('/earnings', asyncHandler(async (req, res) => {
  const { limit, offset } = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).default(0) }).parse(req.query);
  const rows = await q<any>(pool, `SELECT e.id, e.order_id, e.kind, e.basis_paise, e.rate_bps, e.amount_paise, e.occurred_at, rp.shop_name
    FROM freelancer_commission_entries e LEFT JOIN retailer_profiles rp ON rp.user_id = e.retailer_id WHERE e.freelancer_id = ? ORDER BY e.id DESC LIMIT ? OFFSET ?`, [req.auth!.userId, limit, offset]);
  const total = Number((await q1<any>(pool, 'SELECT COUNT(*) n FROM freelancer_commission_entries WHERE freelancer_id = ?', [req.auth!.userId]))!.n);
  res.json({ total, entries: rows.map((e) => ({ id: e.id, order_id: e.order_id, kind: e.kind, shop_name: e.shop_name, basis: money(e.basis_paise), rate_percent: Number(e.rate_bps) / 100, amount: money(e.amount_paise), occurred_at: e.occurred_at })) });
}));

// =============================================================================================
// Admin: open freelancer accounts, see them, set what each earns
// =============================================================================================
export const adminFreelancerRouter = Router();
adminFreelancerRouter.use(requireRole('admin'));

adminFreelancerRouter.get('/freelancers', asyncHandler(async (_req, res) => {
  const rows = await q<any>(pool, `
    SELECT u.id, u.name, u.phone, u.email, u.is_active, dp.business_name, dp.freelancer_commission_bps bps, u.created_at,
      (SELECT COUNT(*) FROM retailer_distributor_relations r WHERE r.distributor_id = u.id AND r.status = 'active') retailers,
      (SELECT COALESCE(SUM(e.amount_paise), 0) FROM freelancer_commission_entries e WHERE e.freelancer_id = u.id) net,
      (SELECT COUNT(DISTINCT e.order_id) FROM freelancer_commission_entries e WHERE e.freelancer_id = u.id AND e.kind = 'earned') orders
    FROM users u JOIN distributor_profiles dp ON dp.user_id = u.id WHERE dp.is_freelancer = 1 ORDER BY u.id DESC`);
  res.json({ freelancers: rows.map((r) => ({ id: r.id, name: r.name, phone: r.phone, email: r.email, is_active: !!r.is_active, business_name: r.business_name,
    commission_percent: Number(r.bps) / 100, retailers: Number(r.retailers), delivered_orders: Number(r.orders), net_commission: money(r.net), created_at: r.created_at })) });
}));

adminFreelancerRouter.post('/freelancers', asyncHandler(async (req, res) => {
  const b = freelancerBody.parse(req.body);
  const id = await createFreelancer(b, req.auth!.userId);
  res.status(201).json({ id, name: b.name, phone: b.phone, is_freelancer: true, commission_percent: b.commission_percent });
}));

// The new rate applies to orders delivered from now on; what was already earned keeps the rate it earned at.
adminFreelancerRouter.put('/freelancers/:id/commission', asyncHandler(async (req, res) => {
  const { percent } = z.object({ percent: z.number().min(0).max(50) }).parse(req.body);
  const id = idParam(req);
  const r = await exec(pool, 'UPDATE distributor_profiles SET freelancer_commission_bps = ? WHERE user_id = ? AND is_freelancer = 1', [percentToBps(percent), id]);
  if (!r.affectedRows && !(await q1(pool, 'SELECT 1 FROM distributor_profiles WHERE user_id = ? AND is_freelancer = 1', [id]))) throw notFound('Freelancer');
  await audit(req.auth!.userId, 'freelancer.commission_set', 'user', id, { percent });
  res.json({ id, commission_percent: percent });
}));
