-- M8 / W30: the poller reads the running leases at every claim.

-- +goose Up
CREATE INDEX poll_schedules_leased ON poll_schedules (lease_expires_at) WHERE lease_expires_at IS NOT NULL;

-- +goose Down
DROP INDEX poll_schedules_leased;
