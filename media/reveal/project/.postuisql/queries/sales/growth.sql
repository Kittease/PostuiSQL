-- @title Revenue since January
-- @description Paid and shipped orders, added up month after month
-- @chart area x=month y=revenue
SELECT month, sum(revenue) OVER (ORDER BY month) AS revenue
FROM v_monthly_revenue
ORDER BY month;
