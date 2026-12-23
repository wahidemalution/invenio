-- name: InsertAuditEvent :exec
INSERT INTO audit_events (actor_user_id, actor_username, action, entity_type, entity_id, site_id, result, request_id, ip, details)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10);

-- name: ListAuditEvents :many
-- all_sites = true: full trail. Otherwise only events for the given sites
-- plus the caller's own events. A search reads the values of details, not
-- its keys and not internal ids.
SELECT * FROM audit_events
WHERE (sqlc.arg(all_sites)::boolean
       OR site_id = ANY(sqlc.arg(site_ids)::uuid[])
       OR actor_user_id = sqlc.arg(self_id))
  AND id < sqlc.arg(before_id)
  AND (sqlc.narg(since)::timestamptz IS NULL OR occurred_at >= sqlc.narg(since))
  AND (sqlc.narg(until)::timestamptz IS NULL OR occurred_at < sqlc.narg(until))
  AND (sqlc.narg(q)::text IS NULL OR actor_username ILIKE '%' || sqlc.narg(q) || '%' OR action ILIKE '%' || sqlc.narg(q) || '%'
       OR action = ANY(sqlc.arg(q_actions)::text[]) OR host(ip) LIKE '%' || sqlc.narg(q) || '%'
       OR EXISTS (SELECT 1 FROM jsonb_each_text(CASE jsonb_typeof(details) WHEN 'object' THEN details ELSE '{}' END) d
                  WHERE d.key NOT LIKE '%\_id' AND d.value ILIKE '%' || sqlc.narg(q) || '%'))
ORDER BY id DESC
LIMIT sqlc.arg(page_limit) OFFSET sqlc.arg(skip);

-- name: CountAuditEvents :one
SELECT count(*)::int FROM audit_events
WHERE (sqlc.arg(all_sites)::boolean
       OR site_id = ANY(sqlc.arg(site_ids)::uuid[])
       OR actor_user_id = sqlc.arg(self_id))
  AND (sqlc.narg(since)::timestamptz IS NULL OR occurred_at >= sqlc.narg(since))
  AND (sqlc.narg(until)::timestamptz IS NULL OR occurred_at < sqlc.narg(until))
  AND (sqlc.narg(q)::text IS NULL OR actor_username ILIKE '%' || sqlc.narg(q) || '%' OR action ILIKE '%' || sqlc.narg(q) || '%'
       OR action = ANY(sqlc.arg(q_actions)::text[]) OR host(ip) LIKE '%' || sqlc.narg(q) || '%'
       OR EXISTS (SELECT 1 FROM jsonb_each_text(CASE jsonb_typeof(details) WHEN 'object' THEN details ELSE '{}' END) d
                  WHERE d.key NOT LIKE '%\_id' AND d.value ILIKE '%' || sqlc.narg(q) || '%'));
