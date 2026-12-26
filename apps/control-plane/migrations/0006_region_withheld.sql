-- What a region serves for each scope of a placed app, and a newer release held back from it. Additive: two new tables, no existing row touched.
-- serving_release is the last release the region answered 204 for. held_release is the scope's current release when the region does not support it yet,
-- with held_reasons (a JSON list of sentences) and held_at, when it was first held.
CREATE TABLE fleet_region_releases (
  tenant_id TEXT NOT NULL,
  vertical_slug TEXT NOT NULL,
  scope_id TEXT NOT NULL,
  serving_release TEXT,
  held_release TEXT,
  held_reasons TEXT,
  held_at TEXT,
  PRIMARY KEY (tenant_id, vertical_slug, scope_id)
);
-- A placement that existed before this table has been serving whatever its route held. One row per such placement marks that the first pass adopts the
-- release each of its scopes routes to as already serving, so no name goes away. A placement made after this has no row and is judged from its first release.
CREATE TABLE fleet_region_adopt (
  tenant_id TEXT NOT NULL,
  vertical_slug TEXT NOT NULL,
  PRIMARY KEY (tenant_id, vertical_slug)
);
INSERT INTO fleet_region_adopt (tenant_id, vertical_slug) SELECT tenant_id, vertical_slug FROM fleet_app_placements;
