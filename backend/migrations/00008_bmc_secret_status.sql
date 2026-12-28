-- M4 / W15: the API may change the status of BMC envelopes it cannot read.
-- Row-level security hides BMC envelopes from dcim_api (ADR-0004), so a
-- plain UPDATE matches no rows. This function performs only the allowed
-- status transitions and returns how many rows changed; it never returns
-- ciphertext.

-- +goose Up
-- +goose StatementBegin
CREATE FUNCTION bmc_secret_transition(p_id uuid, p_from text, p_to text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  n integer;
BEGIN
  IF NOT ((p_from = 'staged' AND p_to IN ('active', 'revoked'))
       OR (p_from = 'active' AND p_to IN ('superseded', 'revoked'))) THEN
    RAISE EXCEPTION 'transition % -> % not allowed', p_from, p_to USING ERRCODE = '22023';
  END IF;
  UPDATE secret_envelopes
     SET status = p_to, revoked_at = CASE WHEN p_to = 'revoked' THEN now() ELSE revoked_at END
   WHERE id = p_id AND purpose IN ('bmc_monitor', 'bmc_control') AND status = p_from;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION bmc_secret_transition(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bmc_secret_transition(uuid, text, text) TO dcim_api;

-- +goose Down
DROP FUNCTION bmc_secret_transition(uuid, text, text);
