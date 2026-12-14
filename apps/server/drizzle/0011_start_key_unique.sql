CREATE UNIQUE INDEX `idx_creation_sessions_start_key` ON `creation_sessions` (`start_key`) WHERE `start_key` IS NOT NULL;
