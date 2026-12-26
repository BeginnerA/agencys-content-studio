CREATE TABLE `episode_links` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`episode_id` integer NOT NULL,
	`target_kind` text NOT NULL,
	`target_id` integer NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_episode_links_target` ON `episode_links` (`target_kind`,`target_id`,`episode_id`);--> statement-breakpoint
CREATE INDEX `idx_episode_links_project_episode` ON `episode_links` (`project_id`,`episode_id`);
