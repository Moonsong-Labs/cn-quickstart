# Logging Style Guide

Quickstart has no log server. Every container writes to stdout, and [lnav](../sharable/sdk/quickstart/operate/lnav-in-cn.rst) shows all of them as one timeline. A good log line lets a developer find the request there and see what happened to it.

## The format

The TypeScript backend and PQS write one JSON object per line, with the field names that Canton and Splice use. One lnav format then reads all four.

```json
{"@timestamp":"2026-01-01T12:00:00.000Z","level":"INFO","logger_name":"backend.ledger","message":"License_Renew committed","trace-id":"4bf9…4736","span-id":"00f0…02b7","span-name":"POST /licenses/{id}:renew","commandId":"renew-1","updateId":"1220…","durationMs":412}
```

The logger writes the time, level, logger name, and trace. You write the message and the fields.

## Write a log line

Create one logger for each component, and pass values as fields:

```typescript
import { createLogger } from '../../logging/logger.ts';

const log = createLogger('ledger');

log.info(`${choiceName} committed`, { commandId, contractId, updateId, durationMs });
```

- **Message**: short, and readable without the fields. Say what happened, not which function ran.
- **Fields**: put IDs and measurements here, not in the message, so queries can use them.
- **Trace**: don't add it yourself. Every line that is logged while a request is handled has the trace of that request, also after an `await`.
- **Calls to other services**: use `fetch`, or a client built on it. The backend adds the `traceparent` header, so Canton and Splice log the work under the same trace ID.

Don't log what is already logged. Each request and each ledger command has its own lines, with status and duration.

## Fields

Use these names. A new field also needs an entry in [`quickstart-fields.lnav.json`](../../../quickstart/config/lnav/formats/quickstart/quickstart-fields.lnav.json) if you want to query it, or to hide it from the log view.

| Field | Value | When |
| --- | --- | --- |
| `commandId` | Command ID of the ledger submission | Always, if there is one. Canton logs it too. |
| `contractId` | Contract that the choice is exercised on | Ledger commands |
| `choiceName` | Daml choice | Ledger commands |
| `templateId` | Daml template of the contract | Ledger commands |
| `actAs` | Parties that submit the command | Ledger commands |
| `updateId` | Ledger update that the command created | After a commit |
| `durationMs` | Duration in whole milliseconds | When something ends |
| `errorCode` | Error code from the ledger or the OIDC provider | Failures |
| `errorName` | Class of the error | Failures |
| `errorMessage` | Error text that is safe to log | Failures, only for the backend's own errors |
| `method`, `path`, `status` | HTTP request and response | The request line only |

Name a new field in lowerCamelCase, with the unit at the end when it has one, as in `durationMs`.

## Levels

| Level | Use it for |
| --- | --- |
| `ERROR` | The backend couldn't do what it was asked to do. |
| `WARN` | Something failed or is missing, and the backend goes on. |
| `INFO` | Something that a developer looks for: a request, a command, a start or a stop. |

The TypeScript logger has no `DEBUG`. Canton and Splice write it, and lnav hides it until you type `:set-min-log-level debug`.

## Never log

- Passwords, tokens, cookies, and client secrets.
- Query strings, because an OIDC callback has its authorization code there.
- Error text from another service, unless you know that it can't contain any of these. Log `errorCode` and `errorName` instead.
- Personal data.

## The Java backend

The Java backend writes JSON through Logback, with the same names for the time, level, logger, and message. Its lines have no trace ID.

Pass values with `addKeyValue`, and the exception with `setCause`:

```java
logger.atError()
      .addKeyValue("commandId", commandId)
      .addKeyValue("contractId", contractId)
      .setCause(ex)
      .log("acceptAppInstallRequest failed");
```

`TracingUtils` logs the start of a service call with its fields, and whether it succeeded. It also writes to an OpenTelemetry span, but nothing collects those spans.
