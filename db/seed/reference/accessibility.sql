-- Reference data for accessibility: map legend. Idempotent.
-- Thresholds are a method decision of the thesis (docs/05-algorithms.md section 8). Classes are
-- derived in v_calculation_results, so stored maps follow a change at once; bump the cache
-- LEGEND_VERSION in services/accessibility/src/http/routes.ts so Redis does not keep the old ones.
-- 2026-12-08: dark green only where transit beats the car (the car time includes traffic and
-- parking since ALGO_VERSION 5, and with 1.2 most of a daytime map was dark green).
-- The rows are updated one by one in this order, so the ranges never overlap on the way.
INSERT INTO accessibility.ratio_classes (class_id, code, label, min_ratio, max_ratio, color, sort_order) VALUES
  (1, 'excellent',   'Transit faster than a car',          0.00, 1.00, '#1a9850', 1),
  (2, 'good',        'About as fast as a car',             1.00, 1.30, '#91cf60', 2),
  (3, 'fair',        'Noticeably slower',                  1.30, 1.70, '#fee08b', 3),
  (4, 'poor',        'About twice as slow',                1.70, 2.50, '#fc8d59', 4),
  (5, 'very_poor',   'Two and a half times slower or worse', 2.50, NULL, '#d73027', 5),
  (6, 'unreachable', 'Not reachable in the time limit', NULL, NULL, '#737373', 6),
  (7, 'no_transit',  'No stop within walking distance', NULL, NULL, '#bdbdbd', 7)
ON CONFLICT (class_id) DO UPDATE SET label = EXCLUDED.label, min_ratio = EXCLUDED.min_ratio,
  max_ratio = EXCLUDED.max_ratio, color = EXCLUDED.color, sort_order = EXCLUDED.sort_order;
