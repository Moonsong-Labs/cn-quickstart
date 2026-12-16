# Backend

Gives the provider's license offer to the [frontend](../frontend/README.md). It only reads: the user's wallet submits each purchase, so the backend has no key, no token and no login.

| Route | Answer |
| --- | --- |
| `GET /offer` | The newest active `LicenseOffer` contract: its terms, the disclosure that lets another node use it, and the URL of the token registry. `404` when the provider has no offer. |
| `GET /health` | `ok` when the offer query works. |

Nginx serves both under `http://app-provider.localhost:3000/api/`.

The offer comes from PQS, which copies the contracts of the provider's node to PostgreSQL. PQS stores the disclosure only for the templates in `PQS_PIPELINE_FILTER_METADATA` ([`pqs.env`](../docker/modules/pqs/env/pqs.env)).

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

To rebuild the container instead, run `make restart-backend` in `quickstart/`.

Run the tests with `pnpm run test`, and check the types with `pnpm run typecheck`.
