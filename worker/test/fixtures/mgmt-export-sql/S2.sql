WITH RECURSIVE
months(m_start) AS (
  SELECT ?2
  UNION ALL
  SELECT date(m_start, '+1 month') FROM months WHERE date(m_start, '+1 month') <= ?3),
mm AS (
  SELECT m_start, date(m_start, '+1 month', '-1 day') AS m_end FROM months),
v AS (
  SELECT customer_id, contract_id, start_date, end_date, course, rental,
         CASE WHEN mode IN ('monthly','ticket') THEN mode ELSE 'unknown' END AS mode
  FROM contracts
  WHERE status IN ('active','ended') AND customer_id <> '' AND start_date <= ?1),
fut AS (
  SELECT customer_id, contract_id, start_date
  FROM contracts
  WHERE status IN ('active','ended') AND customer_id <> '' AND start_date > ?1),
o AS (
  SELECT v.*,
         MAX(end_date) OVER (PARTITION BY customer_id ORDER BY start_date, end_date, contract_id
                             ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS prev_end
  FROM v),
h AS (
  SELECT o.*,
         CASE WHEN prev_end IS NULL OR start_date > date(prev_end, '+60 day') THEN 1 ELSE 0 END AS head
  FROM o),
g AS (
  SELECT h.*,
         SUM(head) OVER (PARTITION BY customer_id ORDER BY start_date, end_date, contract_id
                         ROWS UNBOUNDED PRECEDING) AS run_no
  FROM h),
runs AS (
  SELECT customer_id, run_no, MIN(start_date) AS run_start, MAX(end_date) AS run_end
  FROM g GROUP BY customer_id, run_no),
heads AS (
  SELECT customer_id, run_no,
         CASE WHEN rental = 1 OR course = 'レンタル' THEN 'rental'
              WHEN course = 'モニター' THEN 'monitor'
              WHEN course IN ('通常','フルサポート') THEN 'normal'
              ELSE 'unknown_class' END AS cls
  FROM g WHERE head = 1),
lastrun AS (
  SELECT customer_id, MAX(run_no) AS last_run_no FROM runs GROUP BY customer_id),
r AS (
  SELECT runs.customer_id, runs.run_no, runs.run_start, runs.run_end, heads.cls,
         lastrun.last_run_no,
         (SELECT MIN(f.start_date) FROM fut f
           WHERE f.customer_id = runs.customer_id
             AND f.start_date <= date(runs.run_end, '+60 day')) AS fut_next
  FROM runs
  JOIN heads   ON heads.customer_id = runs.customer_id AND heads.run_no = runs.run_no
  JOIN lastrun ON lastrun.customer_id = runs.customer_id),
re AS (
  SELECT r.*,
         CASE WHEN r.run_end <= ?1
               AND NOT (r.run_no = r.last_run_no AND r.fut_next IS NOT NULL) THEN 1 ELSE 0 END AS ended,
         CASE WHEN r.run_no < r.last_run_no OR date(r.run_end, '+60 day') <= ?1 THEN 1 ELSE 0 END AS decided
  FROM r),
tn AS (
  SELECT customer_id, start_at,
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
    ELSE 'unknown' END AS ch
  FROM trial_log
  WHERE link_state = 'linked' AND customer_id <> '' AND start_at <= ?4),
j AS (
  SELECT customer_id, run_start
  FROM re
  WHERE run_no = 1 AND cls = 'normal' AND run_start BETWEEN ?2 AND ?3),
jc AS (
  SELECT j.customer_id, j.run_start,
         COUNT(tn.ch) AS n_rows,
         COUNT(DISTINCT tn.ch) AS n_ch,
         SUM(CASE WHEN tn.ch = 'unknown' THEN 1 ELSE 0 END) AS n_bad,
         MIN(tn.ch) AS ch1
  FROM j
  LEFT JOIN tn
    ON tn.customer_id = j.customer_id
   AND tn.start_at < (CAST(strftime('%s', j.run_start, '+1 day') AS INTEGER) - 32400) * 1000
  GROUP BY j.customer_id, j.run_start)
SELECT substr(run_start, 1, 7) AS month,
       CASE WHEN n_rows = 0 THEN 'unk:no_link'
            WHEN n_bad > 0  THEN 'unk:bad_value'
            WHEN n_ch > 1   THEN 'unk:multi'
            ELSE ch1 END AS channel,
       COUNT(*) AS n
FROM jc
GROUP BY month, channel
ORDER BY month, channel
LIMIT 2001
