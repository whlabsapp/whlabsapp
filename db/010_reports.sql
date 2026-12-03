-- Test reports: results entered against a job and drafted in the lab's own Word layout.
CREATE TABLE reports (
  id          bigserial PRIMARY KEY,
  job_id      bigint NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  template    text NOT NULL,                       -- key in src/reports.js
  data        jsonb NOT NULL DEFAULT '{}'::jsonb,   -- header values and result rows
  created_by  bigint REFERENCES users(id),
  updated_by  bigint REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz
);
CREATE INDEX reports_job ON reports (job_id) WHERE deleted_at IS NULL;
