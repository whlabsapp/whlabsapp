-- Foundation: people, tablets and the audit trail.

CREATE TABLE users (
  id                      bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  display_name            text NOT NULL,
  -- 'google' = signs in with a whlabs.com Google account
  -- 'local'  = account created inside this app (no email needed)
  auth_type               text NOT NULL CHECK (auth_type IN ('google', 'local')),
  email                   text,
  username                text,
  roles                   text[] NOT NULL DEFAULT '{}'
                            CHECK (roles <@ ARRAY['admin', 'office', 'signatory', 'tech']::text[]),
  department              text,
  active                  boolean NOT NULL DEFAULT true,

  password_hash           text,
  must_change_password    boolean NOT NULL DEFAULT false,
  failed_password_count   integer NOT NULL DEFAULT 0,
  password_locked_until   timestamptz,

  -- A PIN only works on an enrolled tablet.
  pin_hash                text,
  must_change_pin         boolean NOT NULL DEFAULT false,
  failed_pin_count        integer NOT NULL DEFAULT 0,
  pin_locked_until        timestamptz,

  -- Bumped to sign the person out everywhere (reset, deactivate).
  session_version         integer NOT NULL DEFAULT 1,

  created_by              bigint REFERENCES users (id),
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  last_login_at           timestamptz,

  CHECK ((auth_type = 'google' AND email IS NOT NULL)
      OR (auth_type = 'local' AND username IS NOT NULL))
);

CREATE UNIQUE INDEX users_email_key ON users (lower(email)) WHERE email IS NOT NULL;
CREATE UNIQUE INDEX users_username_key ON users (lower(username)) WHERE username IS NOT NULL;

CREATE TABLE devices (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name          text NOT NULL,
  -- Only a hash of the tablet's token is stored.
  token_hash    text NOT NULL UNIQUE,
  enrolled_by   bigint NOT NULL REFERENCES users (id),
  enrolled_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz,
  revoked_at    timestamptz,
  revoked_by    bigint REFERENCES users (id)
);

CREATE TABLE audit_log (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at          timestamptz NOT NULL DEFAULT now(),
  user_id     bigint REFERENCES users (id),
  device_id   bigint REFERENCES devices (id),
  action      text NOT NULL,
  entity      text,
  entity_id   text,
  detail      jsonb,
  ip          text
);

CREATE INDEX audit_log_at_idx ON audit_log (at DESC);
CREATE INDEX audit_log_entity_idx ON audit_log (entity, entity_id);
