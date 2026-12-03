-- Signing reports in the app. A report is signed by the tester (when its form has a
-- "Tested by" line) and then by a signatory. Each signature is the picture that
-- person drew at the time, kept with who signed, when, and the name line printed.
ALTER TABLE users ADD COLUMN signature bytea, ADD COLUMN signature_title text NOT NULL DEFAULT '';
ALTER TABLE reports
  ADD COLUMN status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'tested', 'signed')),
  ADD COLUMN revision integer NOT NULL DEFAULT 0,
  ADD COLUMN signed_file_id bigint REFERENCES job_files(id);
CREATE TABLE report_signatures (
  id         bigserial PRIMARY KEY,
  report_id  bigint NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  revision   integer NOT NULL,
  role       text NOT NULL CHECK (role IN ('tester', 'signatory')),
  user_id    bigint NOT NULL REFERENCES users(id),
  name_line  text NOT NULL,
  image      bytea NOT NULL,
  device_id  bigint REFERENCES devices(id),
  signed_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (report_id, revision, role)
);
