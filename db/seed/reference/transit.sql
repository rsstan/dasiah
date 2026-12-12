-- Reference data for transit. Idempotent; run as app_admin after migrations.
-- walk_radius_m: how far people walk to a stop of the mode (metro and rail 1 000 m, tram 700 m,
-- bus, trolleybus and the rest 500 m); see docs/05-algorithms.md section 3.
INSERT INTO transit.route_types (route_type_id, code, name, walk_radius_m) VALUES
  (0, 'tram', 'Tram, light rail', 700), (1, 'metro', 'Metro', 1000), (2, 'rail', 'Rail', 1000),
  (3, 'bus', 'Bus', 500), (4, 'ferry', 'Ferry', 500), (5, 'cable_tram', 'Cable tram', 700),
  (6, 'aerial_lift', 'Aerial lift', 500), (7, 'funicular', 'Funicular', 500),
  (11, 'trolleybus', 'Trolleybus', 500), (12, 'monorail', 'Monorail', 1000)
ON CONFLICT (route_type_id) DO UPDATE SET code = EXCLUDED.code, name = EXCLUDED.name,
  walk_radius_m = EXCLUDED.walk_radius_m;

-- Extended route types (Google Transit extension, used e.g. by the Vilnius feed: 800 trolleybus).
INSERT INTO transit.route_types (route_type_id, code, name, walk_radius_m) VALUES
  (100, 'railway_service', 'Railway service', 1000), (101, 'high_speed_rail', 'High speed rail', 1000),
  (102, 'long_distance_train', 'Long distance train', 1000), (103, 'inter_regional_rail', 'Inter-regional rail', 1000),
  (106, 'regional_rail', 'Regional rail', 1000), (109, 'suburban_railway', 'Suburban railway', 1000),
  (200, 'coach_service', 'Coach service', 500), (400, 'urban_railway', 'Urban railway', 1000),
  (401, 'metro_service', 'Metro service', 1000), (402, 'underground_service', 'Underground service', 1000),
  (700, 'bus_service', 'Bus service', 500), (701, 'regional_bus', 'Regional bus', 500),
  (702, 'express_bus', 'Express bus', 500), (704, 'local_bus', 'Local bus', 500),
  (712, 'school_bus', 'School bus', 500), (715, 'demand_responsive_bus', 'Demand and response bus', 500),
  (800, 'trolleybus_service', 'Trolleybus service', 500), (900, 'tram_service', 'Tram service', 700),
  (1000, 'water_transport', 'Water transport', 500), (1300, 'aerial_lift_service', 'Aerial lift service', 500),
  (1400, 'funicular_service', 'Funicular service', 500), (1700, 'miscellaneous', 'Miscellaneous service', 500)
ON CONFLICT (route_type_id) DO UPDATE SET code = EXCLUDED.code, name = EXCLUDED.name,
  walk_radius_m = EXCLUDED.walk_radius_m;

-- Only Warsaw is preset; other cities are added by an admin (POST /admin/cities, boundary from
-- OpenStreetMap). The bounds are a rough rectangle around the city limits, replaced by the
-- administrative boundary when the grid is generated (pnpm transit:grid --city waw).
INSERT INTO transit.cities (city_id, code, name, country_code, timezone, h3_resolution, bounds) VALUES
  (1, 'waw', 'Warsaw', 'PL', 'Europe/Warsaw', 10, ST_Multi(ST_MakeEnvelope(20.85, 52.10, 21.28, 52.37, 4326)))
ON CONFLICT (city_id) DO UPDATE SET code = EXCLUDED.code, name = EXCLUDED.name,
  country_code = EXCLUDED.country_code, timezone = EXCLUDED.timezone;

-- Checked 2026-11-15 against the Mobility Database catalog (https://mobilitydatabase.org).
--   waw: mdb-2092, unofficial build by mkuran.pl from the ZTM Warszawa timetable, CC0 1.0;
--        includes suburban lines of ZTM. Mirror: https://files.mobilitydatabase.org/mdb-2092/latest.zip
INSERT INTO transit.feed_sources (feed_source_id, city_id, code, name, url, license) VALUES
  (1, 1, 'waw_ztm', 'ZTM Warszawa (mkuran.pl build)', 'https://mkuran.pl/gtfs/warsaw.zip',
   'CC0 1.0 (Mobility Database mdb-2092; built by mkuran.pl from ZTM Warszawa data)')
ON CONFLICT (feed_source_id) DO UPDATE SET name = EXCLUDED.name, url = EXCLUDED.url, license = EXCLUDED.license;
