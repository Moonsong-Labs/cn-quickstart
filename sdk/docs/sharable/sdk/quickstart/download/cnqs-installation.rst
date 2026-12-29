.. _quickstart-cnqs-installation:

======================================
Canton Network quickstart installation
======================================

.. contents:: Contents
   :depth: 2
   :local:
   :backlinks: top

Introduction
============

The Quickstart application helps you and your team become familiar with CN application development by providing **essential** scaffolding.
The Quickstart application provides a launchpad and is intended to be extended to meet your business needs.
When you are familiar with the Quickstart, review the technology choices and application design to determine what changes are needed.
Technology and design decisions are ultimately up to you.

Overview
========

This guide walks through the installation and ``LocalNet`` deployment of the CN Quickstart.
We have provided a `fast path installation <#fast-path-installation>`__ 
and `step-by-step instructions <#step-by-step-instructions>`__, based on level of experience, for your convenience.
Please contact your representative at Digital Asset if you find errors.

Roadmap
-------

 * After installation, :ref:`quickstart-explore-the-demo` to complete a business operation in the example application.
 * For an overview of how the Quickstart project is structured, read :ref:`quickstart-project-structure-guide`.

Prerequisites
=============

Access to the `CN-Quickstart GitHub repository <https://github.com/digital-asset/cn-quickstart>`__ is needed to successfully pull the Digital Asset artifacts.

`Contact us <https://www.digitalasset.com/contact-us?comments=I%27m%20requesting%20access%20to%20jFrog>`__ if you need access or additional support.

The CN Quickstart is a Dockerized application and requires `Docker Desktop <https://www.docker.com/products/docker-desktop/>`__.
We recommend allocating 8 GB of memory to Docker Desktop.
Allocate additional resources if you witness unhealthy containers, if possible.

Other requirements include:
  -  `Curl <https://curl.se/download.html>`__

  -  `Node.js 24 <https://nodejs.org/en/download>`__, with pnpm enabled through Corepack (``corepack enable pnpm``)

  -  For host Daml tests and binding generation, a JDK 21 such as `Eclipse Temurin 21 <https://adoptium.net/temurin/releases/?version=21>`__

  -  dpm, with the Daml SDK version pinned in ``quickstart/daml/licensing/daml.yaml``

  -  Windows users must install and use
     `WSL 2 <https://learn.microsoft.com/en-us/windows/wsl/install>`__ with
     administrator privileges.

Install these tools on the host and put them on your ``PATH``.
The `Setup section of the repository README <https://github.com/digital-asset/cn-quickstart#setup>`__ lists the exact versions and install commands.

Fast path installation
======================

If you are familiar with the prerequisites, use these abbreviated installation instructions.
More detailed instructions are provided below.

1. `Clone from GitHub <#clone-from-github>`__ and cd into the ``cn-quickstart`` repository: ``git clone https://github.com/digital-asset/cn-quickstart.git``
2. Verify that the `Docker Desktop <#docker>`__ app is running on your computer: ``docker info``
3. Login to Docker repositories via the terminal: ``docker login``
4. `Install the workspace packages <#install-the-workspace-packages>`__ from the repository root: ``pnpm install``
5. `Configure the local development <#deploy-a-validator-on-localnet>`__ environment: ``pnpm qs setup``
6. When prompted, enable OAuth2, disable TEST MODE, and leave the party hint blank to use the default value.
7. Build the application: ``pnpm qs build``
8. Start the application and Canton services: ``pnpm qs start``
9. Optional - In a new terminal window, from the repository root, follow the logs in `lnav <https://lnav.org/downloads>`__: ``pnpm qs logs --open``
10. Optional - In a separate shell, from the repository root, run the `Canton Console <#connecting-to-the-local-canton-nodes>`__: ``pnpm qs console``
11. Optional - In a fourth shell, from the repository root, begin the Daml Shell: ``pnpm qs shell``
12. When complete, `close the application <#closing-the-application>`__ and other services with: ``pnpm qs stop && pnpm qs clean all``
13. If applicable, close Canton Console with ``exit`` and close Daml Shell with ``quit``.

Step-by-step instructions
=========================

Clone from GitHub
-----------------

Clone and **cd** into the ``cn-quickstart`` repository into your local machine.

::

   git clone https://github.com/digital-asset/cn-quickstart.git
   cd cn-quickstart

Docker
------

Verify that the Docker Desktop application is running on your computer.

Login to Docker repositories via the terminal.

::

   docker login

The last command requires a `Docker Hub <https://app.docker.com/>`__ username and password or *Personal Access Token (PAT)*.

Commands should return ‘Login Succeeded’.

Install the workspace packages
------------------------------

From the repository root, install the packages that the ``qs`` command-line interface needs.
Run this once before the first ``pnpm qs`` command.

::

   pnpm install

You can then run ``pnpm qs`` from the repository root or ``quickstart/``.
Inside a workspace package with its own ``package.json``, such as ``quickstart/frontend``, use ``pnpm -w qs`` instead.
Run ``pnpm qs --help`` to list the commands.

Deploy a validator on LocalNet
------------------------------

Configure the local development environment by running ``pnpm qs setup``.

Enable OAuth2. 
Leave the party hint blank to use the default and disable ``TEST MODE``.

  The party hint is used as a party node’s alias of their identification hash.
  The Party Hint is not part of the user’s identity. 
  It is a convenience feature. 
  It is possible to have multiple party nodes with the same hint.

::

  | % pnpm qs setup
  | $ node quickstart/cli/src/main.ts setup
  | ? Enable OAuth2 (Y/n) y
  |   AUTH_MODE   oauth2

  | ? Party hint [quickstart-USERNAME-1]
  |   Names this participant on the network.
  |   PARTY_HINT  quickstart-USERNAME-1

  | ? Enable test mode (y/N) n
  |   TEST_MODE   off

  | ✓ Wrote .env.local

You can change these choices any time by running ``pnpm qs setup`` again.

   OAuth2 may be unstable if your machine has less than 8 GB of memory to allocate to Docker Desktop.

Build the application.

::

   pnpm qs build

.. image:: images/07-build-success-1.png
   :alt: Build success

Start the application and Canton services.

::

   pnpm qs start

To follow the logs of every container, install `lnav <https://lnav.org/downloads>`__ and run this in a new terminal window, from the repository root.

::

   pnpm qs logs --open

See :ref:`quickstart-debugging-and-troubleshooting-lnav` to learn how to find a problem in them.

Connecting to the Local Canton Nodes
------------------------------------

In a separate shell, from the repository root, run the Canton Console.

::

   pnpm qs console

.. image:: images/11-canton-console.png
   :alt: Canton console

In a fourth shell, from the repository root, begin the Daml Shell.

::

   pnpm qs shell

.. image:: images/12-daml-shell.png
   :alt: Daml shell

Closing the application
-----------------------

*⚠️ (If you plan on immediately using the CN Quickstart then delay execution of this section)*

Close Canton console
~~~~~~~~~~~~~~~~~~~~

When complete, open the Canton console terminal.
Run ``exit`` to stop and remove the console container.

Close Daml shell
~~~~~~~~~~~~~~~~

In the Daml shell terminal, execute ``quit`` to stop the shell container.

Close the CN Quickstart
~~~~~~~~~~~~~~~~~~~~~~~

Finally, close the application with:

::

  pnpm qs stop && pnpm qs clean all

``pnpm qs clean all`` asks for confirmation. Add ``--yes`` to skip the prompt.

It is wise to run ``pnpm qs clean all`` during development and at the end of each
session to avoid conflict errors on subsequent application builds.

Next steps
==========

You have successfully installed the CN Quickstart.

The next section, “Exploring The Demo,” provides a demonstration of the example application.

Connecting your application to The Canton Network
-------------------------------------------------

The ``LocalNet`` deployment connects to a local validator which is in turn connected to a local super-validator (synchronizer).
Staging and final production deployments require connecting to a validator that is in turn connected to the public Canton Network.

The Canton Network provides three synchronizer pools.
The production network is ``MainNet``; the production staging network is ``TestNet``.
As a developer you will mostly be connecting to the development staging network ``DevNet``.

Access to `a SV Node <https://docs.dev.sync.global/validator_operator/validator_onboarding.html>`__
that is whitelisted on the CN is required to connect to DevNet. The GSF publishes a `list of SV nodes <https://sync.global/sv-network/>`__
who have the ability to sponsor a Validator node.
To access ``DevNet``, contact your sponsoring SV agent for VPN connection information.

Resources
=========

  * `Curl <https://curl.se/download.html>`__
  * `Docker Desktop <https://www.docker.com/products/docker-desktop/>`__
  * `Docker Hub <https://app.docker.com/>`__
  * `GSF list of SV Nodes <https://sync.global/sv-network/>`__
  * `Digital Asset Docker <https://console.cloud.google.com/artifacts/docker/da-images/europe/public>`__
  * `Quickstart GitHub repository <https://github.com/digital-asset/cn-quickstart>`__
  * `Validator onboarding documentation <https://docs.dev.sync.global/validator_operator/validator_onboarding.html>`__
  * `WSL 2 <https://learn.microsoft.com/en-us/windows/wsl/install>`__
