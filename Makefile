# Every target runs in Docker. Host needs only Docker + Compose (and make).
# Without make, call the scripts in scripts/ directly.
.PHONY: bootstrap dev down logs migrate seed-demo generate lint test test-unit test-integration test-web test-e2e test-prod build backup restore-test

bootstrap:           ## Create local secrets in .secrets/ and build images
	scripts/bootstrap.sh
	docker compose build

dev:                 ## Start the stack at https://localhost:9443
	scripts/dev.sh

down:                ## Stop the stack (keeps data volumes)
	docker compose down

logs:
	docker compose logs -f --tail=100

migrate:             ## Apply pending migrations
	docker compose run --rm migrate

seed-demo:           ## Synthetic demo data (no domain tables before M2)
	@echo "No demo seed in M0: domain tables arrive in M2. See docs/progress.md."

generate:            ## Regenerate sqlc code and OpenAPI TypeScript types
	docker compose -f compose.test.yaml run --rm go-unit sh -c 'sqlc generate'
	docker run --rm -u $$(id -u):$$(id -g) -e HOME=/tmp -v $$PWD:/repo -w /repo/frontend node:24.21.0-bookworm-slim npm run generate:api

lint: test-unit      ## gofmt, vet, sqlc diff, tsc, eslint run as part of unit checks

test: test-unit test-integration test-web  ## All non-browser tests, CPU/RAM capped

test-unit:
	scripts/test.sh go-unit

test-integration:
	scripts/test.sh go-integration

test-web:
	scripts/test.sh web-unit

test-e2e:            ## Full stack + Playwright smoke tests
	scripts/test-e2e.sh

build:               ## Build production images
	docker compose -f compose.yaml -f compose.prod.yaml build

test-prod:           ## Production package on loopback, with a mock webhook
	scripts/test-prod.sh

backup:              ## Encrypted backup of the running stack, now
	scripts/backup.sh now

restore-test:        ## Restore the newest backup in a throwaway project
	scripts/restore-drill.sh
