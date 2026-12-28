# Runbook: disk or database full

The alert *Ruang disk menipis* opens at 15 % free (warning) and 7 % (critical),
for the database disk and the backup disk. **Pengaturan → Sistem** shows both.

## Find what uses the space

```sh
docker system df
scripts/backup.sh list
docker compose exec -T postgres psql -U postgres -d dcim -c "
  SELECT relname, pg_size_pretty(pg_total_relation_size(oid)) FROM pg_class
  WHERE relkind = 'r' ORDER BY pg_total_relation_size(oid) DESC LIMIT 15"
```

The largest tables are normally `metric_samples_p...`, one per day. Expected
sizes per server count: [load report](../load-report.md).

## Free space, in this order

1. Docker leftovers of this project's builds: `docker builder prune`.
   Do not run `docker system prune --volumes`: it deletes databases of stopped
   projects.
2. Shorter raw history: set `METRICS_RAW_RETENTION_DAYS` (14) lower in `.env`
   and recreate the worker. Old days are dropped within minutes, but only after
   their 5-minute rollups exist. Charts and energy reports keep the rollups.
3. Fewer backup days: `BACKUP_KEEP_DAYS`. Copy the files elsewhere first.
4. A bigger disk.

Never delete files inside the PostgreSQL volume, and never `DELETE` from the
sample tables by hand: it frees nothing until a vacuum and can skip rollups.

## When PostgreSQL has already stopped

It refuses writes or restarts in a loop with `No space left on device`. The
data is safe. Free space with step 1 (or move other files away), then
`docker compose up -d postgres` and watch `docker compose logs -f postgres`
until it says it is ready. The collector and worker reconnect by themselves.
The gap stays visible as missing data; it is never filled in.

## Old days are not removed

The alert *Pembersihan data tertunda* means a day older than the retention
still exists. Nothing was lost: a day is dropped only when every sample in it
was rolled up. Look at `docker compose logs worker`; the job runs again every
minute.
