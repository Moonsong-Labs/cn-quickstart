-- Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
-- SPDX-License-Identifier: 0BSD

-- Views over the Canton, Splice, backend and PQS logs. In lnav, press ; and query them, for example:
--   SELECT * FROM qs_requests
-- They are TEMP views because lnav 0.14 keeps its log tables in another schema, which only a TEMP
-- view can read.

-- Every warning and error, with the trace to look up next.
CREATE TEMP VIEW IF NOT EXISTS qs_errors AS
SELECT log_time, log_level, logger_name, log_body AS message, "trace-id" AS trace_id
FROM canton_logstash_json
WHERE log_level IN ('warning', 'error');

-- One row per HTTP request that the backend answered.
CREATE TEMP VIEW IF NOT EXISTS qs_requests AS
SELECT log_time, "span-name" AS request, status, durationMs AS ms, "trace-id" AS trace_id
FROM canton_logstash_json
WHERE logger_name = 'backend.http' AND status IS NOT NULL;
