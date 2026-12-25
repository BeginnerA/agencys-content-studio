CREATE TABLE `creation_turn_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`session_id` integer NOT NULL,
	`turn_id` integer NOT NULL,
	`seq` integer NOT NULL,
	`type` text NOT NULL,
	`payload` text DEFAULT '{}' NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_creation_turn_events_seq` ON `creation_turn_events` (`session_id`,`seq`);--> statement-breakpoint
CREATE INDEX `idx_creation_turn_events_turn` ON `creation_turn_events` (`turn_id`);--> statement-breakpoint
CREATE TABLE `creation_turns` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`session_id` integer NOT NULL,
	`request_key` text NOT NULL,
	`user_content` text NOT NULL,
	`attachments` text DEFAULT '[]' NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`pending_kind` text,
	`pending_payload` text,
	`loop_state` text,
	`run_id` integer,
	`summary` text,
	`error` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`started_at` integer,
	`completed_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_creation_turns_request` ON `creation_turns` (`session_id`,`request_key`);--> statement-breakpoint
CREATE INDEX `idx_creation_turns_session` ON `creation_turns` (`session_id`);--> statement-breakpoint
CREATE INDEX `idx_creation_turns_status` ON `creation_turns` (`status`);--> statement-breakpoint
CREATE TABLE `creation_versions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`session_id` integer NOT NULL,
	`project_id` integer NOT NULL,
	`version_no` integer NOT NULL,
	`run_id` integer,
	`parent_version_id` integer,
	`title` text,
	`summary` text,
	`change_note` text,
	`manifest` text DEFAULT '{}' NOT NULL,
	`asset_ids` text DEFAULT '[]' NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_creation_versions_no` ON `creation_versions` (`session_id`,`version_no`);--> statement-breakpoint
CREATE INDEX `idx_creation_versions_session` ON `creation_versions` (`session_id`);--> statement-breakpoint
ALTER TABLE `creation_sessions` ADD `runtime_version` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `creation_sessions` ADD `active_turn_id` integer;--> statement-breakpoint
ALTER TABLE `creation_sessions` ADD `current_version_id` integer;