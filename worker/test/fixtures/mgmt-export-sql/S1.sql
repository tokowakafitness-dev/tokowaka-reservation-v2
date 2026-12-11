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
  FROM r)
SELECT mm.m_start AS month,
  SUM(CASE WHEN re.run_no = 1 AND re.cls = 'normal'        AND re.run_start BETWEEN mm.m_start AND mm.m_end THEN 1 ELSE 0 END) AS join_normal,
  SUM(CASE WHEN re.run_no = 1 AND re.cls = 'rental'        AND re.run_start BETWEEN mm.m_start AND mm.m_end THEN 1 ELSE 0 END) AS join_rental,
  SUM(CASE WHEN re.run_no = 1 AND re.cls = 'monitor'       AND re.run_start BETWEEN mm.m_start AND mm.m_end THEN 1 ELSE 0 END) AS join_monitor,
  SUM(CASE WHEN re.run_no = 1 AND re.cls = 'unknown_class' AND re.run_start BETWEEN mm.m_start AND mm.m_end THEN 1 ELSE 0 END) AS join_unknown_class,
  SUM(CASE WHEN re.run_no > 1                              AND re.run_start BETWEEN mm.m_start AND mm.m_end THEN 1 ELSE 0 END) AS rejoin,
  SUM(CASE WHEN re.ended = 1 AND re.decided = 1 AND re.run_end BETWEEN mm.m_start AND mm.m_end THEN 1 ELSE 0 END) AS ended_final,
  SUM(CASE WHEN re.ended = 1 AND re.decided = 0 AND re.run_end BETWEEN mm.m_start AND mm.m_end THEN 1 ELSE 0 END) AS ended_provisional,
  COUNT(DISTINCT CASE WHEN re.run_start <= date(mm.m_start, '-1 day') AND re.run_end >= date(mm.m_start, '-1 day')
                      THEN re.customer_id END) AS roster_prev_end,
  COUNT(DISTINCT CASE WHEN mm.m_end <= ?1 AND re.run_start <= mm.m_end AND re.run_end >= mm.m_end
                      THEN re.customer_id END) AS roster_end,
  COUNT(DISTINCT CASE WHEN re.run_start <= ?1 AND re.run_end >= ?1 THEN re.customer_id END) AS roster_as_of
FROM mm CROSS JOIN re
GROUP BY mm.m_start
ORDER BY mm.m_start
LIMIT 2001
