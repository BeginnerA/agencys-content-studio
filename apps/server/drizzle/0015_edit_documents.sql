CREATE TABLE `edit_documents` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`episode_id` integer,
	`run_id` integer,
	`name` text NOT NULL,
	`fps` integer DEFAULT 25 NOT NULL,
	`width` integer NOT NULL,
	`height` integer NOT NULL,
	`doc` text NOT NULL,
	`doc_rev` integer DEFAULT 0 NOT NULL,
	`render_status` text DEFAULT 'idle' NOT NULL,
	`render_asset_id` integer,
	`render_error` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_edit_documents_project` ON `edit_documents` (`project_id`);
--> statement-breakpoint
CREATE INDEX `idx_edit_documents_project_episode` ON `edit_documents` (`project_id`,`episode_id`);
