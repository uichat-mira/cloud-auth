-- Run against a read-only SQLite snapshot. No account IDs, credentials or automatic approvals.
WITH inventory AS (
  SELECT i.app_id, i.origin, i.project_id, i.manifest_revision, i.disabled_at,
         json_valid(i.manifest_json) AS valid_json, s.value AS service
    FROM application_instances AS i
    LEFT JOIN json_each(CASE WHEN json_valid(i.manifest_json)
                             THEN i.manifest_json ELSE '{}' END, '$.services') AS s
), grants AS (
  SELECT app_id, service_id,
         count(*) FILTER (WHERE revoked_at IS NULL) AS not_revoked,
         count(*) FILTER (WHERE revoked_at IS NOT NULL) AS revoked
    FROM application_service_grants
   GROUP BY app_id, service_id
)
SELECT i.app_id, i.origin, i.project_id, i.manifest_revision,
       i.disabled_at IS NOT NULL AS disabled, i.valid_json,
       i.service ->> '$.serviceId' AS service_id, i.service ->> '$.type' AS type,
       i.service ->> '$.protocol' AS protocol, i.service ->> '$.resource' AS resource,
       i.service ->> '$.scopes' AS scopes, i.service ->> '$.targets' AS targets,
       coalesce(g.not_revoked, 0) AS not_revoked, coalesce(g.revoked, 0) AS revoked
  FROM inventory AS i
  LEFT JOIN grants AS g ON g.app_id = i.app_id AND g.service_id = i.service ->> '$.serviceId'
 ORDER BY i.app_id, service_id;
