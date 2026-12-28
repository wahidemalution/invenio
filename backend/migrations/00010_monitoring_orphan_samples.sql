-- M5: samples of a deleted endpoint (metric_samples has no foreign key) can
-- never be rolled up; they must not keep their day from being dropped.

-- +goose Up
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION monitoring_drop_partitions(before date) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  part record;
  day date;
  missing boolean;
  dropped integer := 0;
BEGIN
  FOR part IN
    SELECT c.relname FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
    WHERE i.inhparent = 'metric_samples'::regclass AND c.relname ~ '^metric_samples_[0-9]{8}$'
  LOOP
    day := to_date(substr(part.relname, 16), 'YYYYMMDD');
    CONTINUE WHEN day >= before;
    EXECUTE format(
      'SELECT EXISTS (SELECT 1 FROM %I s WHERE EXISTS (SELECT 1 FROM bmc_endpoints e WHERE e.id = s.endpoint_id)
         AND NOT EXISTS (SELECT 1 FROM metric_rollups r
         WHERE r.endpoint_id = s.endpoint_id AND r.metric_key = s.metric_key AND r.scope = s.scope
           AND r.resolution = ''5m'' AND r.bucket_start >= %L AND r.bucket_start < %L))',
      part.relname, (day::timestamp AT TIME ZONE 'UTC'), ((day + 1)::timestamp AT TIME ZONE 'UTC'))
      INTO missing;
    CONTINUE WHEN missing;
    EXECUTE format('DROP TABLE %I', part.relname);
    dropped := dropped + 1;
  END LOOP;
  RETURN dropped;
END $$;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION monitoring_drop_partitions(before date) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  part record;
  day date;
  missing boolean;
  dropped integer := 0;
BEGIN
  FOR part IN
    SELECT c.relname FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
    WHERE i.inhparent = 'metric_samples'::regclass AND c.relname ~ '^metric_samples_[0-9]{8}$'
  LOOP
    day := to_date(substr(part.relname, 16), 'YYYYMMDD');
    CONTINUE WHEN day >= before;
    EXECUTE format(
      'SELECT EXISTS (SELECT 1 FROM %I s WHERE NOT EXISTS (SELECT 1 FROM metric_rollups r
         WHERE r.endpoint_id = s.endpoint_id AND r.metric_key = s.metric_key AND r.scope = s.scope
           AND r.resolution = ''5m'' AND r.bucket_start >= %L AND r.bucket_start < %L))',
      part.relname, (day::timestamp AT TIME ZONE 'UTC'), ((day + 1)::timestamp AT TIME ZONE 'UTC'))
      INTO missing;
    CONTINUE WHEN missing;
    EXECUTE format('DROP TABLE %I', part.relname);
    dropped := dropped + 1;
  END LOOP;
  RETURN dropped;
END $$;
-- +goose StatementEnd
