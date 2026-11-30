-- Reference lists that reports cite: equipment and its calibration, NDE
-- consumables and batches, work instructions and revisions, inspector certifications.
-- One table; the fields of each kind are defined in src/reference.js.
CREATE TABLE reference_items (
  id          bigserial PRIMARY KEY,
  kind        text NOT NULL CHECK (kind IN ('equipment', 'consumable', 'instruction', 'certification')),
  data        jsonb NOT NULL,
  active      boolean NOT NULL DEFAULT true,
  created_by  bigint REFERENCES users(id),
  updated_by  bigint REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reference_items_kind ON reference_items (kind) WHERE active;

-- A starting list, taken from the lab's own November 2026 reports. Each line says
-- which report it was seen on so it can be checked and completed.
INSERT INTO reference_items (kind, data) VALUES
  ('equipment', '{"name":"Rockwell hardness tester","model":"Future-Tech FR-1E","serial":"FRT10109","department":"Metallurgical","notes":"Seen on report 26-1120-08. Add the calibration due date."}'),
  ('equipment', '{"name":"Bend test machine","model":"Satec HVP Retrofit","serial":"120HVP-1089","department":"Mechanical","notes":"Seen on report 26-1123-03. Add the calibration due date."}'),
  ('equipment', '{"name":"Impact tester, 300 ft-lb","model":"SATEC SI-1K3","serial":"1440","department":"Mechanical","notes":"Seen on report 26-1117-04. Add the calibration due date."}'),
  ('equipment', '{"name":"Thermometer","model":"Extech","serial":"240308541","department":"Mechanical","notes":"Seen on report 26-1117-04. Confirm what this instrument is and its calibration due date."}'),
  ('equipment', '{"name":"Dial indicator","model":"Starrett","serial":"08025","department":"Mechanical","notes":"Seen on report 26-1117-04. Add the calibration due date."}'),
  ('equipment', '{"name":"Ambient light meter","model":"","serial":"1967067","department":"NDE","calibrationDue":"2027-04-30","notes":"Seen on report 26-1124-07, which shows calibration due 04/2027. Confirm the exact day."}'),
  ('consumable', '{"type":"Penetrant","name":"SKL-WP2","batch":"25G01C","notes":"Seen on report 26-1124-07."}'),
  ('consumable', '{"type":"Developer","name":"SKD-52","batch":"25L13C","notes":"Seen on report 26-1124-07."}'),
  ('instruction', '{"code":"Mechanical 112","revision":"0","title":"Guided bend test","department":"Mechanical","notes":"Seen on report 26-1123-03."}'),
  ('instruction', '{"code":"Mechanical 107","revision":"0","title":"Charpy impact test","department":"Mechanical","notes":"Seen on report 26-1117-04."}'),
  ('instruction', '{"code":"LP 201","revision":"H","title":"Liquid penetrant examination","department":"NDE","notes":"Seen on report 26-1124-07."}'),
  ('certification', '{"person":"Eric Wynn","method":"LP","level":"II","expiresOn":"2028-08-31","notes":"Report 26-1124-07 shows Level II, expiration 8/2028. Confirm the exact day and add his other methods."}');
