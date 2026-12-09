# Go toolchain image for tests, linting and code generation.
# Debian base (not Alpine) because `go test -race` needs cgo + gcc.
FROM golang:1.27.5-bookworm
ENV GOTOOLCHAIN=local GOFLAGS=-mod=readonly
# sqlc uses its WASM parser when built without cgo (no libpg_query compile).
RUN CGO_ENABLED=0 go install github.com/sqlc-dev/sqlc/cmd/sqlc@v1.31.1 \
 && CGO_ENABLED=0 go install github.com/pressly/goose/v3/cmd/goose@v3.30.2 \
 && CGO_ENABLED=0 go install golang.org/x/vuln/cmd/govulncheck@v1.10.0 \
 && rm -rf /root/.cache/go-build
WORKDIR /src/backend
