-- FREELANCER DISTRIBUTOR: a distributor-type account with no catalogue, stock or subscription. It brings retailers into AAYME and
-- adds them directly under itself; those retailers order from other distributors, and the freelancer earns a commission (set by the
-- admin) on what they buy.
ALTER TABLE distributor_profiles
  ADD COLUMN is_freelancer TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN freelancer_commission_bps INT NOT NULL DEFAULT 0 COMMENT 'basis points of the order value excluding GST';

-- One entry per earning or reversal, append-only like commission_entries. earned when an order is delivered, reversed in proportion
-- when a return is approved. dedupe_key (e:<order>, r:<return>) means a retried event never makes a second entry.
CREATE TABLE freelancer_commission_entries (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  freelancer_id BIGINT UNSIGNED NOT NULL,
  retailer_id BIGINT UNSIGNED NOT NULL,
  order_id BIGINT UNSIGNED NOT NULL,
  return_id BIGINT UNSIGNED NULL,
  kind ENUM('earned','reversal') NOT NULL,
  dedupe_key VARCHAR(40) NOT NULL,
  basis_paise BIGINT NOT NULL,
  rate_bps INT NOT NULL,
  amount_paise BIGINT NOT NULL COMMENT 'positive: earned. negative: a reversal',
  occurred_at DATETIME NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_fce_dedupe (dedupe_key),
  KEY ix_fce_freelancer (freelancer_id, occurred_at),
  KEY ix_fce_retailer (retailer_id),
  CONSTRAINT fk_fce_freelancer FOREIGN KEY (freelancer_id) REFERENCES users(id),
  CONSTRAINT fk_fce_retailer FOREIGN KEY (retailer_id) REFERENCES users(id),
  CONSTRAINT fk_fce_order FOREIGN KEY (order_id) REFERENCES orders(id)
) ENGINE=InnoDB;
