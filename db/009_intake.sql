-- Intake: a customer's request (files and pasted text) read by the AI into
-- proposed jobs that staff review before anything is created.
CREATE TABLE intakes (
  id          bigserial PRIMARY KEY,
  status      text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'read', 'failed', 'used', 'dismissed')),
  note        text NOT NULL DEFAULT '',          -- pasted email text or the office's own notes
  result      jsonb,                             -- what the AI proposed
  usage       jsonb,                             -- model, tokens and estimated cost of the read
  error       text,
  created     jsonb NOT NULL DEFAULT '{}'::jsonb, -- proposal number -> ids of the jobs created from it
  created_by  bigint NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE intake_files (
  id            bigserial PRIMARY KEY,
  intake_id     bigint NOT NULL REFERENCES intakes(id) ON DELETE CASCADE,
  name          text NOT NULL,
  content_type  text NOT NULL,
  size_bytes    bigint NOT NULL,
  storage_key   text NOT NULL,
  read_as       text,          -- 'text', 'pdf', 'image' or 'skip', filled in when read
  detail        text
);
-- The same stored request document may now be attached to several jobs (one per coupon).
ALTER TABLE job_files DROP CONSTRAINT job_files_storage_key_key;
