-- 作业布置（homework_tasks）上的「上交截止时间」：完整日期时间 YYYY-MM-DDTHH:mm。
-- 老师布置作业时设定，可跨天；空串 = 未设置，不参与未交判定。
-- 0023 加在 homework_records 上的同名字段已不再使用（保留空串，不影响读写）。
ALTER TABLE homework_tasks ADD COLUMN due_at TEXT NOT NULL DEFAULT '';
