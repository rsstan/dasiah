-- Up Migration
-- Car routing per city, set by the admin (docs/plan.md B.5). Cities are added in transit-data at
-- any time; the OSRM server of a city is accessibility's concern, so its address lives here. A
-- city without a row uses the configuration (OSRM_URLS) or the default server (OSRM_DEFAULT_URL).
CREATE TABLE accessibility.car_routing (
  city_code  accessibility.city_code PRIMARY KEY,
  osrm_url   text NOT NULL CONSTRAINT car_routing_osrm_url CHECK (osrm_url ~ '^https?://[^\s]+$' AND length(osrm_url) <= 300),
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE accessibility.car_routing IS 'OSRM server per city chosen by the admin; overrides the configured and the default server.';
COMMENT ON COLUMN accessibility.car_routing.city_code IS 'City (code of transit-data; no foreign key across services).';
COMMENT ON COLUMN accessibility.car_routing.osrm_url IS 'Base address of the OSRM server (table service, car profile).';
COMMENT ON COLUMN accessibility.car_routing.updated_at IS 'When the admin last set the address.';

-- Down Migration
DROP TABLE accessibility.car_routing;
