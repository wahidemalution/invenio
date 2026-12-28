-- ADR-0014 amendment: the ampere a rack may draw (the datacenter's allotment),
-- entered by hand. Null means not entered; never derived from watts.

-- +goose Up
ALTER TABLE racks ADD COLUMN rated_current_a double precision
  CONSTRAINT racks_rated_current_a_range CHECK (rated_current_a IS NULL OR (rated_current_a > 0 AND rated_current_a <= 1000));

-- +goose Down
ALTER TABLE racks DROP COLUMN rated_current_a;
