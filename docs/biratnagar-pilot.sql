-- Run on an authorized reporting connection. Includes all traffic in the window.
-- Replace the expression for end_day with a DATE literal to replay a pilot.
BEGIN READ ONLY;
SET LOCAL TIME ZONE 'Asia/Kathmandu';
SET LOCAL statement_timeout = '15s';

WITH settings AS (
  SELECT current_date AS end_day
), sample AS (
  SELECT r.id, r.vehicle, r.status, r.created_at, r.accepted_at, r.arrived_at,
         r.driver_earning,
         CASE WHEN extract(hour FROM r.created_at) BETWEEN 8 AND 9 THEN 'morning'
              WHEN extract(hour FROM r.created_at) BETWEEN 16 AND 18 THEN 'evening'
              ELSE 'other' END AS shift,
         EXISTS (SELECT 1 FROM ride_offers o WHERE o.ride_id = r.id) AS offered
    FROM rides r CROSS JOIN settings s
   WHERE r.created_at >= s.end_day - 14 AND r.created_at < s.end_day
)
SELECT coalesce(shift, 'all') AS shift, coalesce(vehicle, 'all') AS vehicle,
       count(*) AS requests,
       count(*) FILTER (WHERE NOT offered) AS no_offer,
       count(accepted_at) AS accepted,
       round(100.0 * count(*) FILTER (WHERE accepted_at <= created_at + interval '90 seconds')
         / nullif(count(*), 0), 1) AS accepted_in_90s_pct,
       round((percentile_cont(0.9) WITHIN GROUP
         (ORDER BY extract(epoch FROM arrived_at - created_at) / 60.0))::numeric, 1) AS p90_minutes_to_arrival,
       count(*) FILTER (WHERE status = 'cancelled') AS cancelled,
       count(*) FILTER (WHERE status = 'searching') AS still_searching,
       count(*) FILTER (WHERE status = 'completed') AS completed,
       round(100.0 * count(*) FILTER (WHERE status = 'completed') / nullif(count(*), 0), 1) AS completed_pct,
       sum(driver_earning) FILTER (WHERE status = 'completed') AS after_fee_npr
  FROM sample
 GROUP BY GROUPING SETS ((shift, vehicle), ())
 ORDER BY shift, vehicle;

-- The first week of the 14-day window has seven full days of follow-up.
-- Match end_day to the first query when replaying a historical window.
WITH settings AS (
  SELECT current_date AS end_day
), first_trips AS (
  SELECT passenger_phone, min(completed_at) AS first_at
    FROM rides
   WHERE status = 'completed' AND passenger_phone IS NOT NULL
   GROUP BY passenger_phone
), cohort AS (
  SELECT EXISTS (
    SELECT 1 FROM rides r
     WHERE r.passenger_phone = f.passenger_phone AND r.status = 'completed'
       AND r.completed_at > f.first_at AND r.completed_at <= f.first_at + interval '7 days'
  ) AS repeated
  FROM first_trips f CROSS JOIN settings s
  WHERE first_at >= s.end_day - 14 AND first_at < s.end_day - 7
)
SELECT count(*) AS eligible_riders, count(*) FILTER (WHERE repeated) AS repeat_riders,
       round(100.0 * count(*) FILTER (WHERE repeated) / nullif(count(*), 0), 1) AS repeat_7d_pct
  FROM cohort;
COMMIT;
