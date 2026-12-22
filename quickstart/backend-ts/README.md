# TypeScript backend

TypeScript backend for the CN Quickstart licensing application, running on Node.js with Elysia. Currently under development.

The backend is organized around application features, shared HTTP infrastructure,
and integrations with Canton Ledger API, PQS, and the Token Registry.

Development uses the repository's shared TypeScript and Biome configuration.
The existing [OpenAPI contract](../common/openapi.yaml) guides compatibility with
the frontend during the port from Java.

## Run through Quickstart

Use `BACKEND=ts` to build and start the local Compose stack.

```bash
BACKEND=ts pnpm qs start
```

Open the [Quickstart UI](http://app-provider.localhost:3000) or check
[backend health through Nginx](http://app-provider.localhost:3000/api/health).
Compose configures access to Canton, PQS, and the Token Registry from the local
stack. See [Select the backend](../../README.md#select-the-backend) for how to
stop this mode or switch to Java.

## Local development

Use the Node.js and pnpm versions that the repository pins, as the [setup guide](../../README.md#nodejs-and-pnpm) describes. Install dependencies from the repository root:

```bash
pnpm install --frozen-lockfile
```

With the Ledger running, create the backend configuration on first setup:

```bash
cd quickstart/backend-ts
cp .env.example .env
```

Set `LEDGER_API_URL`, `LEDGER_API_USER_ID`, and `APP_PROVIDER_PARTY` in `.env` for your
participant and onboarded App Provider. For shared-secret mode, set
`APP_PROVIDER_BACKEND_USER_TOKEN` to the onboarding token. For OAuth2, set
`AUTH_MODE=oauth2` and fill in the issuer and backend client credentials listed in the example.

Supply the PQS PostgreSQL settings before starting. The database must already
exist. Startup verifies the Ledger identity and database connection before opening HTTP.

Set `TOKEN_REGISTRY_URL` to request license renewals. For a host process using
the default LocalNet Scan proxy, use `http://scan.localhost:4000` and set
`TOKEN_REGISTRY_ALLOW_HTTP=true`. Other plain HTTP endpoints need that setting too.

PostgreSQL uses the Java backend's `POSTGRES_HOST`, `POSTGRES_PORT`,
`POSTGRES_DATABASE`, `POSTGRES_USERNAME`, and `POSTGRES_PASSWORD` variables.
Host, database, username, and password are required. Port defaults to `5432`.
`POSTGRES_POOL_MAX` defaults to `10`, and `POSTGRES_CONNECTION_TIMEOUT_MS` defaults
to `5000`. Both must be positive integers. Passwords are preserved verbatim.
LocalNet uses plaintext by default. Set `PGSSLMODE=verify-full` to require TLS with certificate verification.
The process closes HTTP requests before draining the pool on SIGINT or SIGTERM.

Generate the bindings and start the backend with automatic restarts:

```bash
pnpm run codegen:daml
pnpm run dev
```

To start without watching files:

```bash
pnpm run start
```

The server defaults to port `8081`. Set `PORT` to override it:

```bash
PORT=8082 pnpm run start
```

Stop either command with `Ctrl+C`.

OAuth2 administrative bearers must match the configured issuer, audience and
authorized client (`azp`). Set `AUTH_APP_PROVIDER_ADMIN_AUDIENCE` and
`AUTH_APP_PROVIDER_ADMIN_CLIENT_ID` to override the deployment's
`AUTH_APP_PROVIDER_AUDIENCE` and `AUTH_APP_PROVIDER_VALIDATOR_CLIENT_ID`.
Quickstart defaults to `https://canton.network.global` and
`app-provider-validator` for LocalNet onboarding.

## Logs

The backend writes one JSON object per line to stdout. The field names are those of Canton and
Splice, so one log viewer format reads all three.

```json
{"@timestamp":"2026-01-01T12:00:00.000Z","level":"INFO","logger_name":"backend.ledger","message":"License_Renew committed","trace-id":"4bf9…4736","span-id":"00f0…02b7","span-name":"POST /licenses/{id}:renew","commandId":"renew-1","updateId":"1220…","durationMs":412}
```

Create a logger with `createLogger('<component>')` from `src/logging/logger.ts`, and pass values as
fields instead of writing them into the message:

```typescript
log.info('License renewed', { commandId, contractId });
```

- Every line of a request has the same `trace-id`. The backend continues the caller's trace when the
  request has a W3C `traceparent` header, and starts a new trace otherwise.
- Every `fetch` that a request makes carries its trace, so Canton and Splice log the work under the
  same `trace-id`. The response returns the ID in the `x-trace-id` header, and the UI shows it in
  error messages.
- Each request is logged once, with its method, path, status, and duration. Successful `/health`
  checks are not logged.
- Each ledger command is logged when it is submitted and when it commits or fails.
- Never log credentials, query strings, or error text from an upstream service that may contain them.

## Build and checks

Run these commands from `quickstart/backend-ts`. Regenerate bindings after changing
contracts before running tests or type checks:

| Command | Purpose |
| --- | --- |
| `pnpm run codegen:daml` | Build licensing and generate Daml JS/TS bindings (requires DPM and Java). |
| `pnpm run build` | Generate bindings and check types. Node.js runs the TypeScript source, so there is no bundle. |
| `pnpm run test` | Run backend tests. |
| `pnpm run typecheck` | Check TypeScript without generating files. |
| `pnpm run lint` | Check lint rules, formatting, and imports with Biome. |
| `pnpm run lint:fix` | Apply Biome's safe fixes. |
| `pnpm run format` | Format files. |
| `pnpm run format:check` | Check formatting without modifying files. |

## Docker

From `quickstart/backend-ts`, build the image using the repository root as context:

```bash
docker build -f Dockerfile -t cn-quickstart-backend ../..
docker run --rm --env-file .env -p 127.0.0.1:8081:8081 cn-quickstart-backend
```

Use database, Ledger API, and OAuth issuer hostnames reachable from the container.
On Docker Desktop, use `host.docker.internal` for services published on the host.

The image runs the backend source with Node.js as an unprivileged user. Override the listening port with `-e PORT=<port>` and adjust the container port mapping accordingly.

## Integration tests

With Docker running, execute `pnpm run test:integration` from `quickstart/backend-ts`.
It stops the current LocalNet, starts a fresh OAuth2 LocalNet, runs the ledger tests
in a Node.js container, and cleans up afterward. Existing development volumes are preserved.
