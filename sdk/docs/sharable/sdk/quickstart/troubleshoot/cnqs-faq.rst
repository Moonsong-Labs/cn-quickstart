.. _quickstart-faq:

=================================
Canton Network App Quickstart FAQ
=================================

**Contents**

`CN App Quickstart Frequently Asked Questions <#cn-qs-frequently-asked-questions>`__

   `System requirements & setup <#system-requirements-setup>`__

   `Common issues & troubleshooting <#common-issues-troubleshooting>`__

   `Development & testing <#development-testing>`__

   `Infrastructure & environment <#infrastructure-environment>`__

   `Best practices & common
   pitfalls <#best-practices-common-pitfalls>`__

   `Database & query access <#database-query-access>`__

`CN App Quickstart qs command reference <#qs-command-reference>`__

   `UI opening commands <#ui-opening-commands>`__

`LocalNet URLs <#localnet-urls>`__

**CN App Quickstart Frequently Asked Questions**
================================================

**System requirements & setup**
-------------------------------

**Have the best technologies been selected for the CN App Quickstart?**

The Quickstart is designed to help teams become familiar with Canton Network (CN) application development by providing scaffolding to kickstart development.
Quickstart is intended to be incrementally extended by you to meet your specific business needs.
Once you are familiar with the Quickstart, please review the technology choices and the application design to determine what changes are needed - technology and design decisions are ultimately up to you.
Please be aware that the Canton Network Application Quickstart (CN App Quickstart) is a rapidly evolving work in progress.

**What are the minimum system requirements to run CN App Quickstart LocalNet?**

The CN App Quickstart requires Docker Desktop with at least 8 GB of memory allocated to run ``LocalNet`` properly.

**Which browsers are supported for running CN App Quickstart?**

Chromium browsers such as Chrome, Edge, and Firefox are recommended.
Safari has known issues with local URLs and should be avoided.
You may also use the same browser with one user in incognito mode and the other in standard mode.

**How should I test Participant and User interactions on LocalNet?**

For testing multiple users, use separate browsers or one browser in standard mode and another in incognito to avoid session/cookie interference.

**Where can I install CN App Quickstart dependencies?**

Install them on the host: Docker with Docker Compose, Node.js with pnpm, a JDK 21, and dpm.
The `Setup section of the repository README <https://github.com/digital-asset/cn-quickstart#setup>`__ lists the versions and install commands.
From the repository root or ``quickstart/``, ``pnpm qs doctor`` reports a missing or mismatched tool.

**Why can't the JVM download through my corporate proxy?**

CN, PQS, Daml Shell and other CN App Quickstart related services run on a user-supplied JVM.
CN App Quickstart assumes that you have access to JVM v17+ with access to the internet.
If your organization operates behind a web proxy then JVM may not have automatic knowledge of the corporate certificate.
In these instances, JVM must be instructed to trust the certificate.
Request your corporate CA from your organization’s tech administrator and import it into the trust store of the JDK on your ``PATH``.

**Should I build with qs or gradle?**

The gradle daemon has been disabled to prevent parallel processing of transcodegen.

Gradle tasks had been known to create order and concurrency issues which caused files to get cleaned too early.
Always prefer to use the ``pnpm qs`` commands.

**What Daml SDK version should I use?**

Please refer to the `MainNet <https://docs.dev.sync.global/app_dev/overview/version_information.html>`__ 
and `TestNet <https://docs.test.sync.global/app_dev/overview/version_information.html>`__ 
Splice documentation for guidance regarding version information.

**How do I obtain Splice contract DAR files?**

All Splice DARs are available in the `Splice repository <https://github.com/hyperledger-labs/splice/tree/main/daml/dars>`__.

**What version of the Java SDK does the CN Quickstart use?**

The CN App Quickstart uses Java SDK version ``Eclipse Temurin JDK version 21``.
The Java SDK runs within the Docker container.

This information is specified in ``quickstart/compose.yaml`` and ``.env``, respectively.

``quickstart/compose.yaml``

::

   services:
   backend-service:
      image: "eclipse-temurin:${JAVA_VERSION}"

``.env``

::

   JAVA_VERSION=21-jdk


**How do I resolve Docker containers that fail unexpectedly?**

Starting the CN App Quickstart while running Docker Desktop version 4.38.0 may result in java.lang.NullPointerException errors:

::

   2025-01-31 15:12:55,705 ERROR [41 lity] FixedSizeBlockingPool [] Pool object could not be added due to exception:
   java.lang.NullPointerException: Cannot invoke
   "jdk.internal.platform.CgroupInfo.getMountPoint()" because "anyController" is null [ ] Exception in thread "Native-Process-Pool-1-17"

This error indicates that ORDS containers (an Oracle web client in Java) cannot properly load during startup.

First, verify that you are not running Docker Desktop version 4.38.0 (181591).

To view the version number, open Docker Desktop. In the top menu, select **Docker Desktop -> About**.

.. image:: images/docker-desktop-v4390-about.png
   :alt: Docker Desktop version 4.39.0

If you are running Version 4.38.0 then upgrade Docker Desktop and make a new attempt.

If you’d like to learn more about this issue, visit `JDK Bug System <https://bugs.openjdk.org/browse/JDK-8348566>`__.

**Common issues & troubleshooting**
-----------------------------------

**How can I check if my CN App Quickstart deployment is running correctly?**

Use ``pnpm qs status`` to see all running containers and their health status.

**What should I do if containers show as "unhealthy" after startup?**

The most common cause is insufficient memory allocation to Docker. Try:

1. Increase Docker memory allocation to at least 8 GB

2. Run ``pnpm qs stop; pnpm qs clean all``

3. Restart with ``pnpm qs start``

**What should I do if I need to completely reset my environment?**

Execute the following commands in order:

1. ``pnpm qs stop``

2. ``pnpm qs clean all``

3. ``pnpm qs setup`` (to reconfigure environment options)

4. ``pnpm qs start``

**What should I do if a command stops with "Run qs setup first"?**

The command needs the ``.env.local`` file, and it does not exist yet.
Run ``pnpm qs setup`` to create the ``.env.local`` file.
In a terminal, ``pnpm qs build`` runs setup itself when no party hint is set.

**Development & testing**
-------------------------

**How do I access the Daml Shell for debugging?**

Run ``pnpm qs shell``.
This provides access to useful commands like:

-  ``active`` - shows summary of contracts

-  ``active quickstart:Main:Asset`` - shows Asset contract details

-  ``contract [contract-id]`` - shows full contract details

**How can I see application logs?**

Run ``pnpm qs logs --open`` to read the logs of every container as one timeline in ``lnav``.
See :ref:`quickstart-debugging-and-troubleshooting-lnav`.

To print them in the terminal instead, use ``pnpm qs logs`` or ``docker logs <container-name>``.

**Why do backend configurations disappear after restarting the backend service?**

Backend service configurations (including tenant registrations, application state, and service registrations) are stored in memory and lost when the service is restarts.
Run ``pnpm qs restart backend`` to rebuild and restart the backend service with configurations restored.

Persistent storage is in our roadmap, but has not been implemented yet.

**How can I resolve a backend build failure?**

Build failures may occur if the Daml SDK is not installed, corrupted, or if ``.env`` is misconfigured.
If you see errors on ``pnpm qs build`` such as:

::

   > Task :backend:extractProto FAILED

   FAILURE: Build failed with an exception.

   * What went wrong:
   Execution failed for task ':backend:extractProto'.
   > Could not resolve all files for configuration ':backend:protobuf'.
      > Could not find com.daml:ledger-api-proto:.
      Required by:
            project :backend

Then verify that the ``.env`` file contains an accurate daml SDK value in ``DAML_RUNTIME_VERSION=``.

**Infrastructure & environment**
--------------------------------

**What's the difference between LocalNet and DevNet deployment?**

``LocalNet`` runs everything locally including a Super Validator and Canton Coin wallet, making it more resource intensive but self-contained.

``DevNet`` is NOT included in the CN App Quickstart.
However, CN ``DevNet`` connects to actual decentralized Global Synchronizer infrastructure operated by Super Validators and requires whitelisted VPN access and connectivity.

For more information see the Project Structure Overview.

**What is ScratchNet?**

``ScratchNet`` is a persistent Canton Network environment that supports team collaboration while maintaining centralized control.
It fills the gap between a single-developer LocalNet (constrained by one laptop's resources) and a fully decentralized DevNet (maintained by Super Validators).
Development teams typically deploy ``ScratchNet`` on a shared server to enable longer-running instances with persistent data storage across development sessions.

**How can I find out the migration_id of DevNet?**

Go to https://sync.global/sv-network/ and look for the ``migration_id`` value.

**Do I need VPN access to use CN App Quickstart?**

No. VPN access is only required for ``DevNet`` connections.
The CN App Quickstart only provides a ``LocalNet`` deployment option, which does not require VPN access.

**What will I need when I am ready to connect to DevNet?**

To connect to CN ``DevNet`` you need access to a SV Node that is whitelisted on the CN. 
Contact your sponsoring Super Validator agent for connection information.

**How can I operate a ``DevNet`` node?**

Use the Docker compose ``DevNet`` `deployment from Splice <https://docs.dev.sync.global/validator_operator/validator_compose.html>`__.
We recommend using the Docker compose configuration for integration and long-term testing.

**Where do I start when I am ready to run an application on my node?**

Refer to the :externalref:`CN Utilities documentation <utility-prerequisites>` for application-specific deployment instructions with an example.
As a general rule, deploying an app on your node requires installing the application DARs. 
CN Utilities also includes an image that supports uploading the DARs within your cluster.

**How does my team gain access to an enterprise license?**

Get an Enterprise evaluation license by filling out our `contact form <https://www.digitalasset.com/contact-us?comments=I'm%20requesting%20access%20to%20jFrog>`__.
The evaluation license is good for six months and is renewable.
Please allow 24 hours for the request to be processed.
The evaluation license includes VPN access to ``DevNet``.

**How do I log in with Keycloak?**

The CN App Quickstart uses Keycloak for authentication when ``OAUTH2`` is enabled.
If you have issues with logging in with Keycloak credentials, you may begin troubleshooting by running ``pnpm qs status`` to verify the Keycloak service is running.

Keycloak should show healthy.

::

   keycloak   quay.io/keycloak/keycloak:26.1.0 "/opt/keycloak/bin/k…"
   keycloak   17 minutes ago Up 17 minutes (healthy) 8080/tcp, 8443/tcp, 9000/tcp

Keycloak credentials are set in ``oauth2.env`` with the following credentials:

::

   Username: AUTH_APP_USER_WALLET_ADMIN_USER_NAME (e.g. app-user)
   Password: AUTH_APP_USER_WALLET_ADMIN_USER_PASSWORD (e.g. abc123)

The Keycloak user must have the same ID as the ledger user’s ID.
This should be reflected in the default behavior.

**How can I begin using lnav with the Quickstart application on MacOS?**

Install ``lnav`` with ``brew install lnav``, then run ``pnpm qs logs --open`` while the application runs.

**Best practices & common pitfalls**
------------------------------------

**How should I handle multiple user testing in the local environment?**

Best practices include:

1. Use separate browsers for different users

2. Follow proper logout procedures between user switches

3. Be aware that even incognito mode in the same browser may have session interference

4. Consider using the ``pnpm qs`` commands for testing specific operations (e.g., ``pnpm qs demo install-request``)

**Database & query access**
---------------------------

**What's the recommended way to query ledger data?**

The Participant Query Store (PQS) is recommended for querying ledger data.

.. _qs-command-reference:

**CN App Quickstart qs command reference**
==========================================

Run ``pnpm install`` at the repository root once before the first ``pnpm qs`` command.
Run ``pnpm qs`` from the repository root or ``quickstart/``.
Inside a workspace package with its own ``package.json``, such as ``quickstart/frontend``, use ``pnpm -w qs`` instead.
Run ``pnpm qs --help`` to list the commands, and ``pnpm qs <command> --help`` for the options of one command.

+----------------------------------+------------------------------------------------+
| **Command**                      | **Description**                                |
+==================================+================================================+
| ``pnpm qs setup``                | Configure the local development environment.   |
|                                  | Writes the auth mode, party hint and test mode |
|                                  | to ``.env.local``.                             |
+----------------------------------+------------------------------------------------+
| ``pnpm qs doctor``               | Check Docker, Docker Compose and the local     |
|                                  | tools.                                         |
+----------------------------------+------------------------------------------------+
| ``pnpm qs build``                | Build frontend, backend, Daml model and Docker |
|                                  | images.                                        |
+----------------------------------+------------------------------------------------+
| ``pnpm qs build backend``        | Build the backend service.                     |
+----------------------------------+------------------------------------------------+
| ``pnpm qs build daml``           | Build the Daml model.                          |
+----------------------------------+------------------------------------------------+
| ``pnpm qs build frontend``       | Build the frontend application.                |
+----------------------------------+------------------------------------------------+
| ``pnpm qs build images``         | Build the Docker images.                       |
+----------------------------------+------------------------------------------------+
| ``pnpm qs start``                | Build, then start the application.             |
|                                  | ``--no-build`` skips the build.                |
+----------------------------------+------------------------------------------------+
| ``pnpm qs stop``                 | Stop the application.                          |
+----------------------------------+------------------------------------------------+
| ``pnpm qs restart``              | Restart the application services.              |
+----------------------------------+------------------------------------------------+
| ``pnpm qs restart backend``      | Build and restart the backend service.         |
+----------------------------------+------------------------------------------------+
| ``pnpm qs restart frontend``     | Build and restart the frontend application.    |
+----------------------------------+------------------------------------------------+
| ``pnpm qs restart <service>``    | Restart one Compose service.                   |
+----------------------------------+------------------------------------------------+
| ``pnpm qs status``               | Show status of Docker containers.              |
+----------------------------------+------------------------------------------------+
| ``pnpm qs logs``                 | Show logs of Docker containers. Name services  |
|                                  | to show only those.                            |
+----------------------------------+------------------------------------------------+
| ``pnpm qs logs -f``              | Follow logs of Docker containers.              |
+----------------------------------+------------------------------------------------+
| ``pnpm qs logs --open``          | Follow the logs of every container in          |
|                                  | ``lnav``.                                      |
+----------------------------------+------------------------------------------------+
| ``pnpm qs logs --capture``       | Copy the logs of every container to the        |
|                                  | ``logs/`` directory, then exit.                |
+----------------------------------+------------------------------------------------+
| ``pnpm qs compose config``       | Displays finalized configuration for each      |
|                                  | service started by ``pnpm qs start``. Dynamic  |
|                                  | environment variables e.g.                     |
|                                  | ``APP_PROVIDER_PARTY`` are resolved at run     |
|                                  | time and not included in this output.          |
+----------------------------------+------------------------------------------------+
| ``pnpm qs console``              | Start the Canton console. Connects to the      |
|                                  | running app provider, app-user, sv ledgers.    |
+----------------------------------+------------------------------------------------+
| ``pnpm qs shell``                | Start Daml Shell. Connects to the running      |
|                                  | application PQS database.                      |
+----------------------------------+------------------------------------------------+
| ``pnpm qs demo install-request`` | Submit an App Install Request from the App     |
|                                  | User participant node.                         |
+----------------------------------+------------------------------------------------+
| ``pnpm qs dev frontend``         | Run the Vite dev server. ``--start`` starts    |
|                                  | the application first.                         |
+----------------------------------+------------------------------------------------+
| ``pnpm qs test daml``            | Build the Daml model, then run the Daml tests. |
+----------------------------------+------------------------------------------------+
| ``pnpm qs test integration``     | Run the Playwright integration tests.          |
+----------------------------------+------------------------------------------------+
| ``pnpm qs test report``          | Serve the last integration test report.        |
+----------------------------------+------------------------------------------------+
| ``pnpm qs localnet start``       | Start only Splice LocalNet, without building   |
|                                  | or starting the application.                   |
+----------------------------------+------------------------------------------------+
| ``pnpm qs localnet stop``        | Stop LocalNet, keeping its data.               |
+----------------------------------+------------------------------------------------+
| ``pnpm qs localnet clean``       | Stop LocalNet and remove its data.             |
+----------------------------------+------------------------------------------------+
| ``pnpm qs localnet status``      | Show status of LocalNet.                       |
+----------------------------------+------------------------------------------------+
| ``pnpm qs clean build``          | Clean the build artifacts.                     |
+----------------------------------+------------------------------------------------+
| ``pnpm qs clean docker``         | Stop and remove the application Docker         |
|                                  | containers and volumes.                        |
+----------------------------------+------------------------------------------------+
| ``pnpm qs clean sweep``          | Remove leftover containers, the project        |
|                                  | network and its volumes.                       |
+----------------------------------+------------------------------------------------+
| ``pnpm qs clean all``            | Run ``clean build``, ``clean docker`` and      |
|                                  | ``clean sweep``. Asks for confirmation first;  |
|                                  | ``--yes`` skips it.                            |
+----------------------------------+------------------------------------------------+
| ``pnpm qs clean console``        | Stop and remove the Canton console container.  |
+----------------------------------+------------------------------------------------+
| ``pnpm qs clean shell``          | Stop and remove the Daml Shell container.      |
+----------------------------------+------------------------------------------------+

To generate the ``NOTICES.txt`` file, run ``./gradlew generateNotices`` from the ``quickstart`` directory.

**UI Opening Commands**
-----------------------

+----------------------------------+------------------------------------------------+
| **Command**                      | **Description**                                |
+==================================+================================================+
| ``pnpm qs open app``             | Open the Application UI in the active browser  |
+----------------------------------+------------------------------------------------+
| ``pnpm qs open sv-wallet``       | Open the Super Validator wallet UI in the      |
|                                  | active browser                                 |
+----------------------------------+------------------------------------------------+
| ``pnpm qs open sv``              | Open the Super Validator interface UI in the   |
|                                  | active browser                                 |
+----------------------------------+------------------------------------------------+
| ``pnpm qs open scan``            | Open the Super Validator Scan UI in the active |
|                                  | browser                                        |
+----------------------------------+------------------------------------------------+
| ``pnpm qs open app-user-wallet`` | Open the App User wallet UI in the active      |
|                                  | browser                                        |
+----------------------------------+------------------------------------------------+
| ``pnpm qs open swagger``         | Open Swagger UI to view the Canton JSON API V2 |
|                                  | OpenAPI spec in the active browser             |
+----------------------------------+------------------------------------------------+

**LocalNet URLs**
=================

+-------------------------------+--------------------------------------+
| **URL**                       | **Description**                      |
+===============================+======================================+
| http://localhost:3000         | Main application UI                  |
+-------------------------------+--------------------------------------+
| http://localhost:4000         | Super Validator gateway - lists      |
|                               | available web UI options             |
+-------------------------------+--------------------------------------+
| http://wallet.localhost:2000  | Canton Coin wallet interface         |
+-------------------------------+--------------------------------------+
| http://sv.localhost:4000      | Super Validator Operations           |
+-------------------------------+--------------------------------------+
| http://scan.localhost:4000    | Canton Coin Scan web UI - shows      |
|                               | balances and validator rewards       |
+-------------------------------+--------------------------------------+
| http://localhost:7575         | Ledger API service                   |
+-------------------------------+--------------------------------------+
| http://localhost:5003         | Validator API service                |
+-------------------------------+--------------------------------------+

Sponsoring Super Validators may offer different URLs for their ``DevNet`` services.
