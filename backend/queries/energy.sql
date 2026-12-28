-- Energy ledger (dcim_worker) and usage reports (dcim_api), ADR-0010.

-- Adds the days up to now. The first new day starts where the last one ended,
-- whatever the timezone was then.
-- name: RecordSiteDays :execrows
INSERT INTO site_days (site_id, day, starts_at, ends_at)
SELECT x.site_id, x.day, x.starts_at, x.ends_at
FROM (
  SELECT s.site_id, g.at::date AS day, (g.at + interval '1 day') AT TIME ZONE s.tz AS ends_at,
    CASE WHEN g.at::date = s.last_day + 1 THEN s.last_end ELSE GREATEST(g.at AT TIME ZONE s.tz, s.last_end) END AS starts_at
  FROM (
    SELECT i.id AS site_id, known_timezone(i.timezone)::text AS tz, l.day AS last_day, l.ends_at AS last_end
    FROM sites i LEFT JOIN LATERAL (SELECT d.day, d.ends_at FROM site_days d WHERE d.site_id = i.id ORDER BY d.day DESC LIMIT 1) l ON true
  ) s
  CROSS JOIN LATERAL generate_series(COALESCE((s.last_day + 1)::timestamp, date_trunc('day', sqlc.arg(since)::timestamptz AT TIME ZONE s.tz)),
    sqlc.arg(until)::timestamptz AT TIME ZONE s.tz, interval '1 day') AS g(at)
) x
WHERE x.starts_at <= sqlc.arg(until)::timestamptz AND x.ends_at > x.starts_at
ON CONFLICT DO NOTHING;

-- Whole days touching [from_at, to_at), read up to now. A row is only replaced
-- by one that covers at least as much time.
-- name: RecordEnergyDays :execrows
WITH parts AS MATERIALIZED (
  SELECT p.device_id, p.site_id, p.rack_id, d.day, GREATEST(p.from_at, d.starts_at) AS f, LEAST(p.to_at, d.ends_at, sqlc.arg(until)::timestamptz) AS t
  FROM site_days d JOIN server_rack_periods p ON p.site_id = d.site_id AND p.from_at < d.ends_at AND p.to_at > d.starts_at
  WHERE d.ends_at > sqlc.arg(from_at)::timestamptz AND d.starts_at < sqlc.arg(to_at)::timestamptz
), used AS (
  SELECT x.device_id, x.site_id, x.rack_id, x.day, v.in_service, u.*
  FROM parts x
  LEFT JOIN LATERAL (
    SELECT sum(extract(epoch FROM LEAST(s.to_at, x.t) - GREATEST(s.from_at, x.f))) AS in_service
    FROM device_service_periods s WHERE s.device_id = x.device_id AND s.from_at < x.t AND s.to_at > x.f
  ) v ON true
  LEFT JOIN LATERAL (
    SELECT sum(r.energy_wh) AS wh, sum(r.covered_seconds) FILTER (WHERE r.energy_wh IS NOT NULL) AS covered,
      max(r.avg) AS peak, (array_agg(r.bucket_start ORDER BY r.avg DESC NULLS LAST, r.bucket_start))[1] AS peak_at
    FROM bmc_endpoints e JOIN metric_rollups r ON r.endpoint_id = e.id
    WHERE e.device_id = x.device_id AND r.metric_key = 'power_consumed_w' AND r.scope = '' AND r.resolution = '5m'
      AND r.count > 0 AND r.bucket_start >= x.f AND r.bucket_start < x.t
  ) u ON true
  WHERE x.t > x.f
)
INSERT INTO energy_daily (device_id, site_id, rack_id, day, energy_wh, covered_seconds, expected_seconds, peak_w, peak_at)
SELECT device_id, (array_agg(site_id))[1], rack_id, day, sum(wh), COALESCE(sum(covered), 0), GREATEST(sum(in_service), sum(covered)),
  max(peak), (array_agg(peak_at ORDER BY peak DESC NULLS LAST))[1]
FROM used
GROUP BY device_id, rack_id, day
HAVING sum(in_service) > 0 OR sum(covered) > 0
ON CONFLICT ON CONSTRAINT energy_daily_key DO UPDATE SET energy_wh = excluded.energy_wh, covered_seconds = excluded.covered_seconds,
  expected_seconds = excluded.expected_seconds, peak_w = excluded.peak_w, peak_at = excluded.peak_at, updated_at = now()
WHERE excluded.covered_seconds >= energy_daily.covered_seconds;

-- name: RecordPowerPeaks :execrows
WITH per_device AS (
  SELECT p.site_id, p.rack_id, p.device_id, r.bucket_start, d.day, sum(r.avg * r.count) / sum(r.count) AS w
  FROM site_days d
  JOIN server_rack_periods p ON p.site_id = d.site_id AND p.from_at < d.ends_at AND p.to_at > d.starts_at
  JOIN bmc_endpoints e ON e.device_id = p.device_id
  JOIN metric_rollups r ON r.endpoint_id = e.id AND r.bucket_start >= GREATEST(p.from_at, d.starts_at) AND r.bucket_start < LEAST(p.to_at, d.ends_at)
  WHERE d.ends_at > sqlc.arg(from_at)::timestamptz AND d.starts_at < sqlc.arg(to_at)::timestamptz
    AND r.metric_key = 'power_consumed_w' AND r.scope = '' AND r.resolution = '5m' AND r.count > 0
  GROUP BY 1, 2, 3, 4, 5
), load AS (
  SELECT site_id, rack_id, day, bucket_start, sum(w) AS w FROM per_device WHERE rack_id IS NOT NULL GROUP BY 1, 2, 3, 4
  UNION ALL
  SELECT site_id, NULL, day, bucket_start, sum(w) FROM per_device GROUP BY 1, 3, 4
)
INSERT INTO power_peaks_daily (site_id, rack_id, day, peak_w, peak_at)
SELECT DISTINCT ON (site_id, rack_id, day) site_id, rack_id, day, w, bucket_start
FROM load ORDER BY site_id, rack_id, day, w DESC, bucket_start
ON CONFLICT ON CONSTRAINT power_peaks_daily_key DO UPDATE SET peak_w = excluded.peak_w, peak_at = excluded.peak_at
WHERE excluded.peak_w > power_peaks_daily.peak_w;

-- The calendar day at the site whose clock is furthest ahead.
-- name: LatestSiteToday :one
SELECT COALESCE(max((now() AT TIME ZONE known_timezone(s.timezone))::date), now()::date)::date
FROM sites s
WHERE (sqlc.arg(all_sites)::boolean OR s.id = ANY(sqlc.arg(site_ids)::uuid[])) AND (sqlc.narg(site_id)::uuid IS NULL OR s.id = sqlc.narg(site_id));

-- One row per period and group. Nil uuid: servers outside any rack.
-- name: EnergyReport :many
SELECT date_trunc(sqlc.arg(period)::text, e.day::timestamp)::date AS period_start,
  COALESCE(CASE sqlc.arg(grp)::text WHEN 'site' THEN e.site_id WHEN 'rack' THEN e.rack_id ELSE e.device_id END, '00000000-0000-0000-0000-000000000000'::uuid)::uuid AS id,
  COALESCE(CASE sqlc.arg(grp)::text WHEN 'site' THEN s.name WHEN 'rack' THEN k.code ELSE d.name END, '')::text AS name,
  e.site_id, s.code AS site_code, COALESCE(CASE WHEN sqlc.arg(grp)::text = 'rack' THEN m.code END, '')::text AS room_code,
  (now() AT TIME ZONE known_timezone(s.timezone))::date AS site_today,
  COALESCE(sum(e.energy_wh), 0)::float8 AS energy_wh, sum(e.covered_seconds)::float8 AS covered_seconds, sum(e.expected_seconds)::float8 AS expected_seconds,
  count(DISTINCT e.device_id)::integer AS servers,
  (count(DISTINCT e.device_id) FILTER (WHERE e.covered_seconds > 0))::integer AS servers_read,
  COALESCE(max(e.peak_w), 0)::float8 AS device_peak_w,
  COALESCE((array_agg(e.peak_at ORDER BY e.peak_w DESC NULLS LAST))[1], 'epoch'::timestamptz)::timestamptz AS device_peak_at
FROM energy_daily e
JOIN sites s ON s.id = e.site_id
JOIN devices d ON d.id = e.device_id
LEFT JOIN racks k ON k.id = e.rack_id
LEFT JOIN rooms m ON m.id = k.room_id
WHERE e.day BETWEEN sqlc.arg(from_day)::date AND sqlc.arg(to_day)::date
  AND (sqlc.arg(all_sites)::boolean OR e.site_id = ANY(sqlc.arg(site_ids)::uuid[]))
  AND (sqlc.narg(site_id)::uuid IS NULL OR e.site_id = sqlc.narg(site_id))
  AND (sqlc.narg(rack_id)::uuid IS NULL OR e.rack_id = sqlc.narg(rack_id))
GROUP BY 1, 2, 3, 4, 5, 6, 7
ORDER BY 1, 5, 3, 6, 2
LIMIT sqlc.arg(max_rows);

-- name: EnergyReportPeaks :many
SELECT DISTINCT ON (period_start, p.site_id, p.rack_id) date_trunc(sqlc.arg(period)::text, p.day::timestamp)::date AS period_start,
  COALESCE(p.rack_id, p.site_id)::uuid AS id, p.peak_w, p.peak_at
FROM power_peaks_daily p
WHERE p.day BETWEEN sqlc.arg(from_day)::date AND sqlc.arg(to_day)::date
  AND (p.rack_id IS NOT NULL) = sqlc.arg(racks)::boolean
  AND (sqlc.arg(all_sites)::boolean OR p.site_id = ANY(sqlc.arg(site_ids)::uuid[]))
  AND (sqlc.narg(site_id)::uuid IS NULL OR p.site_id = sqlc.narg(site_id))
ORDER BY period_start, p.site_id, p.rack_id, p.peak_w DESC, p.peak_at;

-- Summed power of the servers in scope per stored bucket. A bucket belongs to
-- the rack the server was in when it ended, so each counts once.
-- name: PowerHistory :many
SELECT x.bucket_start, sum(x.w)::float8 AS watts, count(*)::integer AS servers, COALESCE(sum(x.wh), 0)::float8 AS energy_wh, count(x.wh)::integer AS energy_servers
FROM (
  SELECT r.bucket_start, p.device_id, sum(r.avg * r.count) / sum(r.count) AS w, sum(r.energy_wh) AS wh
  FROM server_rack_periods p
  JOIN bmc_endpoints e ON e.device_id = p.device_id
  JOIN metric_rollups r ON r.endpoint_id = e.id AND r.bucket_start + sqlc.arg(width)::interval > p.from_at AND r.bucket_start + sqlc.arg(width)::interval <= p.to_at
  WHERE r.metric_key = 'power_consumed_w' AND r.scope = '' AND r.resolution = sqlc.arg(resolution) AND r.count > 0
    AND r.bucket_start >= sqlc.arg(from_at) AND r.bucket_start < sqlc.arg(to_at)
    AND (sqlc.arg(all_sites)::boolean OR p.site_id = ANY(sqlc.arg(site_ids)::uuid[]))
    AND (sqlc.narg(site_id)::uuid IS NULL OR p.site_id = sqlc.narg(site_id))
    AND (sqlc.narg(rack_id)::uuid IS NULL OR p.rack_id = sqlc.narg(rack_id))
  GROUP BY r.bucket_start, p.device_id
) x
GROUP BY x.bucket_start
ORDER BY x.bucket_start
LIMIT 1000;

-- name: CurrentHistory :many
-- Total input current of each server (scope '', never per PSU) summed per bucket.
SELECT x.bucket_start, sum(x.a)::float8 AS amps, count(*)::integer AS servers
FROM (
  SELECT r.bucket_start, p.device_id, sum(r.avg * r.count) / sum(r.count) AS a
  FROM server_rack_periods p
  JOIN bmc_endpoints e ON e.device_id = p.device_id
  JOIN metric_rollups r ON r.endpoint_id = e.id AND r.bucket_start + sqlc.arg(width)::interval > p.from_at AND r.bucket_start + sqlc.arg(width)::interval <= p.to_at
  WHERE r.metric_key = 'current_a' AND r.scope = '' AND r.resolution = sqlc.arg(resolution) AND r.count > 0
    AND r.bucket_start >= sqlc.arg(from_at) AND r.bucket_start < sqlc.arg(to_at)
    AND (sqlc.arg(all_sites)::boolean OR p.site_id = ANY(sqlc.arg(site_ids)::uuid[]))
    AND (sqlc.narg(site_id)::uuid IS NULL OR p.site_id = sqlc.narg(site_id))
    AND (sqlc.narg(rack_id)::uuid IS NULL OR p.rack_id = sqlc.narg(rack_id))
  GROUP BY r.bucket_start, p.device_id
) x
GROUP BY x.bucket_start
ORDER BY x.bucket_start
LIMIT 1000;

-- Average and highest 5-minute ampere per day, of each server and of each rack
-- (device NULL). PSU 1 is A, PSU 2 is B (ADR-0021); a bucket whose A and B do
-- not add up to the server total has neither.
-- name: RecordCurrentDays :execrows
WITH raw AS (
  SELECT p.site_id, p.rack_id, p.device_id, d.day, r.bucket_start,
    sum(r.avg * r.count) FILTER (WHERE r.scope = '') / NULLIF(sum(r.count) FILTER (WHERE r.scope = ''), 0) AS total,
    sum(r.avg * r.count) FILTER (WHERE substring(r.scope FROM '\d+') = '1') / NULLIF(sum(r.count) FILTER (WHERE substring(r.scope FROM '\d+') = '1'), 0) AS a,
    sum(r.avg * r.count) FILTER (WHERE substring(r.scope FROM '\d+') = '2') / NULLIF(sum(r.count) FILTER (WHERE substring(r.scope FROM '\d+') = '2'), 0) AS b
  FROM site_days d
  JOIN server_rack_periods p ON p.site_id = d.site_id AND p.from_at < d.ends_at AND p.to_at > d.starts_at
  JOIN bmc_endpoints e ON e.device_id = p.device_id
  JOIN metric_rollups r ON r.endpoint_id = e.id AND r.bucket_start >= GREATEST(p.from_at, d.starts_at) AND r.bucket_start < LEAST(p.to_at, d.ends_at)
  WHERE d.ends_at > sqlc.arg(from_at)::timestamptz AND d.starts_at < sqlc.arg(to_at)::timestamptz
    AND r.metric_key = 'current_a' AND r.resolution = '5m' AND r.count > 0
  GROUP BY 1, 2, 3, 4, 5
), server AS (
  SELECT site_id, rack_id, device_id, day, bucket_start, total, a, b,
    abs(COALESCE(a, 0) + COALESCE(b, 0) - total) <= GREATEST(0.02, total * 0.02) AS split
  FROM raw WHERE total IS NOT NULL
), load AS (
  SELECT site_id, rack_id, device_id, day, bucket_start, total, CASE WHEN split THEN a END AS a, CASE WHEN split THEN b END AS b, 1 AS servers FROM server
  UNION ALL
  SELECT site_id, rack_id, NULL, day, bucket_start, sum(total), CASE WHEN bool_and(split) THEN sum(a) END, CASE WHEN bool_and(split) THEN sum(b) END, count(*)::integer
  FROM server WHERE rack_id IS NOT NULL GROUP BY 1, 2, 4, 5
)
INSERT INTO current_daily (site_id, rack_id, device_id, day, avg_a, avg_b, avg_total, high_a, high_b, high_total, high_at, servers, buckets)
SELECT site_id, rack_id, device_id, day, avg(a), avg(b), avg(total),
  (array_agg(a ORDER BY total DESC, bucket_start))[1], (array_agg(b ORDER BY total DESC, bucket_start))[1], max(total),
  (array_agg(bucket_start ORDER BY total DESC, bucket_start))[1], max(servers), count(*)::integer
FROM load GROUP BY 1, 2, 3, 4
ON CONFLICT ON CONSTRAINT current_daily_key DO UPDATE SET avg_a = excluded.avg_a, avg_b = excluded.avg_b, avg_total = excluded.avg_total,
  high_a = excluded.high_a, high_b = excluded.high_b, high_total = excluded.high_total, high_at = excluded.high_at,
  servers = excluded.servers, buckets = excluded.buckets, updated_at = now()
WHERE excluded.buckets >= current_daily.buckets;

-- One row per period and rack, or per server of one rack. Averages weigh each
-- day by the time that was read. A or B unknown: -1.
-- name: CurrentReport :many
SELECT date_trunc(sqlc.arg(period)::text, c.day::timestamp)::date AS period_start,
  (CASE WHEN sqlc.arg(by_device)::boolean THEN c.device_id ELSE c.rack_id END)::uuid AS id,
  (CASE WHEN sqlc.arg(by_device)::boolean THEN d.name ELSE k.name END)::text AS name,
  c.site_id, s.code AS site_code, m.code AS room_code, k.rated_current_a AS limit_a,
  (now() AT TIME ZONE known_timezone(s.timezone))::date AS site_today,
  COALESCE(sum(c.avg_a * c.buckets) / sum(c.buckets) FILTER (WHERE c.avg_a IS NOT NULL), -1)::float8 AS avg_a,
  COALESCE(sum(c.avg_b * c.buckets) / sum(c.buckets) FILTER (WHERE c.avg_b IS NOT NULL), -1)::float8 AS avg_b,
  (sum(c.avg_total * c.buckets) / sum(c.buckets))::float8 AS avg_total,
  COALESCE((array_agg(c.high_a ORDER BY c.high_total DESC, c.high_at))[1], -1)::float8 AS high_a,
  COALESCE((array_agg(c.high_b ORDER BY c.high_total DESC, c.high_at))[1], -1)::float8 AS high_b,
  max(c.high_total)::float8 AS high_total,
  (array_agg(c.high_at ORDER BY c.high_total DESC, c.high_at))[1]::timestamptz AS high_at,
  max(c.servers)::integer AS servers, sum(c.buckets)::integer AS buckets
FROM current_daily c
JOIN sites s ON s.id = c.site_id
JOIN racks k ON k.id = c.rack_id
JOIN rooms m ON m.id = k.room_id
LEFT JOIN devices d ON d.id = c.device_id
WHERE c.day BETWEEN sqlc.arg(from_day)::date AND sqlc.arg(to_day)::date
  AND (c.device_id IS NOT NULL) = sqlc.arg(by_device)::boolean
  AND (sqlc.arg(all_sites)::boolean OR c.site_id = ANY(sqlc.arg(site_ids)::uuid[]))
  AND (sqlc.narg(site_id)::uuid IS NULL OR c.site_id = sqlc.narg(site_id))
  AND (sqlc.narg(rack_id)::uuid IS NULL OR c.rack_id = sqlc.narg(rack_id))
GROUP BY 1, 2, 3, 4, 5, 6, 7, 8
ORDER BY 1, 5, 3, 2
LIMIT sqlc.arg(max_rows);

-- Servers in service per rack and period, from the energy ledger.
-- name: RackServersPerPeriod :many
SELECT date_trunc(sqlc.arg(period)::text, e.day::timestamp)::date AS period_start, e.rack_id::uuid AS rack_id, count(DISTINCT e.device_id)::integer AS servers
FROM energy_daily e
WHERE e.rack_id IS NOT NULL AND e.day BETWEEN sqlc.arg(from_day)::date AND sqlc.arg(to_day)::date
  AND (sqlc.arg(all_sites)::boolean OR e.site_id = ANY(sqlc.arg(site_ids)::uuid[]))
  AND (sqlc.narg(rack_id)::uuid IS NULL OR e.rack_id = sqlc.narg(rack_id))
GROUP BY 1, 2;
