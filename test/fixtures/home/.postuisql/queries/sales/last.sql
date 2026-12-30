-- @title Last orders
-- @param n int = 3
-- @chart bar x=id y=total
SELECT id, total FROM orders ORDER BY id DESC LIMIT :n::int;
