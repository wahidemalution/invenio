-- name: InsertAuditEvent :exec
INSERT INTO audit_events (actor_user_id, actor_username, action, entity_type, entity_id, site_id, result, request_id, ip, details)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10);

-- name: ListAuditEvents :many
-- all_sites = true: full trail. Otherwise only events for the given sites
-- plus the caller's own events.
SELECT * FROM audit_events
WHERE (sqlc.arg(all_sites)::boolean
       OR site_id = ANY(sqlc.arg(site_ids)::uuid[])
       OR actor_user_id = sqlc.arg(self_id))
  AND id < sqlc.arg(before_id)
ORDER BY id DESC
LIMIT sqlc.arg(page_limit);
