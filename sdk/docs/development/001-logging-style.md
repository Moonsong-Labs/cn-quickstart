# Logging Style Guide

Quickstart has no log server. Every container writes to stdout, and [lnav](../../../README.md#viewing-logs) shows all of them as one timeline. A good log line lets a developer find the request there and see what happened to it.

## The format

The backend and PQS write one JSON object per line, with the field names that Canton and Splice use. One lnav format then reads all four.

```json
{"@timestamp":"2026-01-01T12:00:00.000Z","level":"INFO","logger_name":"backend.http","message":"GET /offer 200 in 12 ms","trace-id":"4bf9…4736","span-id":"00f0…02b7","span-name":"GET /offer","method":"GET","path":"/offer","status":200,"durationMs":12}
```

The logger writes the time, level, logger name, and trace. You write the message and the fields.

## Write a log line

Create one logger for each component, and pass values as fields:

```typescript
import { createLogger } from './logging/logger.ts';

const log = createLogger('app');

log.error(message, { stack_trace: stack });
```

- **Message**: short, and readable without the fields. Say what happened, not which function ran.
- **Fields**: put IDs and measurements here, not in the message, so queries can use them.
- **Trace**: don't add it yourself. Every line that is logged while a request is handled has the trace of that request, also after an `await`.

Don't log what is already logged. Each request has its own line, with status and duration.

## Fields

Use these names. A new field also needs an entry in [`quickstart-fields.lnav.json`](../../../quickstart/config/lnav/formats/quickstart/quickstart-fields.lnav.json) if you want to query it, or to hide it from the log view.

| Field | Value | When |
| --- | --- | --- |
| `durationMs` | Duration in whole milliseconds | When something ends |
| `stack_trace` | Stack of the error | Failures |
| `method`, `path`, `status` | HTTP request and response | The request line only |

Name a new field in lowerCamelCase, with the unit at the end when it has one, as in `durationMs`.

## Levels

| Level | Use it for |
| --- | --- |
| `ERROR` | The backend couldn't do what it was asked to do. |
| `WARN` | Something failed or is missing, and the backend goes on. |
| `INFO` | Something that a developer looks for: a request, or a start. |

The TypeScript logger has no `DEBUG`. Canton and Splice write it, and lnav hides it until you type `:set-min-log-level debug`.

## Never log

- Passwords, tokens, cookies, and client secrets.
- Query strings.
- Error text from another service, unless you know that it can't contain any of these.
- Personal data.
