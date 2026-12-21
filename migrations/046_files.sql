-- A general file library: any signed-in user keeps documents (invoices, price lists, KYC scans, spreadsheets, photos) in folders.
-- The bytes live in the configured storage (UPLOAD_DIR on the server disk by default); this table is the index and the access control.
CREATE TABLE user_files (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  owner_id BIGINT UNSIGNED NOT NULL,
  folder VARCHAR(60) NOT NULL DEFAULT 'General',
  file_name VARCHAR(120) NOT NULL,
  file_key VARCHAR(80) NOT NULL,
  mime VARCHAR(100) NOT NULL,
  size_bytes INT UNSIGNED NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_user_files_key (file_key),
  KEY ix_user_files_owner (owner_id, folder, id)
) ENGINE=InnoDB;
