-- "About us" for a store: a longer write-up of the shop, and photos of its papers (GST certificate, licence, FSSAI...) that customers can open
-- from the store card. The papers are pictures the retailer chose to show; they are served like the shop photos (unguessable name).
ALTER TABLE retailer_stores ADD COLUMN about_text TEXT NULL AFTER description;

CREATE TABLE store_documents (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  retailer_id BIGINT UNSIGNED NOT NULL,
  kind VARCHAR(20) NOT NULL DEFAULT 'other' COMMENT 'gst | licence | fssai | shop_act | pan | other',
  title VARCHAR(80) NULL,
  doc_number VARCHAR(40) NULL COMMENT 'the number on the paper, e.g. the GSTIN',
  file_key CHAR(40) NOT NULL,
  mime VARCHAR(40) NOT NULL,
  bytes INT NOT NULL DEFAULT 0,
  position INT NOT NULL DEFAULT 0,
  uploaded_by BIGINT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_store_doc_key (file_key),
  KEY ix_store_docs (retailer_id, position, id),
  CONSTRAINT fk_sdoc_r FOREIGN KEY (retailer_id) REFERENCES users(id)
) ENGINE=InnoDB;
