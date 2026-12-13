SELECT (SELECT synced_at FROM sync_state WHERE key = 'contracts') AS contracts_synced_at,
       (SELECT ok        FROM sync_state WHERE key = 'contracts') AS contracts_ok,
       (SELECT MAX(received_at) FROM trial_log)                   AS trial_max_received_at,
       (SELECT MAX(hour_key) FROM page_hits)                      AS page_hits_max_hour_key
