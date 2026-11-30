-- Matches the lab's existing sheet: the traveler has one "Overtime/Rush" box,
-- and each testing job gets a rotating letter (called "Letter" on the dashboard).
UPDATE jobs SET rush = true WHERE overtime AND NOT rush;
ALTER TABLE jobs DROP COLUMN overtime;
ALTER TABLE jobs RENAME COLUMN sample_letter TO letter;
