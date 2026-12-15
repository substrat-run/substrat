CREATE TABLE fleet_region_credentials (
  region_id TEXT PRIMARY KEY NOT NULL REFERENCES fleet_regions(id),
  key_version INTEGER NOT NULL CHECK (key_version > 0),
  wrapped_key TEXT NOT NULL,
  ciphertext TEXT NOT NULL
);
