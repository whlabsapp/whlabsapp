-- Documents kept with a job: the customer's request, shipping papers, the scanned
-- traveler with handwritten readings, reports, the preliminary invoice.
CREATE TABLE job_files (
  id            bigserial PRIMARY KEY,
  job_id        bigint NOT NULL REFERENCES jobs(id),
  kind          text NOT NULL CHECK (kind IN ('request', 'shipping', 'lab_scan', 'report', 'invoice', 'other')),
  name          text NOT NULL,
  content_type  text NOT NULL,
  size_bytes    bigint NOT NULL,
  storage_key   text NOT NULL UNIQUE,
  uploaded_by   bigint NOT NULL REFERENCES users(id),
  device_id     bigint REFERENCES devices(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  removed_at    timestamptz,
  removed_by    bigint REFERENCES users(id)
);
CREATE INDEX job_files_job ON job_files (job_id) WHERE removed_at IS NULL;
