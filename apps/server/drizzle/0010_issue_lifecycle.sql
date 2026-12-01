ALTER TABLE `quality_issues` ADD `lifecycle` text DEFAULT 'measurement' NOT NULL;--> statement-breakpoint
ALTER TABLE `quality_issues` ADD `issue_key` text;--> statement-breakpoint
CREATE UNIQUE INDEX `idx_quality_issues_key` ON `quality_issues` (`run_id`,`issue_key`);--> statement-breakpoint
INSERT INTO `quality_issues` (
  `run_id`, `episode_idx`, `stage`, `checker`, `dimension`, `severity`, `check_type`,
  `target_type`, `target_id`, `evidence`, `suggestion`, `lifecycle`, `issue_key`, `exempted`, `created_at`
)
SELECT
  src.`run_id`,
  src.`episode_idx`,
  'conclusion',
  'character.consistency',
  'consistency',
  CASE
    WHEN src.`score` IS NULL THEN 'info'
    WHEN src.`score` / 10.0 < 0.5 THEN 'blocking'
    WHEN src.`score` / 10.0 < 0.7 THEN 'warning'
    ELSE 'info'
  END,
  'subjective',
  'entity',
  CAST(src.`entity_id` AS TEXT),
  json_object(
    'entityId', src.`entity_id`,
    'entityName', (SELECT c.`name` FROM `characters` c WHERE c.`id` = src.`entity_id`),
    'episodeIdx', src.`episode_idx`,
    'score', src.`score`,
    'assetTotal', src.`asset_total`,
    'assetSampled', src.`asset_sampled`,
    'refCount', src.`ref_count`,
    'model', src.`model`,
    'provider', src.`provider`,
    'note', src.`note`,
    'evaluatedAt', src.`evaluated_at`
  ),
  NULL,
  'conclusion',
  'character.consistency:' || src.`entity_id`,
  0,
  src.`evaluated_at`
FROM `character_consistency_results` src;--> statement-breakpoint
DROP TABLE `character_consistency_results`;