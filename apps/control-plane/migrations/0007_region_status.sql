-- What each region last said about itself, and when it last accepted a directory. Additive: one new table, no existing row touched.
-- build is the region's answer to a health probe as JSON (what its build runs and which nodes hold it back), answered_at when it came.
-- accepted_pass_at is the last time the region answered 204 to a directory. A region that has never answered has no row.
CREATE TABLE fleet_region_status (
  region_id TEXT PRIMARY KEY NOT NULL REFERENCES fleet_regions(id),
  build TEXT,
  answered_at TEXT,
  accepted_pass_at TEXT
);
