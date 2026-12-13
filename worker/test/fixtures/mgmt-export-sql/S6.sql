SELECT substr(hour_key, 1, 7) AS month,
  CASE
    WHEN source GLOB 'tr_*' THEN 'referral'
    WHEN source = 'instagram' AND campaign GLOB 'meta*' THEN 'meta_ads'
    WHEN source = 'instagram'
     AND content IN ('profile','bio','ig_bio','ig_story','ig_post','story','post','highlight') THEN 'instagram_organic'
    WHEN source = 'instagram' THEN 'instagram_unknown'
    WHEN source = 'facebook' THEN 'facebook'
    WHEN source = 'google' AND campaign GLOB 'google*' THEN 'google_ads'
    WHEN source = 'google' THEN 'google_unknown'
    WHEN source = 'line_ads' THEN 'line_ads'
    WHEN source = 'line' THEN 'line_official'
    WHEN source = 'mail' THEN 'mail'
    WHEN source IN ('direct','none') THEN 'direct'
    ELSE 'unknown' END AS channel,
       campaign,
       SUM(hits) AS hits
FROM page_hits
WHERE page = 'lp' AND substr(hour_key, 1, 10) BETWEEN ?2 AND min(?1, ?3)
GROUP BY month, channel, campaign
ORDER BY month, channel, campaign
LIMIT 2001
