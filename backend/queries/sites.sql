-- name: CreateSite :one
INSERT INTO sites (code, name, timezone, address, status)
VALUES ($1, $2, $3, $4, $5)
RETURNING *;

-- name: GetSite :one
SELECT * FROM sites WHERE id = $1;

-- name: ListSites :many
-- all_sites = false restricts to the caller's scope (default deny).
SELECT * FROM sites
WHERE (sqlc.arg(all_sites)::boolean OR id = ANY(sqlc.arg(site_ids)::uuid[]))
  AND code > sqlc.arg(after_code)
ORDER BY code
LIMIT sqlc.arg(page_limit);
