CREATE TABLE fleet_regions (
  id TEXT PRIMARY KEY NOT NULL,
  provider TEXT NOT NULL,
  zone TEXT NOT NULL,
  bucket TEXT NOT NULL,
  bucket_region TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  base_domain TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'registered',
  bucket_key_ref TEXT NOT NULL UNIQUE,
  platform_secret_ref TEXT NOT NULL UNIQUE,
  added_by TEXT NOT NULL,
  added_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (endpoint, bucket)
);

CREATE TABLE fleet_region_nodes (
  region_id TEXT NOT NULL REFERENCES fleet_regions(id),
  node_id TEXT NOT NULL,
  PRIMARY KEY (region_id, node_id)
);

CREATE TABLE fleet_tenant_regions (
  tenant_id TEXT PRIMARY KEY NOT NULL,
  region_id TEXT NOT NULL REFERENCES fleet_regions(id),
  added_by TEXT NOT NULL,
  added_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE fleet_app_placements (
  tenant_id TEXT NOT NULL REFERENCES fleet_tenant_regions(tenant_id),
  vertical_slug TEXT NOT NULL,
  added_by TEXT NOT NULL,
  added_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (tenant_id, vertical_slug)
);
