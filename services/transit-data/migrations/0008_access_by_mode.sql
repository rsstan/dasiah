-- Up Migration
-- Access stops of a cell by mode (docs/05-algorithms.md section 3, decision 2026-12-07). Before,
-- every cell kept only its 5 nearest stops: at a hub with dozens of stop poles (Dworzec Centralny)
-- these were a few night bus poles and one platform, so the metro, the day lines and the trams a
-- few hundred metres away were invisible and hubs looked hard to reach. Now a cell keeps every
-- stop within the walking radius of the fastest mode that serves it (people walk further to the
-- metro or a train than to a bus) and, as before, its 5 nearest stops within 1.5 km, so sparse
-- areas keep their access. The radius is reference data per route type.
ALTER TABLE transit.route_types
  ADD COLUMN walk_radius_m smallint NOT NULL DEFAULT 500,
  ADD CONSTRAINT route_types_walk_radius CHECK (walk_radius_m BETWEEN 100 AND 1500);
COMMENT ON COLUMN transit.route_types.walk_radius_m IS
  'Walking distance (metres, straight line) within which a stop served by this mode counts as an access stop of a cell.';

UPDATE transit.route_types SET walk_radius_m = CASE
    WHEN route_type_id IN (1, 2, 12, 100, 101, 102, 103, 106, 109, 400, 401, 402) THEN 1000  -- metro, rail
    WHEN route_type_id IN (0, 5, 900) THEN 700                                              -- tram
    ELSE 500 END;                                                                           -- bus, trolleybus, other

CREATE OR REPLACE PROCEDURE transit.rebuild_hex_stop_access(p_fv integer, p_max_m integer DEFAULT 1500, p_k integer DEFAULT 5)
LANGUAGE sql AS $$
  DELETE FROM transit.hex_stop_access WHERE feed_version_id = p_fv;
  -- The radius of a stop: the largest one among the modes of the routes that serve it.
  WITH stop_radius AS MATERIALIZED (
    SELECT st.stop_id, max(rt.walk_radius_m) AS radius_m
      FROM transit.stop_times st
      JOIN transit.trips t ON t.feed_version_id = st.feed_version_id AND t.trip_id = st.trip_id
      JOIN transit.routes ro ON ro.feed_version_id = t.feed_version_id AND ro.route_id = t.route_id
      JOIN transit.route_types rt ON rt.route_type_id = ro.route_type_id
     WHERE st.feed_version_id = p_fv
     GROUP BY st.stop_id
  ),
  cells AS (
    SELECT h.h3_index, h.centroid
      FROM transit.feed_versions v
      JOIN transit.feed_sources fs USING (feed_source_id)
      JOIN transit.hex_cells h ON h.city_id = fs.city_id
     WHERE v.feed_version_id = p_fv
  ),
  by_mode AS (
    SELECT c.h3_index, s.stop_id, ST_Distance(s.geom, c.centroid) AS dist_m
      FROM cells c
      JOIN transit.stops s
        ON s.feed_version_id = p_fv
       AND ST_DWithin(s.geom, c.centroid, (SELECT max(walk_radius_m) FROM transit.route_types))
      JOIN stop_radius sr ON sr.stop_id = s.stop_id
     WHERE ST_Distance(s.geom, c.centroid) <= sr.radius_m
  ),
  nearest AS (
    SELECT c.h3_index, n.stop_id, n.dist_m
      FROM cells c
      CROSS JOIN LATERAL (
        SELECT s.stop_id, ST_Distance(s.geom, c.centroid) AS dist_m
          FROM transit.stops s
         WHERE s.feed_version_id = p_fv AND ST_DWithin(s.geom, c.centroid, p_max_m)
         ORDER BY s.geom <-> c.centroid
         LIMIT p_k) n
  )
  INSERT INTO transit.hex_stop_access (feed_version_id, h3_index, stop_id, walk_s)
  SELECT p_fv, h3_index, stop_id, transit.walk_seconds(min(dist_m))
    FROM (SELECT * FROM by_mode UNION ALL SELECT * FROM nearest) a
   GROUP BY h3_index, stop_id;
$$;
COMMENT ON PROCEDURE transit.rebuild_hex_stop_access(integer, integer, integer) IS
  'For every cell of the feed''s city: every stop within the walking radius of its fastest mode (route_types.walk_radius_m) and the p_k nearest stops within p_max_m metres, with walking time.';
COMMENT ON TABLE transit.hex_stop_access IS
  'Mart: access stops of every cell (within the walking radius of their mode, plus the nearest ones) with walking time. Recomputed for each feed version.';
COMMENT ON COLUMN transit.hex_stop_access.stop_id IS 'An access stop of the cell: within the walking radius of its mode or one of the nearest.';

-- The access stops of the loaded feeds follow the new rule at once.
DO $$
DECLARE fv integer;
BEGIN
  FOR fv IN SELECT feed_version_id FROM transit.feed_versions WHERE status IN ('validated', 'active') LOOP
    CALL transit.rebuild_hex_stop_access(fv);
  END LOOP;
END $$;

-- Down Migration
CREATE OR REPLACE PROCEDURE transit.rebuild_hex_stop_access(p_fv integer, p_max_m integer DEFAULT 1500, p_k integer DEFAULT 5)
LANGUAGE sql AS $$
  DELETE FROM transit.hex_stop_access WHERE feed_version_id = p_fv;
  INSERT INTO transit.hex_stop_access (feed_version_id, h3_index, stop_id, walk_s)
  SELECT p_fv, h.h3_index, n.stop_id, transit.walk_seconds(n.dist_m)
  FROM transit.feed_versions v
  JOIN transit.feed_sources fs USING (feed_source_id)
  JOIN transit.hex_cells h ON h.city_id = fs.city_id
  CROSS JOIN LATERAL (
    SELECT s.stop_id, ST_Distance(s.geom, h.centroid) AS dist_m
    FROM transit.stops s
    WHERE s.feed_version_id = p_fv AND ST_DWithin(s.geom, h.centroid, p_max_m)
    ORDER BY s.geom <-> h.centroid
    LIMIT p_k
  ) n
  WHERE v.feed_version_id = p_fv;
$$;
COMMENT ON PROCEDURE transit.rebuild_hex_stop_access(integer, integer, integer) IS NULL;
COMMENT ON TABLE transit.hex_stop_access IS 'Mart: nearest stops of every cell with walking time. Recomputed for each feed version.';
COMMENT ON COLUMN transit.hex_stop_access.stop_id IS 'One of the nearest stops of the cell.';
DO $$
DECLARE fv integer;
BEGIN
  FOR fv IN SELECT feed_version_id FROM transit.feed_versions WHERE status IN ('validated', 'active') LOOP
    CALL transit.rebuild_hex_stop_access(fv);
  END LOOP;
END $$;
ALTER TABLE transit.route_types DROP COLUMN walk_radius_m;
