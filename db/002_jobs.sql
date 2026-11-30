-- Traveler core: customers, jobs, what was requested, and where each job stands.

CREATE TABLE settings (
  key         text PRIMARY KEY,
  value       jsonb NOT NULL,
  updated_by  bigint REFERENCES users (id),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Number sequences. One row per sequence; bumped inside the job's own transaction
-- so two jobs can never receive the same number.
CREATE TABLE counters (
  key    text PRIMARY KEY,
  value  bigint NOT NULL
);

CREATE TABLE customers (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX customers_name_key ON customers (lower(name));

CREATE TABLE jobs (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  lab_number          text NOT NULL UNIQUE,
  report_number       text NOT NULL UNIQUE,
  -- Created before go-live; numbered from a separate practice sequence.
  is_test             boolean NOT NULL DEFAULT false,
  job_type            text NOT NULL CHECK (job_type IN ('process', 'welding')),

  customer_id         bigint NOT NULL REFERENCES customers (id),
  customer_rep        text NOT NULL DEFAULT '',
  customer_email      text NOT NULL DEFAULT '',
  customer_phone      text NOT NULL DEFAULT '',
  po_number           text NOT NULL DEFAULT '',
  tag_number          text NOT NULL DEFAULT '',
  material_description text NOT NULL,

  received_on         date NOT NULL,
  due_on              date,

  rush                boolean NOT NULL DEFAULT false,
  prioritize          boolean NOT NULL DEFAULT false,
  witness             boolean NOT NULL DEFAULT false,
  failure_analysis    boolean NOT NULL DEFAULT false,
  nuclear             boolean NOT NULL DEFAULT false,
  overtime            boolean NOT NULL DEFAULT false,
  litigation          boolean NOT NULL DEFAULT false,
  asme                boolean NOT NULL DEFAULT false,
  asme_serial         text NOT NULL DEFAULT '',

  test_supervisor     text NOT NULL DEFAULT '',
  sample_letter       text NOT NULL DEFAULT '',
  remarks             text NOT NULL DEFAULT '',
  reviewed            text NOT NULL DEFAULT '',
  outside_services    text NOT NULL DEFAULT '',
  billed              text NOT NULL DEFAULT '',

  -- Links kept for jobs brought over from the spreadsheet.
  legacy_traveler_url text,
  legacy_folder_url   text,

  archived_at         timestamptz,
  archived_by         bigint REFERENCES users (id),
  created_by          bigint NOT NULL REFERENCES users (id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX jobs_open_idx ON jobs (due_on) WHERE archived_at IS NULL;
CREATE INDEX jobs_archived_idx ON jobs (archived_at DESC) WHERE archived_at IS NOT NULL;
CREATE INDEX jobs_customer_idx ON jobs (customer_id);

-- One row per department that has work on the job.
CREATE TABLE job_departments (
  job_id      bigint NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
  department  text NOT NULL CHECK (department IN ('NDE', 'Metallurgical', 'Mechanical', 'Chemical', 'Welding')),
  status      text NOT NULL CHECK (status IN ('TO-DO', 'IN PROGRESS', 'COMPLETE', 'ADDITIONAL TEST', 'N/A')),
  updated_by  bigint REFERENCES users (id),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (job_id, department)
);
CREATE INDEX job_departments_queue_idx ON job_departments (department, status);

-- What the customer asked for. Results are recorded against these later.
CREATE TABLE job_tests (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job_id      bigint NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
  department  text NOT NULL CHECK (department IN ('NDE', 'Metallurgical', 'Mechanical', 'Chemical', 'Welding')),
  category    text NOT NULL,
  test        text NOT NULL,
  stage       text NOT NULL DEFAULT '',
  quantity    text NOT NULL DEFAULT '',
  spec        text NOT NULL DEFAULT '',
  details     text NOT NULL DEFAULT '',
  position    integer NOT NULL DEFAULT 0,
  created_by  bigint REFERENCES users (id),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX job_tests_job_idx ON job_tests (job_id, position);

-- Welding jobs: the ordered steps of the traveler.
CREATE TABLE job_operations (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job_id        bigint NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
  seq           integer NOT NULL,
  description   text NOT NULL,
  document_ref  text NOT NULL DEFAULT '',
  completed_at  timestamptz,
  completed_by  bigint REFERENCES users (id),
  UNIQUE (job_id, seq)
);

CREATE TABLE job_notes (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job_id      bigint NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
  user_id     bigint NOT NULL REFERENCES users (id),
  device_id   bigint REFERENCES devices (id),
  body        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX job_notes_job_idx ON job_notes (job_id, created_at);
