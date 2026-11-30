-- Jobs mirrored from the lab's DASHBOARD spreadsheet until cutover.
ALTER TABLE jobs ADD COLUMN source text NOT NULL DEFAULT 'app' CHECK (source IN ('app', 'sheet'));
ALTER TABLE jobs ADD COLUMN sheet_key text;          -- which spreadsheet row this job mirrors
ALTER TABLE jobs ADD COLUMN sheet_notes text NOT NULL DEFAULT '';
ALTER TABLE jobs ADD COLUMN sheet_synced_at timestamptz;
CREATE UNIQUE INDEX jobs_sheet_key ON jobs (sheet_key) WHERE sheet_key IS NOT NULL;

-- The spreadsheet has repeated lab and report numbers and welding jobs with no
-- report number, so the "never the same number twice" rule now applies to jobs
-- this app numbers itself; mirrored rows are taken as they are.
ALTER TABLE jobs DROP CONSTRAINT jobs_lab_number_key;
ALTER TABLE jobs DROP CONSTRAINT jobs_report_number_key;
CREATE UNIQUE INDEX jobs_lab_number_app ON jobs (lab_number) WHERE source = 'app';
CREATE UNIQUE INDEX jobs_report_number_app ON jobs (report_number) WHERE source = 'app';
CREATE INDEX jobs_lab_number ON jobs (lab_number);

ALTER TABLE jobs ALTER COLUMN created_by DROP NOT NULL;   -- mirrored jobs were not created by an app user
