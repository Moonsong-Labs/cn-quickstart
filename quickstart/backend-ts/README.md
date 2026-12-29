# Backend

Gives the provider's license offer to the [frontend](../frontend/README.md). It only reads: the user's wallet submits each purchase, so the backend has no key, no token and no login.

| Route | Answer |
| --- | --- |
| `GET /offer` | The newest active `LicenseOffer` contract: its terms, the disclosure that lets another node use it, and the URL of the token registry. `404` when the provider has no offer. |
| `GET /health` | `ok` when the offer query works. |

Nginx serves both under `http://app-provider.localhost:3000/api/`.

The offer comes from PQS, which copies the contracts of the provider's node to PostgreSQL. PQS stores the disclosure only for the templates in `PQS_PIPELINE_FILTER_METADATA` ([`pqs.env`](../docker/modules/pqs/env/pqs.env)).

## Logs

The backend writes one JSON object per line to stdout. The field names are those of Canton and Splice, so one log viewer format reads all three.

```json
{"@timestamp":"2026-01-01T12:00:00.000Z","level":"INFO","logger_name":"backend.http","message":"GET /offer 200 in 12 ms","trace-id":"4bf9…4736","span-id":"00f0…02b7","span-name":"GET /offer","method":"GET","path":"/offer","status":200,"durationMs":12}
```

Create a logger with `createLogger('<component>')` from `src/logging/logger.ts`, and pass values as fields instead of writing them into the message.

- Every line of a request has the same `trace-id`, and the response returns it in the `x-trace-id` header. The backend continues the caller's trace when the request has a W3C `traceparent` header, and starts a new trace otherwise.
- Each request is logged once, with its method, path, status, and duration. Successful `/health` checks are not logged.
- Never log credentials, query strings, or error text from an upstream service that may contain them.

## Settings

| Variable | Use |
| --- | --- |
| `REGISTRY_URL` | Public URL of the token registry. The browser calls it, so it is not a container address. Required. |
| `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD` | The PQS database. |
| `PORT` | Port to listen on. The default is `8080`. |

## Development

With the stack running, start the backend on the host from this directory:

```bash
PORT=8090 REGISTRY_URL=http://scan.localhost:4000 PGHOST=localhost PGDATABASE=pqs-app-provider PGUSER=cnadmin PGPASSWORD=supersafe pnpm run start
```

To rebuild the container instead, run `pnpm qs restart backend`.

Run the tests with `pnpm run test`, and check the types with `pnpm run typecheck`.
