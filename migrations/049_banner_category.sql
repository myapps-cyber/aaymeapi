-- A banner can be aimed at one product category: it opens at the top of that category's page (position 'category'), above its sub-categories.
-- Empty = shown on every category page.
ALTER TABLE ad_banners ADD COLUMN target_category VARCHAR(80) NULL AFTER position;
