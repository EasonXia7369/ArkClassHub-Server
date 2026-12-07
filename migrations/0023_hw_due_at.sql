-- 每项作业（class_id + day + subject + item_no）一个「应交截止时间」。
-- 只作为记录与展示：不参与未交名单判定，名单仍由老师手动勾选。
-- 老数据默认空串 = 未设置截止时间，行为与改造前一致。
ALTER TABLE homework_records ADD COLUMN due_at TEXT NOT NULL DEFAULT '';
