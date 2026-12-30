-- @title Revenue by month
-- @description Paid and shipped orders
-- @param since date = 2026-01-01
-- @chart bar x=month y=revenue decimals=0
SELECT to_char(date_trunc('month', created_at), 'YYYY-MM') AS month, sum(total) AS revenue
FROM public.orders
WHERE status IN ('paid', 'shipped') AND created_at >= :since
GROUP BY 1
ORDER BY 1;
