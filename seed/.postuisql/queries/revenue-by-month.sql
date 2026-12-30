-- @title Revenue by month
-- @description Paid and shipped orders
-- @chart bar x=month y=revenue
SELECT month, orders, revenue
FROM public.v_monthly_revenue
ORDER BY month;
