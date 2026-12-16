-- ADR-0014: the power summary counts open alerts per server on every overview refresh.

-- +goose Up
CREATE INDEX alerts_open_device ON alerts (device_id) WHERE status <> 'resolved';

-- +goose Down
DROP INDEX alerts_open_device;
