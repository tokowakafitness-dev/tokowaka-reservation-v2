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
c AS (
  SELECT g.customer_id, g.contract_id, g.end_date, g.mode
  FROM g
  JOIN runs ON runs.customer_id = g.customer_id AND runs.run_no = g.run_no
  WHERE g.end_date BETWEEN ?2 AND ?3
    AND g.end_date <= ?1
    AND NOT (g.mode = 'ticket' AND substr(g.start_date, 1, 7) = substr(runs.run_start, 1, 7))),
cl AS (
  SELECT customer_id, contract_id, end_date, mode
  FROM (SELECT c.*, ROW_NUMBER() OVER (PARTITION BY customer_id ORDER BY end_date DESC, contract_id DESC) AS rn FROM c)
  WHERE rn = 1),
allc AS (
  SELECT customer_id, contract_id, start_date
  FROM contracts
  WHERE status IN ('active','ended') AND customer_id <> ''),
nx AS (
  SELECT cl.customer_id, cl.mode, cl.end_date,
         (SELECT a.contract_id FROM allc a
           WHERE a.customer_id = cl.customer_id
             AND a.start_date > cl.end_date
             AND a.start_date <= date(cl.end_date, '+60 day')
           ORDER BY a.start_date, a.contract_id
           LIMIT 1) AS next_id
  FROM cl)
SELECT mode,
       COUNT(*) AS due,
       SUM(CASE WHEN next_id IS NOT NULL THEN 1 ELSE 0 END) AS renewed,
       SUM(CASE WHEN next_id IS NULL AND date(end_date, '+60 day') > ?1 THEN 1 ELSE 0 END) AS undecided
FROM nx
GROUP BY mode
ORDER BY mode
LIMIT 2001
