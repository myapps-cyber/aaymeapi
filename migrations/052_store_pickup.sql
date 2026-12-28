-- Self pickup: a shop can offer home delivery, pickup from the shop, or both (at least one). An order records which one the customer chose.
ALTER TABLE retailer_stores ADD COLUMN pickup_enabled TINYINT(1) NOT NULL DEFAULT 1 AFTER delivery_enabled;
ALTER TABLE store_orders ADD COLUMN fulfilment ENUM('delivery','pickup') NOT NULL DEFAULT 'delivery' AFTER channel;
