-- The tests asked for on a job are now kept exactly as the lab's traveler lays
-- them out (see src/catalog.js), so the printed traveler can match it cell for cell.
ALTER TABLE jobs ADD COLUMN form jsonb NOT NULL DEFAULT '{}'::jsonb;

-- Carry over what practice jobs already had, where it maps cleanly.
UPDATE jobs j SET form = x.form FROM (
  SELECT job_id, jsonb_object_agg(k, v) AS form FROM (
    SELECT job_id, 'nde.' || CASE WHEN stage = 'After PWHT' THEN 'after' ELSE 'before' END || '.' || test AS k, 'true'::jsonb AS v FROM job_tests WHERE category = 'NDE'
    UNION SELECT job_id, 'nde.' || CASE WHEN stage = 'After PWHT' THEN 'after' ELSE 'before' END || '.spec', to_jsonb(max(spec)) FROM job_tests WHERE category = 'NDE' AND spec <> '' GROUP BY 1, 2
    UNION SELECT job_id, 'bends.' || lower(test), to_jsonb(COALESCE(NULLIF(quantity, ''), '1')) FROM job_tests WHERE category = 'Bends'
    UNION SELECT job_id, 'bends.spec', to_jsonb(max(spec)) FROM job_tests WHERE category = 'Bends' AND spec <> '' GROUP BY 1
    UNION SELECT job_id, 'hardness.' || test, 'true'::jsonb FROM job_tests WHERE category = 'Hardness'
    UNION SELECT job_id, 'hardness.spec', to_jsonb(max(spec)) FROM job_tests WHERE category = 'Hardness' AND spec <> '' GROUP BY 1
    UNION SELECT job_id, 'tensile.1.' || replace(test, '.', ''), 'true'::jsonb FROM job_tests WHERE category = 'Tensile' AND test <> 'Other'
    UNION SELECT job_id, 'tensile.1.spec', to_jsonb(max(spec)) FROM job_tests WHERE category = 'Tensile' AND spec <> '' GROUP BY 1
    UNION SELECT job_id, 'chem.' || CASE WHEN test = 'Weld metal' THEN 'weld' ELSE 'base' END || '.C', 'true'::jsonb FROM job_tests WHERE category = 'Chemistry'
    UNION SELECT job_id, 'cvn.sets', to_jsonb(COALESCE(NULLIF(quantity, ''), '1')) FROM job_tests WHERE category = 'CVN impacts'
  ) t GROUP BY job_id
) x WHERE x.job_id = j.id;
