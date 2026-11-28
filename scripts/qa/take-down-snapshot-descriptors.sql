BEGIN READ ONLY;
SET LOCAL statement_timeout='5s';
WITH page AS (
  SELECT publish.id AS publish_id,publish.snapshot_id,snapshot.payload
  FROM publishes publish JOIN schedule_snapshots snapshot ON snapshot.id=publish.snapshot_id
  WHERE publish.status='ACTIVE' AND publish.id>'00000000-0000-0000-0000-000000000000'::uuid
  ORDER BY publish.id LIMIT 100
)
SELECT page.publish_id,page.snapshot_id,EXISTS (
  SELECT 1
  FROM jsonb_array_elements(CASE WHEN jsonb_typeof(page.payload#>'{schedule,items}')='array'
    THEN page.payload#>'{schedule,items}' ELSE '[]'::jsonb END) AS items(item)
  CROSS JOIN LATERAL (
    SELECT value AS entry FROM jsonb_array_elements(CASE WHEN jsonb_typeof(item#>'{presentation,items}')='array'
      THEN item#>'{presentation,items}' ELSE '[]'::jsonb END)
    UNION ALL
    SELECT value AS entry FROM jsonb_array_elements(CASE WHEN jsonb_typeof(item#>'{presentation,slots}')='array'
      THEN item#>'{presentation,slots}' ELSE '[]'::jsonb END)
  ) entries
  WHERE item->>'source_kind' IS DISTINCT FROM 'LIVE'
    AND item->>'live_session_id' IS NULL
    AND COALESCE(jsonb_typeof(item->'live_policy'),'null')='null'
    AND (COALESCE(entry#>>'{media,ready_object_id}','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      OR COALESCE(entry#>>'{media,sha256}',entry#>>'{media,ready_object_sha256}','') !~* '^[0-9a-f]{64}$'
      OR NOT CASE WHEN jsonb_typeof(entry#>'{media,size}')='number'
        THEN (entry#>>'{media,size}')::numeric BETWEEN 1 AND 9007199254740991
          AND trunc((entry#>>'{media,size}')::numeric)=(entry#>>'{media,size}')::numeric
        ELSE false END)
) AS published_descriptor_unknown
FROM page ORDER BY page.publish_id;
ROLLBACK;
