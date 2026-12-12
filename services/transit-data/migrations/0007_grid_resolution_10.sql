-- Up Migration
-- Maps are computed on a finer grid (docs/plan.md B.5b, decision 2026-12-07): H3 resolution 10,
-- edge about 76 m, about 0.015 km² per cell (Warsaw: about 37 000 cells instead of 5 333). The
-- default for new cities and every existing city; their cells are rebuilt from the stored boundary
-- on the next start of db-init (infra/compose/init.sh compares the cells with the resolution).
ALTER TABLE transit.cities ALTER COLUMN h3_resolution SET DEFAULT 10;
UPDATE transit.cities SET h3_resolution = 10 WHERE h3_resolution <> 10;
COMMENT ON COLUMN transit.cities.h3_resolution IS 'H3 resolution of the destination grid (10 = edge about 76 m, about 0.015 km2 per cell).';

-- Down Migration
ALTER TABLE transit.cities ALTER COLUMN h3_resolution SET DEFAULT 9;
UPDATE transit.cities SET h3_resolution = 9 WHERE h3_resolution = 10;
COMMENT ON COLUMN transit.cities.h3_resolution IS 'H3 resolution of the destination grid (9 = about 0.1 km2 per cell).';
