-- What an MCP server runs was stored as it had been typed, with any token in it. The list of
-- servers is made anew at every start, so what is stored does without the line and the errors
-- that quote it.
UPDATE events
SET payload = json_set(payload, '$.servers', json((
  SELECT json_group_array(json_remove(server.value, '$.launch', '$.error'))
  FROM json_each(events.payload, '$.servers') AS server
)))
WHERE type = 'mcp.changed';
