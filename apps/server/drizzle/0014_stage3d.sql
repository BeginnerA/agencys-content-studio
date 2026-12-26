CREATE TABLE `stage3d_scenes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`name` text NOT NULL,
	`doc` text NOT NULL,
	`cover_asset_id` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_stage3d_scenes_project` ON `stage3d_scenes` (`project_id`);
