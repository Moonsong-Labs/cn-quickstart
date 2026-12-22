# Canton Network application quickstart

**Note**: On July 2, 2025, the quickstart underwent an architectural change and no longer connects to DevNet.
This update may require a `pnpm qs clean all` to remove old data and then a `pnpm qs build`.

This project provides scaffolding to develop a Canton Network (CN) application for the Global Synchronizer.
We intend that you clone the repository and incrementally update the solution to match your business operations.
You don't need a license to run it: Canton, Daml and Splice are open source, and all of this project's features work without a Daml Enterprise license.

[Binaries terms and conditions](https://github.com/digital-asset/cn-quickstart/blob/main/terms.md).

Licensed under the BSD Zero Clause License.

## Disclaimer

Once you are familiar with the Quickstart Application, review the technology choices and the application design to determine what changes are needed.
These decisions are up to you. 
The CN Quickstart is a rapidly evolving work in progress.

## Docs and guides

You can find Quickstart documentation in the Canton Network documentation portal.

- [Exploring The Demo](https://docs.canton.network/appdev/quickstart/running-the-demo)
- [FAQ](https://docs.canton.network/appdev/faq)
- [Quickstart Reference](https://docs.canton.network/sdks-tools/reference-projects/cn-quickstart#cn-quickstart)
- [LocalNet](https://docs.canton.network/sdks-tools/development-tools/localnet): ports, Ledger API authentication and health checks
- [Version Compatibility Dashboard](https://docs.canton.network/shared/version-compatibility-dashboard): component versions running on DevNet, TestNet and MainNet

AI coding agents: see [AGENTS.md](AGENTS.md), or start from [llms.txt](https://docs.canton.network/llms.txt) or the [docs MCP server](https://docs.canton.network/shared/mcp-server).

### Technical documentation

- [Topology](sdk/docs/user/002-topology.md)
- [Featured App Rewards](sdk/docs/user/003-featured-app-rewards.md)

This project is rapidly enhanced, so please check back often for updates.

## Setup

Install these tools on the host before the first build. CI installs the same Node.js and pnpm versions, JDK, and dpm, and `pnpm qs build` runs Gradle and `dpm` on the host. This host install is the only supported setup.

The published [Quickstart installation guide](https://docs.canton.network/appdev/quickstart/prerequisites) documents a Nix and direnv install. This repository no longer ships a Nix flake, so use the host install below.

### Docker

Install Docker Engine 27.0.0 or newer and Docker Compose 2.27.0 or newer (`docker compose version`), and leave the daemon running. `qs doctor` rejects an older Docker client or an older Compose release. Give Docker at least 8 GB of memory. Install instructions are in the [Docker Engine documentation](https://docs.docker.com/engine/install/).

### Node.js and pnpm

Install Node.js 24.12.0 or a later 24.x release, from <https://nodejs.org/en/download> or with a version manager that reads `.nvmrc`, such as `nvm install`. Node.js runs the CLI, the backend, and their tests.

From the repository root, enable pnpm through Corepack, which ships with that Node.js version. Corepack then runs the pnpm version pinned in the `packageManager` field of `package.json`:

```bash
corepack enable pnpm
node --version
pnpm --version
```

The Corepack in Node.js 24.0 to 24.11 installs the pinned pnpm with the wrong entry point, and pnpm then fails with `Cannot find module .../bin/pnpm.cjs`. Corepack keeps that install after a Node.js upgrade. To repair it, upgrade Node.js, then run `corepack cache clean`.

`qs doctor` warns when `node` or `pnpm` is missing from `PATH` or fails, or when a version differs from its pin.

### JDK 21

Install a JDK 21 on the host and put `java` on `PATH`. CI installs Eclipse Temurin 21. `pnpm qs build` runs `./gradlew` on the host. The wrapper is Gradle 8.8 (`quickstart/gradle/wrapper/gradle-wrapper.properties`), which runs on JDK 21 and JDK 22. `qs doctor` runs `java -version` and warns when Java is missing or the major version is outside that range.

When `JAVA_HOME` is set, point it at this JDK. `quickstart/gradlew` uses `JAVA_HOME` when that variable is set, and otherwise looks up `java` on `PATH`.

Eclipse Temurin 21 builds are listed at <https://adoptium.net/temurin/releases/?version=21>.

```bash
java -version
```

### dpm

The installer installs Daml SDK 3.7.6 through dpm. Put the `dpm` binary on `PATH`. 3.7.6 is the SDK version CI installs (`.github/actions/setup/install-dpm/install-dpm.sh`) and the `sdk-version` in `quickstart/daml/licensing/daml.yaml`. CI runs the same installer below and checks the SDK tarball checksum. `pnpm qs build` runs `dpm build --all`.

```bash
curl -fsSL https://get.digitalasset.com/install/install.sh | sh -s 3.7.6
```

The installer writes dpm under `~/.dpm` by default. Add `~/.dpm/bin` to `PATH`, then check the active SDK version:

```bash
dpm version --active
```

That prints `3.7.6`. `dpm --version` prints the dpm CLI version, a different number (for example `1.0.x`). `qs doctor` runs `dpm version -o json` in `quickstart/daml/licensing`, or `$DPM_PATH version -o json` when `DPM_PATH` is set, and reports the active SDK version as `Daml SDK`. In that directory the active SDK is the package's `sdk-version`. Doctor warns when that SDK is not installed. It also runs `dpm --version` and reports that CLI version on a separate `dpm CLI` line.

### Check the install

From the repository root, with `node` and `pnpm` already on `PATH`:

```bash
pnpm install --frozen-lockfile
pnpm qs doctor
```

`qs` is the Quickstart command line in `quickstart/cli`. It needs the workspace packages, and `pnpm qs` installs them first when they are missing or out of date. A Docker or Compose failure in doctor exits non-zero. A missing dpm or JDK is a warning, and `pnpm qs build` needs both.

## Quickstart

To start the application, from the repository root, with the tools above on `PATH`:

```bash
# Host tools from the Setup section must already be on PATH.
# The CLI imports these workspace packages.
$ pnpm install --frozen-lockfile

# Setup your quickstart environment
$ pnpm qs setup

# Build the application
$ pnpm qs build

# Start the application and Canton services
$ pnpm qs start

# In a separate shell - run a Canton Console for the App Provider
$ pnpm qs console

# In a separate shell - run Daml Shell
$ pnpm qs shell
```

`pnpm qs` works from the repository root and from `quickstart/`. Inside a workspace package with its own `package.json`, such as `quickstart/frontend`, use `pnpm -w qs` instead.
An assistant helps set up deployment when running `pnpm qs start` for the first time. 
You can choose to run the application in standard mode or test mode and with or without OAUTH2. 
You may change this later by running `pnpm qs setup`.

### Select the backend

Quickstart runs the Java backend by default. To run the TypeScript backend with Node.js instead, add this line to `quickstart/.env.local`, which `pnpm qs setup` creates, and run `pnpm qs start`:

```bash
BACKEND=ts
```

Every later command, such as `pnpm qs restart backend` or `pnpm qs build`, then uses the same backend. You can also pass it for one command, as in `BACKEND=ts pnpm qs start`, but a later command without it goes back to Java. `pnpm qs start` and `pnpm qs restart backend` print the backend they use.

The frontend URL is [http://app-provider.localhost:3000](http://app-provider.localhost:3000) with either backend. To check which backend is running:

```bash
docker inspect --format '{{index .Config.Labels "quickstart.backend"}}' backend-service
curl -fsS http://app-provider.localhost:3000/api/feature-flags
```

`docker inspect` prints the `quickstart.backend` label of the backend container, `java` or `ts`. It prints nothing for a container started before the label existed; `pnpm qs stop` and `pnpm qs start` replace it. `curl` succeeds once the backend answers through Nginx, and prints the auth mode, for example `{"authMode":"oauth2"}`. Both backends serve it without a login.

To switch, run `pnpm qs stop`, change `BACKEND`, then `pnpm qs start`. `pnpm qs stop` keeps the LocalNet volumes. `pnpm qs start` refuses to start one backend while the other one's container exists.

## Featured App Rewards

The Canton Network pays apps in Canton Coin for the traffic they bring. Quickstart has this on by default: LocalNet pays rewards by traffic, and onboarding makes the App Provider a featured app. Set `APP_REWARDS=off` in `quickstart/.env.local` before the first start, and the App Provider won't be featured, so it earns no app rewards.

With the TypeScript backend (`BACKEND=ts`), the App Provider's **Rewards** page lists the licensing steps of the last 30 minutes, with the App Provider's part in each and the traffic it counted. It also shows each round's coupon: waiting, issued, minted or expired.

[Featured App Rewards](sdk/docs/user/003-featured-app-rewards.md) explains what earns, how to see it working, and what changes on other networks.

## LocalNet only

If you only need a running network, for example to deploy and test your own Daml code, start LocalNet without the Quickstart application.
This needs Docker, `git`, and [Node.js and pnpm](#setup): no `pnpm qs setup`, no `pnpm qs build`, and no JDK or dpm.
`qs localnet start|stop|clean|status` reads `LOCALNET_DIR` and `MODULES_DIR` from the shell, `.env` and `.env.local` like every other `qs` command.
Compose settings such as `COMPOSE_PROJECT_NAME`, `HOST_BIND_IP` and `DB_PORT` come only from the shell, because this stack does not load `.env` or `.env.local`.
`qs localnet start` fetches the pinned Splice LocalNet tree from `quickstart/links.csv` into `quickstart/.cache/localnet/<sha>/` on first use; offline users can set `LOCALNET_DIR` to an existing copy.
The other actions never fetch, so you can stop or clean LocalNet offline.

```bash
$ pnpm install --frozen-lockfile

# Start the super validator with the synchronizer, plus the App Provider and App User validators
$ pnpm qs localnet start

# Show container status
$ pnpm qs localnet status

# Stop LocalNet and keep its data, or stop it and remove its data
$ pnpm qs localnet stop
$ pnpm qs localnet clean
```

Each validator's JSON Ledger API is at `http://localhost:<prefix>975`: `2975` for the App User, `3975` for the App Provider and `4975` for the Super Validator.
Requests need a JWT signed with HS256 and the secret `unsafe`, with audience `https://canton.network.global` and subject `ledger-api-user`.
See [LocalNet](https://docs.canton.network/sdks-tools/development-tools/localnet) for health checks, a token example, and how to change ports that are already in use, for example `DB_PORT` if PostgreSQL already runs on port 5432.

Don't run `pnpm qs localnet start` and `pnpm qs start` at the same time: both use the same ports.

LocalNet's Postgres data directory is `/var/lib/postgresql` (Postgres 18). A volume created by an older LocalNet will not start; run `pnpm qs localnet clean` before starting again.

## Versions

This project builds and runs with these versions:

| Component | Version | Pinned in |
|---|---|---|
| Splice (the LocalNet images and files) | `0.11.0` | `SPLICE_VERSION` in `quickstart/.env` and the matching commit in `quickstart/links.csv` |
| Canton ledger API (the libraries the Java backend builds against) | `3.8.1` | `DAML_RUNTIME_VERSION` in `quickstart/.env` |
| Daml SDK | `3.7.6` | `sdk-version` in each `daml.yaml` and `.github/actions/setup/install-dpm/install-dpm.sh` |
| PQS | `3.8.0` | `PQS_VERSION` in `quickstart/.env` and `quickstart/docker/modules/devnet/compose.env` |
| daml-shell | `3.7.1` | `SHELL_VERSION` in `quickstart/docker/modules/daml-shell/compose.env` |
| Java codegen (transcode) | `3.7.2` | `transcode` in `quickstart/buildSrc/src/main/kotlin/Dependencies.kt` |

These follow DevNet.
These can still differ from the versions running on DevNet, TestNet and MainNet.
Before you deploy to a shared network, check the [Version Compatibility Dashboard](https://docs.canton.network/shared/version-compatibility-dashboard).

## Debugging TL;DR

If a container fails to start, there are a few things to try:

- Ensure Docker Compose is configured to allocate enough memory. The recommended minimum total memory is 8 GB.
- Start fresh with `pnpm qs clean all` and then manually delete all Docker images and volumes.

**Note**: `pnpm qs build` runs Gradle on the host, so the host needs a JDK 21. `qs doctor` checks the `java` on `PATH`, and it checks that the active Daml SDK is installed with `dpm version -o json`. `quickstart/gradlew` uses `JAVA_HOME` when that variable is set, and otherwise uses `java` on `PATH`. Those lookups can select different installations. Doctor can accept the `java` on `PATH` while Gradle fails because `JAVA_HOME` is an invalid directory, or while Gradle runs a different JDK. Point `JAVA_HOME` at the same JDK 21, or leave it unset. The Java `backend-service` image in `quickstart/docker/backend-service/compose.java.yaml` is `eclipse-temurin:${JAVA_VERSION}`, and `quickstart/.env` sets `JAVA_VERSION=21-jdk`. That container runs the distribution Gradle already built.

If you need assistance, please follow these directions from the repository root to gather the log information needed for debugging:
1. `pnpm qs setup`              # optional
2. `pnpm qs clean all`          # remove data from prior runs
3. `pnpm qs start`              # start the system, then reproduce the problem
4. `pnpm qs logs --capture`     # copy the logs of every container to `quickstart/logs`
5. `tar -czvf <your file name with .tar.gz> quickstart/logs`  # gather the content of the `quickstart/logs` directory into a file


## Available commands

Run `pnpm qs --help` to list every command, and `pnpm qs <command> --help` for its arguments and options.

## Topology

Quickstart is built on top of https://github.com/hyperledger-labs/splice/tree/main/cluster/compose/localnet. Check the [LocalNet documentation](https://docs.canton.network/sdks-tools/development-tools/localnet) for more information about Splice LocalNet.

This diagram summarizes the relationship of services that are started as part of `pnpm qs start`. The `canton` and `splice` services are configured to serve multiple logically separate components (each component represented with a box in the diagram) from a single container to reduce resource consumption. Similarly the `postgres` service contains multiple databases required by Quickstart services. One `nginx` service is used as proxy for all Quickstart services that needs one except for `keycloak` that has its own `nginx-keycloak` as it needs to be ready before other services start. The focus of `Canton Network Quickstart` is to provide a development environment for App Providers.

![QS Topology](sdk/docs/images/qs-topology.drawio.png)

For more information and detailed diagrams, please refer to the [Topology](sdk/docs/user/002-topology.md) documentation.

## Accessing frontends

After starting the application with `pnpm qs start` you can access the following UIs:

### Application UIs

- **App User ANS UI**
    - **URL**: [http://ans.localhost:2000](http://ans.localhost:2000)
    - **Description**: Interface for registering names.

- **App Provider ANS UI**
    - **URL**: [http://ans.localhost:3000](http://ans.localhost:3000)
    - **Description**: Interface for registering names.

- **Application user frontend**
  - **URL**: [http://app-provider.localhost:3000](http://app-provider.localhost:3000)
  - **Description**: The main web interface of the application.

- **App user wallet UI**
  - **URL**: [http://wallet.localhost:2000](http://wallet.localhost:2000)
  - **Description**: Interface for managing user wallets.

- **App provider wallet UI**
  - **URL**: [http://wallet.localhost:3000](http://wallet.localhost:3000)
  - **Description**: Interface for managing user wallets.

### Super Validator UIs (if LocalNet enabled via `pnpm qs setup`)

- **Super Validator web UI**
  - **URL**: [http://sv.localhost:4000](http://sv.localhost:4000)
  - **Description**: Interface for super validator functionalities.

- **Scan Web UI**
  - **URL**: [http://scan.localhost:4000](http://scan.localhost:4000)
  - **Description**: Interface to monitor transactions.

  > **Note**: `LocalNet` rounds may take up to 6 rounds (about 10 minutes) to display in the scan UI.

The `*.localhost` domains will resolve to your local host IP `127.0.0.1`.

## External Token Transfers

For external integrations requiring token transfers, the system uses Registry API endpoints rather than direct contract queries. 
Unlike direct contract access, external token transfers are handled through Registry API endpoints exposed by the Scan app.

**LocalNet Endpoint:**
Transfer Factory: `http://scan.localhost:4000/registry/transfer-instruction/v1/transfer-factory`

## Exploring Quickstart Docker Compose

Before exploring advanced topics, we recommend familiarizing yourself with the core components of the Licensing Model Workflow within Quickstart. 
In particular, the implementation of the `backend-service` serves as an excellent entry point.

If you have already explored the Quickstart web UI and would now like to understand how the Quickstart Docker Compose configuration is orchestrated, start by running a simple setup using `pnpm qs setup` with OAuth2 disabled. Then, execute the following command to inspect the resolved configuration for the backend service:

```bash
pnpm qs compose config | yq eval '.services.backend-service'
```

This command outputs a configuration similar to the example below:

```yaml
command:
  - /app/start.sh
container_name: backend-service
depends_on:
  pqs-app-provider:
    condition: service_started
    required: true
  splice-onboarding:
    condition: service_healthy
    required: true
environment:
  _JAVA_OPTIONS: -XX:-UseCompressedOops -Xms512m -Xmx700m
  AUTH_APP_PROVIDER_BACKEND_USER_NAME: app-provider-backend
  BACKEND_PORT: "8080"
  LEDGER_HOST: canton
  LEDGER_PORT: "3901"
  POSTGRES_DATABASE: pqs-app-provider
  POSTGRES_HOST: postgres
  POSTGRES_PASSWORD: supersafe
  POSTGRES_PORT: "5432"
  POSTGRES_USERNAME: cnadmin
  SPRING_PROFILES_ACTIVE: shared-secret
  VALIDATOR_URI: http://splice:3903/api/validator
image: eclipse-temurin:17.0.12_7-jdk
labels:
  description: 'Backend service supporting the Quickstart Licensing workflow. Note: The APP_PROVIDER_PARTY environment variable is dynamically resolved at runtime before the main process is initiated.'
mem_limit: "1073741824"
networks:
  default: null
ports:
  - mode: ingress
    target: 8080
    published: "8080"
    protocol: tcp
volumes:
  - type: bind
    source: /repositories/cn-quickstart/quickstart/backend/build/distributions/backend.tar
    target: /backend.tar
    bind:
      create_host_path: true
  - type: bind
    source: /repositories/cn-quickstart/quickstart/docker/backend-service/start.sh
    target: /app/start.sh
    bind:
      create_host_path: true
  - type: volume
    source: onboarding
    target: /onboarding
    volume: {}
working_dir: /app
```

This configuration demonstrates how the `backend-service` relies on the Quickstart-provided infrastructure. Quickstart automates much of the local environment setup for LocalNet, allowing you to prioritize application development. As you progress toward deployment and explore cloud orchestration, a deeper grasp of service configuration is invaluable. For now, consider these services a ready-to-use infrastructure foundation.

Then explore `register-app-user-tenant`, the service that registers AppUser tenants to the `backend-service`. This allows end users from the AppUser organization to log in and quickly start the web UI. That, in turn, ties the AppUser Identity Provider to the AppUser primary party ID. If the end user is logged in through this Identity Provider, the user can then act as the AppUser primary party. The `register-app-user-tenant` service utilizes functionality provided by the `splice-onboarding` module to make the task as simple as possible.

This step can also be performed manually through the web UI if you log in to Quickstart as `app-provider` and navigate to the tenants tab. At that tab, you can also see a list of registered tenants and verify that the `AppUser` tenant was automatically pre-registered for you by `register-app-user-tenant`.

Once you run `pnpm qs demo install-request`, the `docker/create-app-install-request` service executes a script that initiates the Licensing workflow on behalf of the `app-user`. This script leverages the capabilities of the `splice-onboarding` module to streamline the process. In a production environment, the initial Licensing workflow step would be executed by submitting a command to the AppUser Participant Node, potentially supported by a dedicated web UI within the AppUser infrastructure.

### Authorization

Quickstart support to different authorization modes:
- **oauth2** (default)
- **shared-secret**
See Splice LocalNet documentation for the shared-secret mode which is default Splice LocalNet auth mode.

#### OAuth2 mode - keycloak setup
To perform operations such as creating AppInstallRequest and renewing License, users must be authenticated and authorized. 
The endpoints that perform these operations are protected by OAuth2 Authorization Code Grant Flow. 
GRPC communication between the backend service and participant is secured by OAuth2 Client Credentials Flow.

In OAuth2 mode, Quickstart starts a local multi-tenant instance of [keycloak](https://www.keycloak.org/).
 Two registered tenants are `AppProvider` and `AppUser`. Tenants have pre-configured users `app-provider` and `app-user`, as well as clients needed for validator, wallet, pqs, frontend, and backend service. Pre-configured users, clients, and realms are imported from the `docker/compose/modules/keycloak/conf/data` folder on Keycloak startup. The configuration in that folder is exported from the Keycloak instance after manual configuration via [Keycloak Administration Console](http://keycloak.localhost:8082/admin/master/console/) by running commands
```
/opt/keycloak/bin/kc.sh export --dir=/opt/keycloak/data/import --realm AppUser --optimized
/opt/keycloak/bin/kc.sh export --dir=/opt/keycloak/data/import --realm AppProvider --optimized
```
Pre-configured users, clients and realms are used directly in Quickstart components and via environment variables. Each component, module or backend-service refers to the pre-configured values in its environment variables. e.g. `docker/modules/keycloak/env/app-provider/on/oauth2.env`, `docker/backend-service/onboarding/env/oauth2.env`

#### Backend service tenant registration
Only the end users from an organization registered using endpoint `http://backend-service:${BACKEND_PORT}/admin/tenant-registrations` can log into the Quickstart web UI. 
The `AppUser` organization is registered on the Quickstart startup by calling the registration script in the `register-app-user-tenant` Docker container.

# Port mappings

Every published port binds to `127.0.0.1`: LocalNet, the backend, Keycloak, the JVM debug port, and the DevNet module. Set `HOST_BIND_IP` to choose another address, for example `HOST_BIND_IP=0.0.0.0`. That publishes those ports on all interfaces, including the participant Admin APIs, which LocalNet leaves unauthenticated.

## Web UIs

| Service | Port | URL Pattern | Description |
|---------|------|-------------|-------------|
| App User UI | 2000 | `*.localhost:2000` | App User wallet & ANS interfaces |
| App Provider UI | 3000 | `*.localhost:3000` | App Provider & application frontend |
| SV UI | 4000 | `*.localhost:4000` | Super Validator, Scan & SV web UIs |
| Swagger UI: External | 9090 | `localhost:9090` | API documentation browser (host access) |
| Swagger UI: Internal | 8080 | - | API documentation browser (container) |

## Application services

| Service | Port | Description |
|---------|------|-------------|
| Backend Service | 8080 | Spring Boot backend for Licensing workflow |
| Backend Debug (JVM) | 5005 | Remote JVM debugging (when `DEBUG_ENABLED=true`) |

## Canton Participant Ledger API

| Role | Port | Description |
|------|------|-------------|
| SV Participant | 4901 | Super Validator Ledger API |
| App Provider Participant | 3901 | App Provider Ledger API |
| App User Participant | 2901 | App User Ledger API |

## Canton Participant admin API

| Role | Port | Description |
|------|------|-------------|
| SV Participant | 4902 | Super Validator Admin API |
| App Provider Participant | 3902 | App Provider Admin API |
| App User Participant | 2902 | App User Admin API |

## Canton JSON API (HTTP Ledger API)

| Role | Port | Description |
|------|------|-------------|
| SV Participant | 4975 | Super Validator JSON API |
| App Provider Participant | 3975 | App Provider JSON API |
| App User Participant | 2975 | App User JSON API |

## Splice Validator admin API

| Role | Port | Description |
|------|------|-------------|
| SV Validator | 4903 | Super Validator Admin API |
| App Provider Validator | 3903 | App Provider Validator Admin API |
| App User Validator | 2903 | App User Validator Admin API |

## Database

| Service | Port | Description |
|---------|------|-------------|
| PostgreSQL | 5432 | Multi-database PostgreSQL instance |

## Authentication (When OAuth2 enabled)

| Service | External port | Internal port | Description |
|---------|--------------|---------------|-------------|
| Keycloak (via nginx) | 8082 | 8082 | Identity Provider for OAuth2 |
| Keycloak Health | - | 9000 | Internal health check endpoint |

## Port suffix scheme

Quickstart uses a port suffix scheme for participant/validator services:

| Suffix | Service type |
|--------|-------------|
| 901 | Ledger API |
| 902 | Admin API |
| 903 | Validator Admin API |
| 961 | gRPC Health Check |
| 975 | JSON API |
| 900 | HTTP Health Check |

**Prefix convention:**
- `4xxx` = Super Validator (SV)
- `3xxx` = App Provider
- `2xxx` = App User

## Localhost domain mappings

| URL | Port | Service |
|-----|------|---------|
| http://wallet.localhost:2000 | 2000 | App User Wallet UI |
| http://ans.localhost:2000 | 2000 | App User ANS UI |
| http://wallet.localhost:3000 | 3000 | App Provider Wallet UI |
| http://ans.localhost:3000 | 3000 | App Provider ANS UI |
| http://app-provider.localhost:3000 | 3000 | Application Frontend |
| http://sv.localhost:4000 | 4000 | SV Web UI |
| http://scan.localhost:4000 | 4000 | Scan Web UI |
| http://keycloak.localhost:8082 | 8082 | Keycloak Admin Console |
| http://app-provider.localhost:5173 | 5173 | Vite Dev Server (development) |

# Docker Compose-based development for LocalNet
Quickstart leverages Docker Compose for modular development. 
Instead of relying on a single extensive docker-compose.yaml file, this approach orchestrates multiple compose files and corresponding environment files for each Quickstart module. 
Splice LocalNet is fetched from the commit pinned in `quickstart/links.csv` into the git-ignored cache `quickstart/.cache/localnet/<sha>/`, with QuickStart-specific overrides layered from `docker/modules/localnet-overrides/`.
`qs` assembles the Docker Compose commands from Splice LocalNet, Quickstart modules, and Quickstart-specific compose and environment files, arranged in an order that respects the interdependencies of the various components.

Some modules (e.g., Keycloak) are optional and can be toggled on or off based on your selections made during `pnpm qs setup`. 
When the Docker Compose command is executed, it merges all specified Compose YAML files in the order they appear on the command line. 
Likewise, the environment is built by applying each environment file in sequence; if the same variable is defined in multiple files, the value from the later file will overwrite the previous ones.

The `splice-onboarding` module supports two distinct operational modes. 
Initially, it performs a one-time setup procedure for Canton, Splice and modules. 
This initialization includes creating a ledger user and assigning necessary permissions. 
Developers can customize this process by specifying DAR files (and mounting it to file in `/canton/dars` in `splice-onboarding`) for ledger upload, custom shell scripts, or environment variables through their project’s `compose.yaml` file. 
For example:

```yaml
splice-onboarding:
  env_file:
    - ./docker/backend-service/onboarding/env/${AUTH_MODE}.env
  volumes:
    - ./docker/backend-service/onboarding/onboarding.sh:/app/scripts/on/backend-service.sh
    - ./daml/licensing/.daml/dist/quickstart-licensing-0.0.1.dar:/canton/dars/quickstart-licensing-0.0.1.dar
```

Developers may want to leverage the `splice-onboarding` module to execute custom onboarding scripts once all dependent services are operational (for instance, the `register-app-user-tenant` script) or to initialize specific workflows (such as scripts defined in `/docker/create-app-install-request/compose.yaml`).

By integrating this approach, developers can leverage prepopulated environment variables, such as `APP_PROVIDER_PARTY` and other authentication-related settings, while also accessing a suite of tools bundled with the `splice-onboarding` container. 
These tools, including utilities like curl, jq, and jwt-cli, together with an library of shell functions found in `docker/modules/splice-onboarding/docker/utils.sh` that demonstrate on how to utilize JSON Ledger API HTTP endpoints effectively. 
This comprehensive setup facilitates the achievement of necessary functionality with minimal additional configuration.

Utilizing Docker Compose’s [merge mechanism](https://docs.docker.com/compose/how-tos/multiple-compose-files/merge/), developers have complete control over the configuration. 
They can add any settings by providing a custom `compose.yaml` (which is usually the first file processed in the Docker Compose command) or by appending a `compose.override.yaml` file at the end to override default configurations defined by Splice LocalNet or Quickstart modules.

Please note that while Quickstart is designed to streamline local development, deploying to production requires additional considerations. 
In the Quickstart demo, the `splice-onboarding` component facilitates initialization, onboarding, and the execution of scripts that drive the demonstration workflows. 
However, this component is not intended for use in a production environment. 
In a production-grade environment, you would typically utilize an orchestration framework such as Kubernetes and replace certain automated configurations with controlled, manual configuration steps. 
This approach enhances security and clearly separates services in line with enterprise standards.

### Modules

The Quickstart repository includes modular components that can be reused in developer projects outside of Quickstart. 
These modules are located in the `docker/modules` directory by default, however, they can be sourced from any directory by setting the `MODULES_DIR` environment variable accordingly.

Splice LocalNet is a special module fetched on demand from the [Splice repository](https://github.com/canton-network/splice/tree/main/cluster/compose/localnet) at the commit pinned in `quickstart/links.csv` into `quickstart/.cache/localnet/<sha>/`. QuickStart-specific customizations belong in `docker/modules/localnet-overrides/` (`compose.yaml`, `localnet.env`, and optional `patches/*.patch`). When `MODULES_DIR` is set, `qs` reads them from `$MODULES_DIR/localnet-overrides/` instead. You can also point `LOCALNET_DIR` at an existing local copy.

Each module provides specific functionality and may depend on other modules. The currently supported modules are:

- **keycloak** (optional): Adds support for OAuth2 authorization to Splice LocalNet.
- **splice-onboarding**: Provides onboarding capabilities, including a collection of tools, resolved environment settings, and shell scripts for calling JSON Ledger API HTTP endpoints.
- **pqs**: Offers preconfigured PQS instances for Splice LocalNet participants.
- **daml-shell**: A standalone module that enables launching Daml Shell. By default, it connects to the pqs-app-provider’s Postgres database.

### Docker Profiles
Docker profiles are used in both Splice LocalNet and Quickstart to enable or disable specific functionalities. Each module can support multiple profiles. 
For example, Splice LocalNet defines the following five profiles:
- **app-provider**
- **app-user**
- **sv**
- **swagger-ui**
- **console**

The `console` module runs as a standalone container, while the other modules start by default unless explicitly disabled (e.g., by omitting the profile flag such as --profile app-provider). 
In some implementations, modules rely on environment variables to determine the active profiles. 
In these cases, you should set the corresponding environment variable—such as APP_PROVIDER_PROFILE—to either "on" or "off". This approach is necessary because Docker does not inherently expose profile configuration details within the Docker Compose file or inside the container environments.

### Environment

There are two distinct types of environment files:

- Files used primarily for Docker Compose configuration.
- Files intended for Docker container environment settings.

The first category includes files such as `.env`, `.env.local`, `${LOCALNET_DIR}/env/common.env`, and any `compose.env` files from the modules. The second category encompasses the remaining files found under `${LOCALNET_DIR}/env` as well as the `env` directories within the modules.

In the Docker container environment files, you can reference variables defined in the Docker Compose environment. Simply declare a variable as `VAR=${VAR}` to ensure that the value from the Docker Compose environment is available within the container.


### Dynamic Configuration

In certain situations, it is necessary to share runtime information between services. For instance, in the case of the `backend-service`, the environment variable `APP_PROVIDER_PARTY` is mandatory. In a production-like environment, this information would typically be provided manually by a system administrator. The party ID becomes available only after the complete initialization of Canton/Splice. To automate this process, one might consider retrieving the party ID by querying the JSON Ledger API HTTP endpoint; however, adding extra environment variables to support JWT token retrieval for this purpose could clutter the backend service configuration.

A preferable solution is to leverage the existing `splice-onboarding` service, which already possesses the appropriate environment and tools to perform this task. By mounting a custom script into the splice-onboarding container (for example, mapping `./docker/backend-service/onboarding/onboarding.sh` to `/app/scripts/on/backend-service.sh`), the splice-onboarding service executes the script (or any script located in the `/app/scripts/on/` directory) at the conclusion of its initialization routine.

Within the script, the acquired information can be shared with the backend service as follows:
```
  share_file "backend-service/on/backend-service.sh" <<EOF
  export APP_PROVIDER_PARTY=${APP_PROVIDER_PARTY}
EOF
```
In this context, `share_file` is a utility function that writes the provided content (the second argument) to the specified file (the first argument) on the shared volume `onboarding`. This volume is also mounted in the `backend-service`, and the startup script (docker/backend-service/start.sh) sources the newly shared script prior to executing the main command of the backend service, thereby ensuring that the `APP_PROVIDER_PARTY` environment variable is available to the service.

## Local Development

### Frontend

#### Restart frontend
Run:
```bash
pnpm qs restart frontend
```
This command restarts the frontend and handles any required rebuilds.

#### Vite development
Use Vite's hot-module reloading for fast UI iteration:

```bash
pnpm qs dev frontend --start
```
or, if Quickstart is already running:
```bash
pnpm qs dev frontend
```
Open the app at: http://app-provider.localhost:5173

Note: Use the same host/port so OAuth redirects (Keycloak) continue to work.

#### Debugging in VS Code
Create or update quickstart/frontend/.vscode/launch.json with:

```json
{
  "version": "0.2.0",
  "configurations": [
    {
      "name": "Vite: Chrome Debug",
      "type": "chrome",
      "request": "launch",
      "url": "http://app-provider.localhost:5173",
      "webRoot": "${workspaceFolder}/quickstart/frontend/src"
    }
  ]
}
```

This launches Chrome against the Vite server and maps breakpoints to your source files. If you change user sessions (login/logout) or Keycloak redirects occur, reload the page so VS Code can resolve sources.

### Backend service

#### Restart backend
Run:
```bash
pnpm qs restart backend
```
This command restarts the backend, handles dependent services (e.g., register-app-user-tenant), and rebuilds the service if needed.

#### Debug backend service
Enable remote JVM debugging by setting:
```bash
export DEBUG_ENABLED=true
pnpm qs restart backend
```
This opens port 5005. Use the following JVM agent options for your remote debugger:
```
-agentlib:jdwp=transport=dt_socket,server=y,suspend=n,address=*:5005
```
Configure your IDE (IntelliJ, VS Code) to attach to port 5005 for step-through debugging.

Example in IntelliJ Idea
![remote-debug-settings](sdk/docs/images/remote-debug-settings.png)

### Viewing logs
Install [lnav](https://lnav.org/downloads) 0.13.0 or later, then run:
```bash
pnpm qs logs --open
```
This shows the logs of every container as one timeline, and follows them until you press `q`. It starts with `INFO` and above, without the lines that Canton and Splice repeat every few seconds. In lnav, type:

| Command | Shows |
| --- | --- |
| `:set-min-log-level debug` | Everything, including `DEBUG`. |
| `\|qs-trace <trace-id>` | One request across the backend, Canton and Splice. With the TypeScript backend, the UI shows the trace ID in its error messages. |
| `;SELECT * FROM qs_commands` | The ledger commands that the TypeScript backend sent, and how each one ended. |
| `;SELECT * FROM qs_errors` | Every warning and error, with its trace ID. |
| `\|qs-view` | The view that you started with. |

`pnpm qs logs --capture` copies the same logs to `quickstart/logs` without opening them. `qs start` does this too, and so do `qs stop` and `qs clean` before they delete the containers. You can then read the logs of a stack that no longer exists.

Docker keeps the last 200 MB of the Canton logs, about 25 minutes, and as much of the Splice logs. See [`quickstart/config/lnav`](quickstart/config/lnav/README.md) for the lnav setup.

[Debugging and troubleshooting with lnav](sdk/docs/sharable/sdk/quickstart/operate/lnav-in-cn.rst) follows a failed command from the UI to its cause in Canton.




## License

**You may use the contents of this repository in parts or in whole according to the `0BSD` license.**

Copyright &copy; 2026 Digital Asset (Switzerland) GmbH and/or its affiliates

> Permission to use, copy, modify, and/or distribute this software for
> any purpose with or without fee is hereby granted.
>
> THE SOFTWARE IS PROVIDED “AS IS” AND THE AUTHOR DISCLAIMS ALL
> WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES
> OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE
> FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY
> DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN
> AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT
> OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
