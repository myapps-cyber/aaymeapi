-- Where a company employee works. Zone is worked out from the state, so only state and district are stored.
ALTER TABLE users ADD COLUMN territory_state VARCHAR(60) NULL AFTER role_id;
ALTER TABLE users ADD COLUMN territory_district VARCHAR(80) NULL AFTER territory_state;
