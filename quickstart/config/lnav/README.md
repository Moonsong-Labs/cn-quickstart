# lnav setup

Formats, views and scripts that let [lnav](https://lnav.org) read the logs of the whole stack. `pnpm qs logs --open` uses this directory. To open the files yourself, run this from `quickstart/`:

```bash
TZ=UTC lnav -I config/lnav -c '|qs-view' logs
```

`TZ=UTC` is needed because Keycloak, nginx and PostgreSQL log UTC times without saying so. Without it, lnav sorts their lines hours away from the Canton lines. lnav must be 0.13.0 or later.

| File | Purpose |
| --- | --- |
| `canton-json.lnav.json` | The JSON format of Canton and Splice. The TypeScript backend and PQS write it too. Copied from Splice. |
| `quickstart-fields.lnav.json` | The fields that the backend and PQS add to that format, and which of them lnav hides. |
| `quickstart.sql` | The SQL views `qs_errors`, `qs_requests` and `qs_commands`. |
| `qs-view.lnav` | The script `\|qs-view`: the view that `pnpm qs logs --open` starts with. |
| `qs-trace.lnav` | The script `\|qs-trace <trace-id>`: one trace across every service. |

All of them are in `formats/quickstart/`.

## Update the Canton format

`canton-json.lnav.json` is an unmodified copy of [`canton/canton-json.lnav.json`](https://github.com/canton-network/splice/blob/c73201833f52b48d72a4e5daa8250818755f6dea/canton/canton-json.lnav.json) from Splice, which is licensed under Apache-2.0. The LocalNet files that Quickstart fetches do not include it. When you change `SPLICE_VERSION` in `quickstart/.env`, copy the file from the new tag and update the link above. Put Quickstart's own changes in `quickstart-fields.lnav.json`.
