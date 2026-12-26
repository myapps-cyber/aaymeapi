-- A distributor can keep its whole product list away from one retailer (a mobile distributor and a grocery retailer, a retailer
-- added before the distributor is ready). Per distributor-retailer link, so another distributor of the same retailer is unaffected.
-- Existing links stay as they were (0 = products are shown).
ALTER TABLE retailer_distributor_relations ADD COLUMN products_hidden TINYINT(1) NOT NULL DEFAULT 0 AFTER is_primary;
