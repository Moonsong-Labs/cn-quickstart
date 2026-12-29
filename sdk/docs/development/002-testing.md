# Integration Testing

This document outlines the end-to-end **integration tests** for ``Canton Network Quickstart``, covering:

- Test workflow and architecture
- Core technologies and tooling
- Utilities to streamline testing
- Instructions for running and extending tests

---

## Overview

The integration test suite verifies that all components—frontend, backend, Daml models, and supporting services—operate seamlessly together. These tests encompass browser-driven UI interactions, API request verification, and workflow validation against live service endpoints.

You can execute the integration tests against a locally deployed Canton Network Quickstart instance in test mode using either of the following approaches:
1. Command Line Interface:
   ```shell
   pnpm qs test integration
   ```
2. VS Code Integration:
   - Install the Playwright Test extension and run the tests directly from the editor.

Both methods support parallel, repeatable end-to-end test runs without restarting the Quickstart instance.

---

## Key Technologies and Components

1. **Docker Compose**
   - Orchestrate the local environment and all dependent containers (e.g. Canton participant, Keycloak, NGINX, etc.).
   - The ``qs`` command-line interface (``pnpm qs``) provides the primary commands for building images and controlling container life cycles.

2. **Playwright**
   - Browser automation framework for end-to-end UI testing
   - Interacts with the application page, as an App User

3. **TypeScript Test Suite**
   - Located in [``integration-test/tests/``](../../../quickstart/integration-test/tests/).
   - [``licensing.spec.ts``](../../../quickstart/integration-test/tests/licensing.spec.ts) connects a wallet, buys a license, and renews it.

4. **qs Commands**
   - ``pnpm qs test report``: Serves the Playwright HTML report on port 9323 (``http://localhost:9323``)

---

## Directory Structure

1. **``tests/licensing.spec.ts``**
   - The test that buys and renews a license.

2. **``utils/testWallet.ts``**
   - A [CIP-0103](https://github.com/canton-foundation/cips/blob/main/cip-0103/cip-0103.md) wallet for tests. It announces itself to the page as a browser extension does, approves each request, and submits it to the App User's node.
   - It shows that the page follows the standard. It does not replace a check with the wallet that your users have.

3. **``utils/appUser.ts``**
   - Logs in as the App User of LocalNet and gives it test coins.

---

## How the Testing Setup Works


1. **Build everything**
   ``pnpm install`` at the repository root, then ``pnpm qs build`` 
   Compiles the frontend, backend, and Daml model, then builds the Docker images.

2. **Run Quickstart in the test mode**
   ``pnpm qs setup`` 
   Enable TEST_MODE and OAUTH2 when prompted, then run ``pnpm qs start``.

3. **Run tests in VS Code**
   - Open ``quickstart/integration-test`` in VS Code
   - Install the [Playwright Test for VS Code](https://marketplace.visualstudio.com/items?itemName=ms-playwright.playwright) extension.
   - If run for the first time, run ``pnpm install``, then ``pnpm exec playwright install chromium``
   - Execute tests via the Playwright view

4. **Run tests via CLI**
   ``pnpm qs test integration``
