-- Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
-- SPDX-License-Identifier: 0BSD

-- Views over the Canton, Splice, backend and PQS logs. In lnav, press ; and query them, for example:
--   SELECT * FROM qs_commands
-- They are TEMP views because lnav 0.14 keeps its log tables in another schema, which only a TEMP
-- view can read.

-- Every warning and error, with the trace to look up next.
CREATE TEMP VIEW IF NOT EXISTS qs_errors AS
SELECT log_time, log_level, logger_name, log_body AS message, "trace-id" AS trace_id
FROM canton_logstash_json
WHERE log_level IN ('warning', 'error');

-- One row per HTTP request that the backend answered.
CREATE TEMP VIEW IF NOT EXISTS qs_requests AS
SELECT log_time, "span-name" AS request, status, durationMs AS ms, commandId AS command_id,
       "trace-id" AS trace_id
FROM canton_logstash_json
WHERE logger_name = 'backend.http' AND status IS NOT NULL;

-- One row per ledger command that has ended. The outcome is unknown when the ledger did not answer in
-- time, because the command may still commit. A command still running is not listed.
CREATE TEMP VIEW IF NOT EXISTS qs_commands AS
SELECT log_time, choiceName AS choice, 
       CASE WHEN log_level = 'info' THEN 'committed'
            WHEN log_body LIKE '%outcome unknown%' THEN 'unknown'
            ELSE 'failed' END AS outcome,
       coalesce(errorCode, errorName) AS error, durationMs AS ms, commandId AS command_id,
       updateId AS update_id, "trace-id" AS trace_id
FROM canton_logstash_json
WHERE logger_name = 'backend.ledger' AND durationMs IS NOT NULL;
