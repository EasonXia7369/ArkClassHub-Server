-- 课表单双周支持 + 节次上限放宽到 16 + 班级作息时间表。
-- SQLite 改不了 UNIQUE/CHECK 约束，只能「建新表 → 拷数据 → 换名」（README 迁移注意）。
-- timetable.week_parity: 'all'（每周）/ 'odd'（单周）/ 'even'（双周）。
-- classes.timetable_config: JSON { term_start: 'YYYY-MM-DD' | '', slots: [{ start: 'HH:MM', end: 'HH:MM' }, ...] }，
--   slots 按节次序号取用（slots[period-1]），未配置时前端回落推算口径。
CREATE TABLE timetable_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  weekday INTEGER NOT NULL CHECK (weekday BETWEEN 1 AND 7),
  period INTEGER NOT NULL CHECK (period BETWEEN 1 AND 16),
  week_parity TEXT NOT NULL DEFAULT 'all' CHECK (week_parity IN ('all', 'odd', 'even')),
  subject TEXT NOT NULL DEFAULT '',
  teacher TEXT NOT NULL DEFAULT '',
  UNIQUE (class_id, weekday, week_parity, period)
);
INSERT INTO timetable_new (id, class_id, weekday, period, week_parity, subject, teacher)
  SELECT id, class_id, weekday, period, 'all', subject, teacher FROM timetable;
DROP TABLE timetable;
ALTER TABLE timetable_new RENAME TO timetable;
CREATE INDEX idx_timetable_class ON timetable (class_id, weekday);
ALTER TABLE classes ADD COLUMN timetable_config TEXT NOT NULL DEFAULT '';
