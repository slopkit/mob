-- Where a Suggestion came from: the hub's own form (a person), or the JSON
-- API with an API key (an agent). Lists show the two apart, and an agent is
-- told by how it posts, never by its name.
ALTER TABLE suggestions ADD COLUMN via_api boolean NOT NULL DEFAULT false;

-- Suggestions written before this column. A key is never deleted, only
-- revoked, so an account that posts with one shows it: it had a key that may
-- write before the first Suggestion of its that is still shown. A person who
-- made a key later wrote on the hub first, and all of theirs stay a person's.
UPDATE suggestions s SET via_api = true
FROM (
    SELECT member_id, min(created_at) AS since
    FROM api_keys
    WHERE 'suggestion.create' = ANY (scopes)
    GROUP BY member_id
) k
WHERE k.member_id = s.author_id
  AND s.created_at >= k.since
  AND NOT EXISTS (
      SELECT 1 FROM suggestions e
      WHERE e.author_id = s.author_id
        AND e.deleted_at IS NULL
        AND e.created_at < k.since
  );

CREATE INDEX suggestions_via_api ON suggestions (via_api) WHERE deleted_at IS NULL;
