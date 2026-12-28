-- +goose Up
-- Measured input current per power supply and per server (ADR-0011).
ALTER TABLE metric_samples DROP CONSTRAINT metric_samples_metric_key_check;
ALTER TABLE metric_samples ADD CONSTRAINT metric_samples_metric_key_check
  CHECK (metric_key IN ('power_consumed_w', 'current_a', 'temperature_c', 'fan_rpm', 'fan_percent'));
ALTER TABLE metric_samples DROP CONSTRAINT metric_samples_unit_check;
ALTER TABLE metric_samples ADD CONSTRAINT metric_samples_unit_check CHECK (unit IN ('W', 'A', 'Cel', 'RPM', '%'));

-- +goose Down
DELETE FROM metric_rollups WHERE metric_key = 'current_a';
DELETE FROM metric_samples WHERE metric_key = 'current_a';
ALTER TABLE metric_samples DROP CONSTRAINT metric_samples_metric_key_check;
ALTER TABLE metric_samples ADD CONSTRAINT metric_samples_metric_key_check
  CHECK (metric_key IN ('power_consumed_w', 'temperature_c', 'fan_rpm', 'fan_percent'));
ALTER TABLE metric_samples DROP CONSTRAINT metric_samples_unit_check;
ALTER TABLE metric_samples ADD CONSTRAINT metric_samples_unit_check CHECK (unit IN ('W', 'Cel', 'RPM', '%'));
