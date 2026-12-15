-- 班级天气城市配置：存中文城市名与经纬度，未配置（空串）时大板不显示天气卡。
ALTER TABLE classes ADD COLUMN weather_config TEXT NOT NULL DEFAULT '';
