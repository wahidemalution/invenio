-- +goose Up
-- Poll fences come from one global sequence (review M5 #1). A per-row
-- counter restarted at 0 when monitoring was switched off and on, and
-- every snapshot write was then refused as older than the stored
-- generation until the counter caught up, hours or weeks later.
CREATE SEQUENCE poll_fence_seq;
SELECT setval('poll_fence_seq', greatest(
  (SELECT coalesce(max(fence), 0) FROM poll_schedules),
  (SELECT coalesce(max(generation), 0) FROM bmc_snapshots), 1));
GRANT USAGE ON SEQUENCE poll_fence_seq TO dcim_collector;

-- +goose Down
DROP SEQUENCE poll_fence_seq;
