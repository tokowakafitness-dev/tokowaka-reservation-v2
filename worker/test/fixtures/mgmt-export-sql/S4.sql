SELECT strftime('%Y-%m', start_at / 1000 + 32400, 'unixepoch') AS month,
  CASE
    WHEN route = 'hpb' THEN 'hpb'
    WHEN lower(trim(source)) GLOB 'tr_[a-z][a-z]*'
     AND NOT lower(trim(source)) GLOB 'tr_*[^a-z]*'
     AND length(trim(source)) BETWEEN 5 AND 15 THEN 'referral'
    WHEN lower(trim(source)) = 'instagram'
     AND (lower(trim(medium)) = 'paid_social' OR lower(trim(campaign)) GLOB 'meta*') THEN 'meta_ads'
    WHEN lower(trim(source)) = 'instagram'
     AND lower(trim(medium)) IN ('organic_social','organic') THEN 'instagram_organic'
    WHEN lower(trim(source)) = 'instagram' THEN 'instagram_unknown'
    WHEN lower(trim(source)) = 'facebook' THEN 'facebook'
    WHEN lower(trim(source)) = 'google'
     AND (lower(trim(medium)) IN ('paid_search','cpc') OR lower(trim(campaign)) GLOB 'google*') THEN 'google_ads'
    WHEN lower(trim(source)) = 'google' AND lower(trim(medium)) = 'organic' THEN 'google_organic'
    WHEN lower(trim(source)) = 'google' THEN 'google_unknown'
    WHEN lower(trim(source)) = 'line_ads' THEN 'line_ads'
    WHEN lower(trim(source)) = 'line' AND lower(trim(medium)) = 'paid_social' THEN 'line_ads'
    WHEN lower(trim(source)) = 'line' THEN 'line_official'
    WHEN lower(trim(source)) = 'mail' THEN 'mail'
    WHEN lower(trim(source)) IN ('direct','none','') THEN 'direct'
    ELSE 'unknown' END AS channel,
       COUNT(*) AS booked,
       SUM(CASE WHEN attended = 'cancelled' THEN 1 ELSE 0 END) AS cancelled,
       SUM(CASE WHEN attended = 'yes' THEN 1 ELSE 0 END) AS visited,
       SUM(CASE WHEN attended = 'no' THEN 1 ELSE 0 END) AS no_show,
       SUM(CASE WHEN attended = '' THEN 1 ELSE 0 END) AS att_undecided,
       SUM(CASE WHEN attended = 'yes' AND outcome IN ('','considering') THEN 1 ELSE 0 END) AS outcome_undecided
FROM trial_log
WHERE start_at >= ?5 AND start_at <= ?4
GROUP BY month, channel
ORDER BY month, channel
LIMIT 2001
