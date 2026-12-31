-- @title Best sellers
-- @description Revenue of the ten products that sell the most
-- @chart bar x=product y=revenue
SELECT p.sku AS product, round(sum(i.line_total)) AS revenue
FROM products p
JOIN order_items i ON i.product_id = p.id
GROUP BY p.sku
ORDER BY revenue DESC
LIMIT 10;
