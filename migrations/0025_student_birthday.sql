-- 学生生日：只存 MM-DD（不存年份，避免家长端隐私泄露），空串 = 未登记。
-- 家长视图当天有寿星才显示生日卡，祝福语走 AI 生成并按日期缓存。
ALTER TABLE students ADD COLUMN birthday TEXT NOT NULL DEFAULT '';
