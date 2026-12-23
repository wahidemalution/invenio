# syntax=docker/dockerfile:1
# Encrypted PostgreSQL backups (ADR-0013). The pg_dump version must match the
# server in compose.yaml. age comes from the Alpine repository of the base.
FROM postgres:18.7-alpine
RUN apk upgrade --no-cache && apk add --no-cache age \
 && mkdir -p /backups /dbdisk && chown postgres:postgres /backups /dbdisk
COPY deploy/backup/backup.sh /usr/local/bin/dcim-backup
COPY deploy/backup/restore.sh /usr/local/bin/dcim-restore
COPY deploy/postgres/after-restore.sql deploy/postgres/after-restore-vault.sql /usr/local/share/dcim/
USER postgres
VOLUME ["/backups", "/dbdisk"]
ENTRYPOINT ["/usr/local/bin/dcim-backup"]
CMD ["loop"]
