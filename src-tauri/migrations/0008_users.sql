-- Local users. Passwords are Argon2id hashes, never plaintext.
-- audit_logs.user_id stays nullable: rows written before sign-in have no actor.
-- There is no foreign key, so those rows stay valid and a deactivated user does not erase history.

CREATE TABLE users (
  id             TEXT PRIMARY KEY CHECK (length(id) = 26),
  display_name   TEXT NOT NULL CHECK (length(trim(display_name)) BETWEEN 1 AND 200),
  username       TEXT NOT NULL CHECK (
                   length(username) BETWEEN 1 AND 64
                   AND username NOT GLOB '*[^a-z0-9._-]*'
                 ),
  role           TEXT NOT NULL CHECK (role IN ('OWNER', 'STAFF')),
  password_hash  TEXT NOT NULL CHECK (length(password_hash) BETWEEN 1 AND 500),
  is_active      INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

CREATE UNIQUE INDEX users_username ON users (username);

ALTER TABLE audit_logs ADD COLUMN actor_name TEXT
  CHECK (actor_name IS NULL OR length(trim(actor_name)) BETWEEN 1 AND 200);
