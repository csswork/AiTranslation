-- 两个新的功能类别：截图翻译（screenshot）与在线视频双语字幕（stream，读取视频网站现成字幕轨）。
-- 此前截图翻译还没有，在线视频字幕随托管请求报为 subtitle，与视频实时字幕、整份视频翻译混在一起。
-- 托管请求、被拒记录与自愿分享的计数都按同一套类别统计，三处约束一起放宽。
ALTER TABLE usage_events DROP CONSTRAINT usage_events_surface_check;
ALTER TABLE usage_events ADD CONSTRAINT usage_events_surface_check
  CHECK (surface IN ('selection', 'panel', 'page', 'site', 'image', 'screenshot', 'pdf', 'reader', 'subtitle', 'stream', 'alternatives'));
ALTER TABLE usage_rejections DROP CONSTRAINT usage_rejections_surface_check;
ALTER TABLE usage_rejections ADD CONSTRAINT usage_rejections_surface_check
  CHECK (surface IN ('selection', 'panel', 'page', 'site', 'image', 'screenshot', 'pdf', 'reader', 'subtitle', 'stream', 'alternatives'));
ALTER TABLE shared_feature_usage DROP CONSTRAINT shared_feature_usage_feature_check;
ALTER TABLE shared_feature_usage ADD CONSTRAINT shared_feature_usage_feature_check
  CHECK (feature IN ('selection', 'panel', 'page', 'site', 'image', 'screenshot', 'pdf', 'reader', 'subtitle', 'stream', 'alternatives'));
