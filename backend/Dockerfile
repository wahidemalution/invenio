# syntax=docker/dockerfile:1
# Multi-stage build: static binary on a distroless non-root base.
FROM golang:1.27.5-bookworm AS build
ENV GOTOOLCHAIN=local CGO_ENABLED=0
WORKDIR /src
COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download
COPY . .
ARG VERSION=dev
ARG COMMIT=unknown
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    go build -trimpath -buildvcs=false \
      -ldflags "-s -w -X invenio/backend/internal/version.Version=${VERSION} -X invenio/backend/internal/version.Commit=${COMMIT}" \
      -o /out/dcim ./cmd/dcim

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/dcim /usr/local/bin/dcim
USER nonroot:nonroot
ENTRYPOINT ["/usr/local/bin/dcim"]
