-- 一次性月付 / 年付（不自动续订，可用支付宝等只支持一次性付款的方式）：付款记在 orders，
-- plan 为 month_pass / year_pass；权益由已付款的这类订单按购买先后接续计算（见 src/billing/entitlements.js），不另建表。
ALTER TABLE orders DROP CONSTRAINT orders_plan_check;
ALTER TABLE orders ADD CONSTRAINT orders_plan_check CHECK (plan IN ('monthly', 'yearly', 'month_pass', 'year_pass'));
CREATE INDEX orders_user_pass ON orders (user_id, created_at) WHERE plan IN ('month_pass', 'year_pass');
