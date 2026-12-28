-- M6 review: when the alert evaluator last finished, so a stopped
-- evaluator is visible instead of looking like "no alerts".

-- +goose Up

CREATE TABLE alert_engine (
  singleton     boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  evaluated_at  timestamptz NOT NULL
);
REVOKE ALL ON alert_engine FROM dcim_api, dcim_worker, dcim_collector;
GRANT SELECT ON alert_engine TO dcim_api;
GRANT SELECT, INSERT, UPDATE ON alert_engine TO dcim_worker;
-- When a component went missing decides whether a closed alert covers it.
GRANT SELECT ON component_changes TO dcim_worker;
-- Windows are ended through ended_early_at; their planned end never moves.
REVOKE UPDATE (ends_at) ON maintenance_windows FROM dcim_api;

-- +goose Down
REVOKE SELECT ON component_changes FROM dcim_worker;
GRANT UPDATE (ends_at) ON maintenance_windows TO dcim_api;
DROP TABLE alert_engine;
