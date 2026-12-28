import crypto from 'crypto';
import { Conn, exec, q1 } from '../../db/pool';
import { AppError } from '../../utils/errors';
import { hashPassword } from '../../utils/password';

/**
 * Remove a person from the platform by ANONYMISING them: personal details and credentials go, but orders and ledger rows are
 * kept (financial records must be retained) and now point to an anonymous user. Refused while money is owed or orders are
 * open, so the other party is never left hanging. Used by "delete my account" and by the admin's "delete user".
 * Runs inside the caller's transaction.
 */
export async function anonymiseUser(c: Conn, userId: number, role: string) {
  if (role === 'retailer' || role === 'distributor') {
    const col = role === 'retailer' ? 'retailer_id' : 'distributor_id';
    const bal = await q1<any>(c, `SELECT COUNT(*) n FROM retailer_distributor_relations WHERE ${col} = ? AND balance_due_paise <> 0`, [userId]);
    if (Number(bal.n) > 0) throw new AppError(409, 'OUTSTANDING_BALANCE', 'Settle all khata balances before deleting your account');
    const open = await q1<any>(c, `SELECT COUNT(*) n FROM orders WHERE ${col} = ? AND status IN ('placed','accepted','dispatched','out_for_delivery')`, [userId]);
    if (Number(open.n) > 0) throw new AppError(409, 'OPEN_ORDERS', 'Complete or cancel open orders before deleting your account');
  }
  if (role === 'customer') {
    const open = await q1<any>(c, "SELECT COUNT(*) n FROM store_orders WHERE customer_id = ? AND status IN ('placed','accepted','out_for_delivery')", [userId]);
    if (Number(open.n) > 0) throw new AppError(409, 'OPEN_ORDERS', 'Wait for your open orders to be delivered, or cancel them, before deleting your account');
    // the stores keep their sales records, but not who you were
    await exec(c, "UPDATE store_customers SET name = 'Deleted customer', phone = CONCAT('D', id), customer_id = NULL WHERE customer_id = ?", [userId]);
    await exec(c, "UPDATE store_orders SET customer_name = 'Deleted customer', customer_phone = NULL, delivery_address = NULL, lat = NULL, lng = NULL WHERE customer_id = ?", [userId]);
    await exec(c, 'UPDATE customer_profiles SET address = NULL, pincode = NULL, lat = NULL, lng = NULL, pinned_retailer_id = NULL WHERE user_id = ?', [userId]);
  }
  if (role === 'retailer') {
    const open = await q1<any>(c, "SELECT COUNT(*) n FROM store_orders WHERE retailer_id = ? AND status IN ('placed','accepted','out_for_delivery')", [userId]);
    if (Number(open.n) > 0) throw new AppError(409, 'OPEN_STORE_ORDERS', 'Deliver or cancel your open store orders before deleting your account');
    // the online store disappears for customers
    await exec(c, "UPDATE retailer_stores SET is_active = 0, name = 'Deleted shop', description = NULL, phone = NULL, address = NULL, lat = NULL, lng = NULL, upi_id = NULL, upi_payee = NULL, whatsapp_url = NULL, facebook_url = NULL, instagram_url = NULL, youtube_url = NULL WHERE retailer_id = ?", [userId]);
    await exec(c, 'UPDATE store_products SET is_active = 0, deleted_at = UTC_TIMESTAMP() WHERE retailer_id = ? AND deleted_at IS NULL', [userId]);
    await exec(c, 'UPDATE customer_profiles SET pinned_retailer_id = NULL WHERE pinned_retailer_id = ?', [userId]);
  }
  if (role === 'distributor') {
    await exec(c, "UPDATE users SET is_active = 0 WHERE owner_distributor_id = ? AND role = 'employee'", [userId]);
    await exec(c, 'UPDATE distributor_profiles SET subscription_ends_at = UTC_TIMESTAMP(), bank_account_details = NULL, gst_no = NULL WHERE user_id = ?', [userId]);
    await exec(c, 'UPDATE products SET is_active = 0, deleted_at = UTC_TIMESTAMP() WHERE distributor_id = ? AND deleted_at IS NULL', [userId]);
  }
  if (role === 'retailer') await exec(c, "UPDATE retailer_profiles SET shop_name = 'Deleted shop', address = NULL WHERE user_id = ?", [userId]);
  await exec(c, "UPDATE users SET name = 'Deleted user', phone = ?, email = NULL, is_active = 0, password_hash = ? WHERE id = ?", [
    `D${userId}`, await hashPassword(crypto.randomBytes(24).toString('hex')), userId,
  ]);
  await exec(c, 'UPDATE refresh_tokens SET revoked_at = UTC_TIMESTAMP() WHERE user_id = ? AND revoked_at IS NULL', [userId]);
  await exec(c, 'DELETE FROM push_tokens WHERE user_id = ?', [userId]);
  await exec(c, "UPDATE chat_messages SET body = '[deleted]' WHERE sender_id = ?", [userId]);
}
