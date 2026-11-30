-- Material identification on ASME welding jobs (page 2 of the welding traveler):
-- a list of {item, heatNumber, manufacturer, thickness, bore, rf}.
ALTER TABLE jobs ADD COLUMN materials jsonb NOT NULL DEFAULT '[]'::jsonb;
