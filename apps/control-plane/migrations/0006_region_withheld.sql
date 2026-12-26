-- What a region serves for an app, and a newer release held back from it.
-- serving_release is the last release the directory published for the placement.
-- held_release is a newer one the region does not support yet, with held_reasons (a JSON list of sentences) and held_at, when it was first held.
-- A placement with none of them set has published nothing.
ALTER TABLE fleet_app_placements ADD COLUMN serving_release TEXT;
ALTER TABLE fleet_app_placements ADD COLUMN held_release TEXT;
ALTER TABLE fleet_app_placements ADD COLUMN held_reasons TEXT;
ALTER TABLE fleet_app_placements ADD COLUMN held_at TEXT;
