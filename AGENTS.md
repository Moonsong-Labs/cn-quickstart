# AGENTS.md

Guidance for AI coding agents working with this repository.

## Documentation

Use the Canton Network documentation at https://docs.canton.network:

- [llms.txt](https://docs.canton.network/llms.txt): index of the docs. Append `.md` to any page URL to get its Markdown.
- [MCP server](https://docs.canton.network/shared/mcp-server): search and read the docs from an MCP-capable client.
- [Version Compatibility Dashboard](https://docs.canton.network/shared/version-compatibility-dashboard): component versions running on DevNet, TestNet and MainNet.

Don't use Daml 2.x documentation (docs.daml.com) or the old `/build`, `/operate` and `/overview` pages on docs.digitalasset.com. Canton 3.x commands, APIs and configuration differ.

## Choose the path for your task

Run Quickstart commands with `pnpm qs <command>` from the repository root or `quickstart/`. Inside a workspace package with its own `package.json`, such as `quickstart/frontend`, use `pnpm -w qs` instead. Both install the workspace packages first when they are missing or out of date.

**To deploy and test your own Daml code**, you only need the network. Start LocalNet without building the Quickstart application:

```bash
pnpm install --frozen-lockfile
pnpm qs localnet start    # needs Docker, git, Node.js and pnpm
pnpm qs localnet status
pnpm qs localnet clean    # stop and remove data when done
```

Don't run `pnpm qs setup`, `pnpm qs build` or `pnpm qs start` for this. `pnpm qs start` always builds first: the TypeScript backend, the React frontend and the Daml model.

**To study or extend the Quickstart application** (the licensing demo with a TypeScript backend and React frontend), install the host toolchain in [README Setup](README.md#setup) (Node.js, pnpm, and dpm). Then run `pnpm qs setup`, `pnpm qs build`, `pnpm qs start`.

## LocalNet facts

- Three validators: App User (port prefix `2`), App Provider (`3`) and Super Validator (`4`). The Super Validator also runs the synchronizer.
- Upstream LocalNet files are fetched on demand at the Splice tag that `SPLICE_VERSION` in `quickstart/.env` names, into the git-ignored cache `quickstart/.cache/splice-<version>/localnet/`. QuickStart-specific overrides live in `quickstart/docker/modules/localnet-overrides/` (`compose.yaml`, `localnet.env`, and optional `patches/*.patch`). Set `LOCALNET_DIR` to point at an existing local copy offline.
- JSON Ledger API: `http://localhost:2975`, `:3975`, `:4975`. gRPC Ledger API: `:2901`, `:3901`, `:4901`. LocalNet host ports bind to `127.0.0.1` unless `HOST_BIND_IP` is set. `HOST_BIND_IP=0.0.0.0` publishes those ports, including the unauthenticated participant Admin APIs.
- Readiness: `curl -f http://localhost:3975/readyz` (JSON Ledger API) and `curl -f http://localhost:3903/api/validator/readyz` (validator).
- Authentication without OAuth2 (`pnpm qs localnet start`, or `pnpm qs setup` with OAuth2 off): JWT signed with HS256, secret `unsafe`, audience `https://canton.network.global`, subject `ledger-api-user`. The env files write the audience as `${AUTH_..._AUDIENCE:-https://canton.network.global}`; use the resolved URL.
- `ledger-api-user` is an admin, but admin rights don't allow submitting or reading as a party. Allocate parties with `"userId": "ledger-api-user"` in `POST /v2/parties` to grant `CanActAs`, or the requests fail with HTTP 403.
- App rewards are traffic-based (CIP-0104), with a one-minute round tick. `pnpm qs start` makes the App Provider a featured app unless `APP_REWARDS=off`; `pnpm qs localnet start` doesn't. See [Featured App Rewards](sdk/docs/user/003-featured-app-rewards.md).
- If a port is already in use, `docker compose up` fails with `address already in use`. Set `DB_PORT` when PostgreSQL already runs on 5432.

Details: [LocalNet](https://docs.canton.network/sdks-tools/development-tools/localnet).

## Finding a failure in the logs

Copy the logs of every container to `quickstart/logs/`, then read them with [lnav](https://lnav.org/downloads) 0.13.0 or later. Run lnav from `quickstart/`; `-n` prints the result instead of opening the viewer:

```bash
pnpm qs logs --capture
TZ=UTC lnav -n -I config/lnav -c ';SELECT * FROM qs_errors' logs
TZ=UTC lnav -n -I config/lnav -c '|qs-trace <trace-id>' logs
```

`qs_errors` lists every warning and error of the backend, Canton, Splice and PQS, with its trace ID. `|qs-trace` prints one request across the backend, Canton and Splice. The backend continues the `traceparent` header of a request and returns its trace ID in `x-trace-id`; Canton's JSON Ledger API continues `traceparent` too. Without lnav, or for the other containers, search the files in `logs/`.

`pnpm qs start`, `stop` and `clean` also copy the logs. Each copy replaces the last one. For people, `pnpm qs logs --open` opens the viewer. See [Debugging and troubleshooting with lnav](sdk/docs/sharable/sdk/quickstart/operate/lnav-in-cn.rst).

## Common Daml and Ledger API pitfalls

- Define Daml interfaces in their own package, separate from the templates that implement them, and build both with a `multi-package.yaml` and `dpm build --all`. A package that defines and implements an interface fails to compile. See [Interfaces](https://docs.canton.network/appdev/modules/m3-interfaces).
- Upload DARs with `POST /v2/dars?vetAllPackages=true` and `Content-Type: application/octet-stream`.
- In query filters (`TemplateFilter`, `InterfaceFilter`), write identifiers in package-name form, `#<package-name>:<Module>:<Entity>`. Responses return the package-ID form, which filters reject. See [Identifier Formats](https://docs.canton.network/sdks-tools/api-reference/json-api#identifier-formats).

## Versions

The [Versions](README.md#versions) table in `README.md` lists each pinned version and the file that pins it. These pins follow DevNet and can differ from TestNet and MainNet; check the Version Compatibility Dashboard before deploying there.

## Changing this repository

- Build: `pnpm qs build`. Daml tests: `pnpm qs test daml` (requires a JDK). Integration tests: `pnpm qs test integration`.
- Run `pnpm qs --help` for all commands.
- New source files carry the header used in existing files, for example in `quickstart/cli/src/main.ts`.
