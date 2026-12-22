-- Optional sign-in code by email for every account (distributors, retailers, customers); admin and company staff always have it.
ALTER TABLE users ADD COLUMN email_2fa_at DATETIME NULL COMMENT 'when the person switched on an emailed sign-in code';
