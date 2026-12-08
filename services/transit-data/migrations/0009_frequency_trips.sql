-- Up Migration
-- Frequency-based trips (decision 2026-12-08). The Warsaw feed gives the metro (M1, M2) only in
-- frequencies.txt ("09:17 to 21:12 every 330 s"); its trips in trips.txt are templates with
-- stop times from 00:00. The import ignored frequencies.txt, so the metro ran only from 00:00 to
-- 00:39 and maps went by bus and tram in the daytime. Now the file is staged and promote_feed
-- expands it into real trips (docs/05-algorithms.md section 1).
CREATE UNLOGGED TABLE transit_staging.frequencies (
  feed_version_id integer NOT NULL,
  trip_id         text,
  start_time      text,
  end_time        text,
  headway_secs    text,
  exact_times     text
);
CREATE INDEX ON transit_staging.frequencies (feed_version_id);
COMMENT ON TABLE  transit_staging.frequencies IS 'Staging: frequencies.txt as loaded by COPY.';
COMMENT ON COLUMN transit_staging.frequencies.feed_version_id IS 'Feed version being imported.';
COMMENT ON COLUMN transit_staging.frequencies.trip_id IS 'GTFS trip_id of the template trip.';
COMMENT ON COLUMN transit_staging.frequencies.start_time IS 'First departure of the period (HH:MM:SS, may exceed 24:00:00).';
COMMENT ON COLUMN transit_staging.frequencies.end_time IS 'End of the period; no departure at or after it.';
COMMENT ON COLUMN transit_staging.frequencies.headway_secs IS 'Seconds between departures.';
COMMENT ON COLUMN transit_staging.frequencies.exact_times IS 'GTFS exact_times (0 or empty: about every headway_secs; 1: exactly). Expanded the same way.';

CREATE OR REPLACE FUNCTION transit.analyze_feed_tables() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = transit, public, pg_temp AS $$
BEGIN
  ANALYZE transit_staging.agency, transit_staging.routes, transit_staging.stops, transit_staging.trips,
          transit_staging.stop_times, transit_staging.calendar, transit_staging.calendar_dates,
          transit_staging.frequencies;
  ANALYZE transit.agencies, transit.routes, transit.stops, transit.services, transit.service_dates,
          transit.trips, transit.stop_times, transit.transfers, transit.hex_stop_access;
END $$;

CREATE OR REPLACE PROCEDURE transit.promote_feed(p_fv integer)
LANGUAGE plpgsql AS $$
DECLARE v_orphans bigint;
BEGIN
  PERFORM 1 FROM transit.feed_versions WHERE feed_version_id = p_fv AND status = 'staged' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'feed version % is not in status staged', p_fv;
  END IF;

  -- Statistics of the freshly COPYed staging rows (and of the core tables before they grow).
  PERFORM transit.analyze_feed_tables();

  INSERT INTO transit.agencies (feed_version_id, agency_id, gtfs_id, name)
  SELECT p_fv, row_number() OVER (ORDER BY agency_id), coalesce(nullif(btrim(agency_id), ''), 'default'), btrim(agency_name)
  FROM transit_staging.agency WHERE feed_version_id = p_fv;

  INSERT INTO transit.routes (feed_version_id, route_id, agency_id, gtfs_id, short_name, long_name, route_type_id)
  SELECT p_fv, row_number() OVER (ORDER BY r.route_id), a.agency_id, r.route_id,
         nullif(btrim(r.route_short_name), ''), nullif(btrim(r.route_long_name), ''), r.route_type::smallint
  FROM transit_staging.routes r
  JOIN transit.agencies a
    ON a.feed_version_id = p_fv
   AND (a.gtfs_id = btrim(r.agency_id)
        OR (nullif(btrim(r.agency_id), '') IS NULL
            AND (SELECT count(*) FROM transit.agencies WHERE feed_version_id = p_fv) = 1))
  WHERE r.feed_version_id = p_fv;

  -- only boarding locations (location_type empty or 0)
  INSERT INTO transit.stops (feed_version_id, stop_id, gtfs_id, name, geom)
  SELECT p_fv, row_number() OVER (ORDER BY stop_id), stop_id, btrim(stop_name),
         ST_SetSRID(ST_MakePoint(stop_lon::float8, stop_lat::float8), 4326)::geography
  FROM transit_staging.stops
  WHERE feed_version_id = p_fv AND coalesce(nullif(btrim(location_type), ''), '0') = '0';

  INSERT INTO transit.services (feed_version_id, service_id, gtfs_id)
  SELECT p_fv, row_number() OVER (ORDER BY service_id), service_id
  FROM (SELECT service_id FROM transit_staging.calendar WHERE feed_version_id = p_fv
        UNION
        SELECT service_id FROM transit_staging.calendar_dates WHERE feed_version_id = p_fv) s;

  INSERT INTO transit.service_dates (feed_version_id, service_id, service_date)
  SELECT p_fv, s.service_id, d.service_date
  FROM (
    SELECT c.service_id AS gtfs_id, g::date AS service_date
    FROM transit_staging.calendar c
    CROSS JOIN LATERAL generate_series(to_date(c.start_date, 'YYYYMMDD'), to_date(c.end_date, 'YYYYMMDD'), interval '1 day') g
    WHERE c.feed_version_id = p_fv
      AND (ARRAY[c.sunday, c.monday, c.tuesday, c.wednesday, c.thursday, c.friday, c.saturday])[extract(dow FROM g)::int + 1] = '1'
    UNION
    SELECT service_id, to_date(date, 'YYYYMMDD')
    FROM transit_staging.calendar_dates WHERE feed_version_id = p_fv AND exception_type = '1'
    EXCEPT
    SELECT service_id, to_date(date, 'YYYYMMDD')
    FROM transit_staging.calendar_dates WHERE feed_version_id = p_fv AND exception_type = '2'
  ) d
  JOIN transit.services s ON s.feed_version_id = p_fv AND s.gtfs_id = d.gtfs_id;

  INSERT INTO transit.trips (feed_version_id, trip_id, route_id, service_id, gtfs_id, headsign, direction)
  SELECT p_fv, row_number() OVER (ORDER BY t.trip_id), r.route_id, s.service_id, t.trip_id,
         nullif(btrim(t.trip_headsign), ''), nullif(btrim(t.direction_id), '')::smallint
  FROM transit_staging.trips t
  JOIN transit.routes   r ON r.feed_version_id = p_fv AND r.gtfs_id = t.route_id
  JOIN transit.services s ON s.feed_version_id = p_fv AND s.gtfs_id = t.service_id
  WHERE t.feed_version_id = p_fv;

  -- The trips and stops just inserted must be visible to the planner before the largest join.
  PERFORM transit.analyze_feed_tables();

  INSERT INTO transit.stop_times (feed_version_id, trip_id, stop_sequence, stop_id, arrival_s, departure_s)
  SELECT p_fv, t.trip_id, st.stop_sequence::smallint, s.stop_id,
         transit.gtfs_time_to_seconds(coalesce(nullif(btrim(st.arrival_time), ''), st.departure_time)),
         transit.gtfs_time_to_seconds(coalesce(nullif(btrim(st.departure_time), ''), st.arrival_time))
  FROM transit_staging.stop_times st
  JOIN transit.trips t ON t.feed_version_id = p_fv AND t.gtfs_id = st.trip_id
  JOIN transit.stops s ON s.feed_version_id = p_fv AND s.gtfs_id = st.stop_id
  WHERE st.feed_version_id = p_fv;

  -- data quality gates: nothing may be lost silently between staging and core
  SELECT (SELECT count(*) FROM transit_staging.stop_times WHERE feed_version_id = p_fv)
       - (SELECT count(*) FROM transit.stop_times WHERE feed_version_id = p_fv) INTO v_orphans;
  IF v_orphans <> 0 THEN
    RAISE EXCEPTION 'feed version %: % stop_times rows reference unknown trips or stops', p_fv, v_orphans;
  END IF;
  SELECT (SELECT count(*) FROM transit_staging.trips WHERE feed_version_id = p_fv)
       - (SELECT count(*) FROM transit.trips WHERE feed_version_id = p_fv) INTO v_orphans;
  IF v_orphans <> 0 THEN
    RAISE EXCEPTION 'feed version %: % trips reference unknown routes or services', p_fv, v_orphans;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM transit.service_dates WHERE feed_version_id = p_fv) THEN
    RAISE EXCEPTION 'feed version %: no service dates', p_fv;
  END IF;

  -- Frequency-based trips (frequencies.txt; e.g. the Warsaw metro): the trip in trips.txt is a
  -- template whose stop times only give the running times. Each row "start_time to end_time
  -- every headway_secs" becomes real trips departing at start_time + k * headway_secs (before
  -- end_time), with the template's stop times shifted accordingly; the templates are removed.
  -- exact_times = 0 means "about every headway_secs"; a fixed headway is the usual expansion.
  IF EXISTS (SELECT 1 FROM transit_staging.frequencies WHERE feed_version_id = p_fv) THEN
    SELECT count(*) INTO v_orphans
      FROM transit_staging.frequencies f
     WHERE f.feed_version_id = p_fv
       AND (NOT EXISTS (SELECT 1 FROM transit.trips t WHERE t.feed_version_id = p_fv AND t.gtfs_id = f.trip_id)
            OR coalesce(nullif(btrim(f.headway_secs), ''), '0')::int <= 0
            OR transit.gtfs_time_to_seconds(f.end_time) <= transit.gtfs_time_to_seconds(f.start_time));
    IF v_orphans <> 0 THEN
      RAISE EXCEPTION 'feed version %: % frequencies rows reference unknown trips or have no valid headway', p_fv, v_orphans;
    END IF;

    DROP TABLE IF EXISTS pg_temp.expanded_trips;
    CREATE TEMP TABLE expanded_trips ON COMMIT DROP AS
    SELECT t.trip_id AS template_id,
           (SELECT max(trip_id) FROM transit.trips WHERE feed_version_id = p_fv)
             + row_number() OVER (ORDER BY t.gtfs_id, d.departure_s) AS trip_id,
           t.gtfs_id || '@' || d.departure_s AS gtfs_id,
           d.departure_s - f0.first_departure_s AS shift_s
      FROM transit_staging.frequencies f
      JOIN transit.trips t ON t.feed_version_id = p_fv AND t.gtfs_id = f.trip_id
      JOIN (SELECT trip_id, min(departure_s) AS first_departure_s
              FROM transit.stop_times WHERE feed_version_id = p_fv GROUP BY trip_id) f0 ON f0.trip_id = t.trip_id
      CROSS JOIN LATERAL generate_series(transit.gtfs_time_to_seconds(f.start_time),
                                         transit.gtfs_time_to_seconds(f.end_time) - 1,
                                         btrim(f.headway_secs)::int) AS d(departure_s)
     WHERE f.feed_version_id = p_fv;

    INSERT INTO transit.trips (feed_version_id, trip_id, route_id, service_id, gtfs_id, headsign, direction)
    SELECT p_fv, e.trip_id, t.route_id, t.service_id, e.gtfs_id, t.headsign, t.direction
      FROM expanded_trips e
      JOIN transit.trips t ON t.feed_version_id = p_fv AND t.trip_id = e.template_id;

    INSERT INTO transit.stop_times (feed_version_id, trip_id, stop_sequence, stop_id, arrival_s, departure_s)
    SELECT p_fv, e.trip_id, st.stop_sequence, st.stop_id, st.arrival_s + e.shift_s, st.departure_s + e.shift_s
      FROM expanded_trips e
      JOIN transit.stop_times st ON st.feed_version_id = p_fv AND st.trip_id = e.template_id;

    DELETE FROM transit.trips t
     WHERE t.feed_version_id = p_fv
       AND t.trip_id IN (SELECT DISTINCT template_id FROM expanded_trips);  -- their stop_times cascade
  END IF;

  UPDATE transit.feed_versions v
     SET status = 'validated',
         valid_from = d.min_date, valid_to = d.max_date
    FROM (SELECT min(service_date) AS min_date, max(service_date) AS max_date
          FROM transit.service_dates WHERE feed_version_id = p_fv) d
   WHERE v.feed_version_id = p_fv;

  DELETE FROM transit_staging.agency         WHERE feed_version_id = p_fv;
  DELETE FROM transit_staging.routes         WHERE feed_version_id = p_fv;
  DELETE FROM transit_staging.stops          WHERE feed_version_id = p_fv;
  DELETE FROM transit_staging.trips          WHERE feed_version_id = p_fv;
  DELETE FROM transit_staging.stop_times     WHERE feed_version_id = p_fv;
  DELETE FROM transit_staging.calendar       WHERE feed_version_id = p_fv;
  DELETE FROM transit_staging.calendar_dates WHERE feed_version_id = p_fv;
  DELETE FROM transit_staging.frequencies    WHERE feed_version_id = p_fv;
END $$;
COMMENT ON PROCEDURE transit.promote_feed(integer) IS 'Staging to core for one feed version: type conversion, key assignment, quality gates, expansion of frequency-based trips. All or nothing.';

-- Down Migration
CREATE OR REPLACE PROCEDURE transit.promote_feed(p_fv integer)
LANGUAGE plpgsql AS $$
DECLARE v_orphans bigint;
BEGIN
  PERFORM 1 FROM transit.feed_versions WHERE feed_version_id = p_fv AND status = 'staged' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'feed version % is not in status staged', p_fv;
  END IF;

  -- Statistics of the freshly COPYed staging rows (and of the core tables before they grow).
  PERFORM transit.analyze_feed_tables();

  INSERT INTO transit.agencies (feed_version_id, agency_id, gtfs_id, name)
  SELECT p_fv, row_number() OVER (ORDER BY agency_id), coalesce(nullif(btrim(agency_id), ''), 'default'), btrim(agency_name)
  FROM transit_staging.agency WHERE feed_version_id = p_fv;

  INSERT INTO transit.routes (feed_version_id, route_id, agency_id, gtfs_id, short_name, long_name, route_type_id)
  SELECT p_fv, row_number() OVER (ORDER BY r.route_id), a.agency_id, r.route_id,
         nullif(btrim(r.route_short_name), ''), nullif(btrim(r.route_long_name), ''), r.route_type::smallint
  FROM transit_staging.routes r
  JOIN transit.agencies a
    ON a.feed_version_id = p_fv
   AND (a.gtfs_id = btrim(r.agency_id)
        OR (nullif(btrim(r.agency_id), '') IS NULL
            AND (SELECT count(*) FROM transit.agencies WHERE feed_version_id = p_fv) = 1))
  WHERE r.feed_version_id = p_fv;

  -- only boarding locations (location_type empty or 0)
  INSERT INTO transit.stops (feed_version_id, stop_id, gtfs_id, name, geom)
  SELECT p_fv, row_number() OVER (ORDER BY stop_id), stop_id, btrim(stop_name),
         ST_SetSRID(ST_MakePoint(stop_lon::float8, stop_lat::float8), 4326)::geography
  FROM transit_staging.stops
  WHERE feed_version_id = p_fv AND coalesce(nullif(btrim(location_type), ''), '0') = '0';

  INSERT INTO transit.services (feed_version_id, service_id, gtfs_id)
  SELECT p_fv, row_number() OVER (ORDER BY service_id), service_id
  FROM (SELECT service_id FROM transit_staging.calendar WHERE feed_version_id = p_fv
        UNION
        SELECT service_id FROM transit_staging.calendar_dates WHERE feed_version_id = p_fv) s;

  INSERT INTO transit.service_dates (feed_version_id, service_id, service_date)
  SELECT p_fv, s.service_id, d.service_date
  FROM (
    SELECT c.service_id AS gtfs_id, g::date AS service_date
    FROM transit_staging.calendar c
    CROSS JOIN LATERAL generate_series(to_date(c.start_date, 'YYYYMMDD'), to_date(c.end_date, 'YYYYMMDD'), interval '1 day') g
    WHERE c.feed_version_id = p_fv
      AND (ARRAY[c.sunday, c.monday, c.tuesday, c.wednesday, c.thursday, c.friday, c.saturday])[extract(dow FROM g)::int + 1] = '1'
    UNION
    SELECT service_id, to_date(date, 'YYYYMMDD')
    FROM transit_staging.calendar_dates WHERE feed_version_id = p_fv AND exception_type = '1'
    EXCEPT
    SELECT service_id, to_date(date, 'YYYYMMDD')
    FROM transit_staging.calendar_dates WHERE feed_version_id = p_fv AND exception_type = '2'
  ) d
  JOIN transit.services s ON s.feed_version_id = p_fv AND s.gtfs_id = d.gtfs_id;

  INSERT INTO transit.trips (feed_version_id, trip_id, route_id, service_id, gtfs_id, headsign, direction)
  SELECT p_fv, row_number() OVER (ORDER BY t.trip_id), r.route_id, s.service_id, t.trip_id,
         nullif(btrim(t.trip_headsign), ''), nullif(btrim(t.direction_id), '')::smallint
  FROM transit_staging.trips t
  JOIN transit.routes   r ON r.feed_version_id = p_fv AND r.gtfs_id = t.route_id
  JOIN transit.services s ON s.feed_version_id = p_fv AND s.gtfs_id = t.service_id
  WHERE t.feed_version_id = p_fv;

  -- The trips and stops just inserted must be visible to the planner before the largest join.
  PERFORM transit.analyze_feed_tables();

  INSERT INTO transit.stop_times (feed_version_id, trip_id, stop_sequence, stop_id, arrival_s, departure_s)
  SELECT p_fv, t.trip_id, st.stop_sequence::smallint, s.stop_id,
         transit.gtfs_time_to_seconds(coalesce(nullif(btrim(st.arrival_time), ''), st.departure_time)),
         transit.gtfs_time_to_seconds(coalesce(nullif(btrim(st.departure_time), ''), st.arrival_time))
  FROM transit_staging.stop_times st
  JOIN transit.trips t ON t.feed_version_id = p_fv AND t.gtfs_id = st.trip_id
  JOIN transit.stops s ON s.feed_version_id = p_fv AND s.gtfs_id = st.stop_id
  WHERE st.feed_version_id = p_fv;

  -- data quality gates: nothing may be lost silently between staging and core
  SELECT (SELECT count(*) FROM transit_staging.stop_times WHERE feed_version_id = p_fv)
       - (SELECT count(*) FROM transit.stop_times WHERE feed_version_id = p_fv) INTO v_orphans;
  IF v_orphans <> 0 THEN
    RAISE EXCEPTION 'feed version %: % stop_times rows reference unknown trips or stops', p_fv, v_orphans;
  END IF;
  SELECT (SELECT count(*) FROM transit_staging.trips WHERE feed_version_id = p_fv)
       - (SELECT count(*) FROM transit.trips WHERE feed_version_id = p_fv) INTO v_orphans;
  IF v_orphans <> 0 THEN
    RAISE EXCEPTION 'feed version %: % trips reference unknown routes or services', p_fv, v_orphans;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM transit.service_dates WHERE feed_version_id = p_fv) THEN
    RAISE EXCEPTION 'feed version %: no service dates', p_fv;
  END IF;

  UPDATE transit.feed_versions v
     SET status = 'validated',
         valid_from = d.min_date, valid_to = d.max_date
    FROM (SELECT min(service_date) AS min_date, max(service_date) AS max_date
          FROM transit.service_dates WHERE feed_version_id = p_fv) d
   WHERE v.feed_version_id = p_fv;

  DELETE FROM transit_staging.agency         WHERE feed_version_id = p_fv;
  DELETE FROM transit_staging.routes         WHERE feed_version_id = p_fv;
  DELETE FROM transit_staging.stops          WHERE feed_version_id = p_fv;
  DELETE FROM transit_staging.trips          WHERE feed_version_id = p_fv;
  DELETE FROM transit_staging.stop_times     WHERE feed_version_id = p_fv;
  DELETE FROM transit_staging.calendar       WHERE feed_version_id = p_fv;
  DELETE FROM transit_staging.calendar_dates WHERE feed_version_id = p_fv;
END $$;
COMMENT ON PROCEDURE transit.promote_feed(integer) IS 'Staging to core for one feed version: type conversion, key assignment, quality gates. All or nothing.';

CREATE OR REPLACE FUNCTION transit.analyze_feed_tables() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = transit, public, pg_temp AS $$
BEGIN
  ANALYZE transit_staging.agency, transit_staging.routes, transit_staging.stops, transit_staging.trips,
          transit_staging.stop_times, transit_staging.calendar, transit_staging.calendar_dates;
  ANALYZE transit.agencies, transit.routes, transit.stops, transit.services, transit.service_dates,
          transit.trips, transit.stop_times, transit.transfers, transit.hex_stop_access;
END $$;

DROP TABLE transit_staging.frequencies;
