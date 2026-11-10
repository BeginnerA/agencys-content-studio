ALTER TABLE `quality_scores` ADD COLUMN `evaluability` text DEFAULT '{"citation":false,"consistency":false,"coherence":false,"cost":false}' NOT NULL;
