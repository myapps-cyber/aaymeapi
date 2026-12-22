-- Products a retailer copied from a distributor kept the picture they had on that day (often none). Give every such copy that still has no
-- picture the distributor's current cover photo; from now on the API keeps them in step (syncStoreCopies in catalog.routes.ts).
UPDATE store_products sp
  JOIN (SELECT pi.product_id, CONCAT('/api/v1/media/', pi.file_key) url
        FROM product_images pi
        JOIN (SELECT product_id, MIN(position * 1000000 + id) k FROM product_images GROUP BY product_id) f ON f.product_id = pi.product_id AND pi.position * 1000000 + pi.id = f.k) c
    ON c.product_id = sp.source_product_id
  SET sp.image_url = c.url
  WHERE sp.image_url IS NULL AND sp.source_product_id IS NOT NULL;
