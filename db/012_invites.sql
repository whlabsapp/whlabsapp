-- Invitations: an email telling a person they have been added and how to sign in.
ALTER TABLE users ADD COLUMN invited_at timestamptz, ADD COLUMN invite_count integer NOT NULL DEFAULT 0;
