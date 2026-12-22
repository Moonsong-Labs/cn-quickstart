.. _quickstart-debugging-and-troubleshooting-lnav:

=======================================
Debugging and troubleshooting with lnav
=======================================

.. contents:: Contents
   :depth: 2
   :local:
   :backlinks: top

`lnav <https://lnav.org>`__ is a log viewer that runs in the terminal.
Quickstart uses it to show the logs of every container as one timeline: the backend, Canton, Splice, PQS, nginx, Keycloak, and PostgreSQL.

With the TypeScript backend, all the work that one request causes has the same trace ID.
This guide takes the trace ID from an error message in the UI and follows it to the cause in Canton.

Install lnav
============

Install lnav 0.13.0 or later from the `lnav download page <https://lnav.org/downloads>`__.
On macOS you can run ``brew install lnav``.
Older versions can hide errors when a filter is on.

``pnpm qs doctor`` tells you if lnav is missing or too old.

You don't need to install the Canton log format.
Quickstart includes it in ``quickstart/config/lnav``, with its own views and scripts.

Open the logs
=============

Trace IDs that start in the UI need the TypeScript backend.
If the application already runs with the Java backend, stop it with ``pnpm qs stop``.
Add ``BACKEND=ts`` to ``quickstart/.env.local``, then start the application and open the logs:

::

   pnpm qs start
   pnpm qs logs --open

lnav follows the logs until you press ``q``. All times are in UTC.

The view starts with ``INFO`` and above.
It leaves out the ``INFO`` lines that Canton and Splice repeat every few seconds, and never leaves out their warnings and errors.
To see everything, type ``:set-min-log-level debug`` and press Enter.
To return to the first view, type ``|qs-view`` and press Enter.

Read a line
-----------

The backend, Canton, Splice, and PQS lines have the same layout:

.. code-block:: text

   2026-12-22T20:18:58.834Z [-] WARN - backend.ledger (8807618d51be807d6db8106ea95b32d8-POST /app-install-requests/{id}:accept--48aaec3b8d9f24ae) - AppInstallRequest_Accept failed
     contractId: 00fd488be66fa6...
     errorCode: LOCAL_VERDICT_LOCKED_CONTRACTS

.. list-table::
   :header-rows: 1
   :widths: 35 65

   * - Part
     - Meaning
   * - ``2026-12-22T20:18:58.834Z``
     - Time in UTC.
   * - ``WARN``
     - Level.
   * - ``backend.ledger``
     - Logger. Canton loggers end with the node that wrote the line, for example ``participant=app-provider``, ``sequencer=sequencer``, or ``mediator=mediator``. One container runs all the Canton nodes.
   * - ``8807618d51be807d6db8106ea95b32d8``
     - Trace ID. The span name, the parent span ID, and the span ID follow it.
   * - ``AppInstallRequest_Accept failed``
     - Message.
   * - ``contractId``, ``errorCode``
     - Fields. Press ``p`` to see every field of the line at the top.

Follow a failed command
=======================

Two people open the same install request and accept it at the same moment.
One of them succeeds. The other one sees this message:

.. code-block:: text

   Error: Accepting AppInstallRequest reason: Internal Server Error (trace ID 8807618d51be807d6db8106ea95b32d8)

You can follow these steps with any request, including one that succeeds.
To create one, run ``pnpm qs demo install-request`` and accept the request in the UI.
Then find its trace ID with the query in step 3.

1. Show the trace
-----------------

In lnav, type the script name and the trace ID, then press Enter:

.. code-block:: text

   |qs-trace 8807618d51be807d6db8106ea95b32d8

lnav now shows only this request, at ``INFO`` and above, from its first line.
These are its main lines. Long names and IDs are shortened here:

.. code-block:: text

   58.104 INFO  backend.ledger            Submitting AppInstallRequest_Accept
   58.113 INFO  participant=app-provider  Phase 1 started: Submitting 1 command(s) for interpretation
   58.132 INFO  participant=app-provider  Phase 1 completed: Submitting 3 envelopes for Transaction request
   58.305 INFO  mediator=mediator         Phase 2: Registered request
   58.305 INFO  participant=app-user      Phase 3: Validating Transaction request
   58.311 INFO  participant=app-provider  Phase 3: Validating Transaction request
   58.316 INFO  participant=app-user      LOCAL_VERDICT_LOCKED_CONTRACTS: Rejected transaction is referring to locked contracts
   58.317 INFO  participant=app-user      Phase 4: Sending for request approved=0, rejected=1, abstained=0
   58.323 INFO  participant=app-provider  LOCAL_VERDICT_LOCKED_CONTRACTS: Rejected transaction is referring to locked contracts
   58.324 INFO  participant=app-provider  Phase 4: Sending for request approved=0, rejected=1, abstained=0
   58.643 INFO  mediator=mediator         Phase 5: Received 1 response(s)
   58.648 INFO  mediator=mediator         Phase 6: Finalized request with verdict ParticipantReject
   58.792 INFO  participant=app-user      Request is finalized as rejected
   58.793 INFO  participant=app-provider  Request is finalized as rejected
   58.834 WARN  backend.ledger            AppInstallRequest_Accept failed
   58.834 ERROR backend.http              POST /app-install-requests/{id}:accept 500 in 732 ms

2. Find where it stopped
------------------------

Canton processes a transaction in seven phases, and logs each one:

.. list-table::
   :header-rows: 1
   :widths: 10 25 65

   * - Phase
     - Node
     - What happens
   * - 1
     - Submitting Participant Node
     - Interprets the command and sends a confirmation request through the Sequencer.
   * - 2
     - Mediator
     - Registers the request and waits for the Participant Nodes to respond.
   * - 3
     - Participant Nodes
     - Check that the transaction is valid and that its contracts are still active.
   * - 4
     - Participant Nodes
     - Approve or reject the transaction.
   * - 5
     - Mediator
     - Collects the responses.
   * - 6
     - Mediator
     - Decides, and sends the verdict to the Participant Nodes.
   * - 7
     - Participant Nodes
     - Store the transaction. A rejected one has no phase 7 line.

The last phase in the trace shows how far the command got:

* **No phase 1 line**: the Participant Node refused the request, for example because the token was invalid, or the request never got there. Read the ``AuthInterceptor`` and ``ApiRequestLogger`` lines, and the backend error.
* **Phase 1 started but not completed**: the Participant Node couldn't interpret the command, for example because the contract was already archived. The next line has the error code.
* **Rejected in phase 3 or 4**: a Participant Node refused the transaction. The error code is in the line before phase 4.
* **Every phase is there**: the ledger committed the transaction. The problem is in what the backend did next.

In this example, both Participant Nodes rejected the transaction with ``LOCAL_VERDICT_LOCKED_CONTRACTS``.
The `Canton error codes <https://docs.canton.network/global-synchronizer/reference/error-codes>`__ explain it: another transaction was already using the contract.

3. Find the other command
-------------------------

Type ``;`` and a query, then press Enter:

.. code-block:: text

   ;SELECT * FROM qs_commands

The result has one row for each command that the backend sent. Some columns are left out here:

.. code-block:: text

   log_time                 choice                    outcome    error                           ms   trace_id
   2026-12-22 20:18:58.832  AppInstallRequest_Accept  committed  <NULL>                          721  709d437d1411d8459cd71b227791e956
   2026-12-22 20:18:58.834  AppInstallRequest_Accept  failed     LOCAL_VERDICT_LOCKED_CONTRACTS  729  8807618d51be807d6db8106ea95b32d8

The same choice was committed 2 milliseconds before this one failed.
Move to a row with the arrow keys and press ``Shift+Q`` to go to that moment in the logs, or press ``q`` to go back to where you were.

To check that both commands used the same contract, copy the start of the ``contractId`` from the failed line and filter by it.
Leave out the first two characters, ``00``, because Canton leaves them out when it shortens an ID:

.. code-block:: text

   |qs-view
   :filter-in fd488be66fa6

Both ``Submitting AppInstallRequest_Accept`` lines are there, each with its own trace ID.
The install request was accepted once, by the first command. Nothing is broken, and the second person only has to refresh the page.

Trace your own API call
=======================

You can choose the trace ID of a call to the JSON Ledger API or to the TypeScript backend.
Send it in a `traceparent <https://www.w3.org/TR/trace-context/#traceparent-header>`__ header.
This example creates a party with the token from the :ref:`JSON API tutorial <quickstart-json-api-get-a-token>`:

.. code-block:: bash

   TRACE_ID=$(openssl rand -hex 16)
   curl -X POST http://localhost:2975/v2/parties \
     -H "Authorization: Bearer $USER_ADMIN_TOKEN" \
     -H "Content-Type: application/json" \
     -H "traceparent: 00-$TRACE_ID-$(openssl rand -hex 8)-01" \
     -d '{"partyIdHint": "Bob"}'
   echo "|qs-trace $TRACE_ID"

Paste the last line of the output into lnav.

Canton starts a new trace for some later work, such as when each node stores the new party.
To find those lines, use ``|qs-view`` and filter by a name or an ID instead: ``:filter-in Bob``.

Every response of the TypeScript backend has the trace ID in its ``x-trace-id`` header, so you can also read it in the network tab of your browser.

Find other problems
===================

Queries
-------

.. list-table::
   :header-rows: 1
   :widths: 40 60

   * - Query
     - Result
   * - ``;SELECT * FROM qs_errors``
     - Every warning and error, with its trace ID.
   * - ``;SELECT * FROM qs_requests``
     - Every HTTP request that the TypeScript backend answered, with its status and duration.
   * - ``;SELECT * FROM qs_requests WHERE status >= 400``
     - Only the requests that failed.
   * - ``;SELECT * FROM qs_commands``
     - Every ledger command that the TypeScript backend sent, and how it ended.
   * - ``;SELECT * FROM qs_commands ORDER BY ms DESC``
     - The slowest commands first.

Filters
-------

.. list-table::
   :header-rows: 1
   :widths: 40 60

   * - Command
     - Effect
   * - ``:filter-in <text>``
     - Shows only the lines that contain the text. It can be a regular expression, and upper and lower case are the same.
   * - ``:filter-out <text>``
     - Hides the lines that contain the text.
   * - ``:filter-in participant=app-user``
     - Shows one Canton node.
   * - ``:filter-expr :durationMs > 500``
     - Shows the lines where a field matches an SQL expression.
   * - ``:set-min-log-level warning``
     - Hides everything below a level.
   * - ``:hide-lines-before 2026-12-22T20:18:58``
     - Hides everything before a time. ``:hide-lines-after`` does the opposite.
   * - ``|qs-view``
     - Removes your filters and returns to the first view.

A filter by party, contract, or package ID often needs ``:set-min-log-level debug``, because Canton logs most of the details at ``DEBUG``.

Keys
----

.. list-table::
   :header-rows: 1
   :widths: 25 75

   * - Key
     - Action
   * - ``e`` / ``Shift+E``
     - Next or previous error.
   * - ``w`` / ``Shift+W``
     - Next or previous warning.
   * - ``o`` / ``Shift+O``
     - Next or previous line of the same trace.
   * - ``/text``, then ``n`` / ``Shift+N``
     - Search, then go to the next or previous match. Other lines stay visible.
   * - ``g`` / ``Shift+G``
     - First or last line.
   * - ``p``
     - Show or hide every field of the line at the top.
   * - ``x``
     - Show or hide the fields that are shortened to ``⋮``.
   * - Left arrow
     - Show which file each line comes from.
   * - ``Shift+T``
     - Show the time since the first line, or since the last marked line.
   * - ``m``, then ``c``
     - Mark a line, then copy the marked lines.
   * - ``?``
     - Help.
   * - ``q``
     - Go back, or quit from the log view.

The lnav documentation lists every `key <https://docs.lnav.org/en/latest/hotkeys.html>`__ and `command <https://docs.lnav.org/en/latest/commands.html>`__.

Read logs after the stack is gone
=================================

Docker deletes the logs of a container with the container.
Quickstart copies them to ``quickstart/logs`` first:

* ``pnpm qs start`` copies them when the stack is up, and also when it fails to start.
* ``pnpm qs stop``, ``pnpm qs clean docker``, and ``pnpm qs clean all`` copy them before they delete the containers.
* ``pnpm qs logs --capture`` copies them when you ask, and exits.

Each copy replaces the one before.
``pnpm qs logs --open`` opens the last copy when no containers are left.

Docker keeps the last 200 MB of the Canton logs, which is about 25 minutes, and as much of the Splice logs.
If you need to keep a failure, run ``pnpm qs logs --capture`` soon after it.

To share the logs, run this from ``quickstart/``:

::

   tar -czf my-cn-logs.tar.gz logs/

The logs contain party names, and can contain contract data. Share them only with people who may see that data.

When an integration test fails in this repository's CI, the workflow run has the same files in the artifact ``container-logs-java`` or ``container-logs-ts``.

To open logs from CI or from another person, unpack them and run this from ``quickstart/``:

::

   TZ=UTC lnav -I config/lnav -c '|qs-view' path/to/logs

If you run the Java backend
===========================

Quickstart runs the Java backend unless you set ``BACKEND=ts``.
lnav reads its logs, but they have no trace ID.
The UI shows none in its error messages, and ``qs_requests`` and ``qs_commands`` are empty.

The other steps still work. The backend and Canton both log the command ID and the contract ID.
Filter by one of them to find a Canton line, then use the trace ID of that line with ``|qs-trace``.

Troubleshooting
===============

**The view is empty, or lines are missing.**
A filter is still on. Type ``|qs-view``.

**The trace has no lines.**
The request may be older than the logs that Docker keeps. nginx, Keycloak, and PostgreSQL lines have no trace ID, so a request that failed there has no trace.

**lnav warns that some messages may not be sorted by time correctly.**
You can ignore this warning if you opened the logs with ``pnpm qs logs --open``, or with ``TZ=UTC``.
Without ``TZ=UTC``, lnav sorts the Keycloak, nginx, and PostgreSQL lines hours away from the others.

**lnav prints** ``no such table: qs_commands``.
lnav was started without ``-I config/lnav``. Use ``pnpm qs logs --open``.
