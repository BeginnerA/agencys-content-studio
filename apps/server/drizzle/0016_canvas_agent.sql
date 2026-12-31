CREATE TABLE `canvas_agent_turns` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`canvas_id` integer NOT NULL,
	`request_key` text NOT NULL,
	`user_content` text NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`loop_state` text,
	`summary` text,
	`error` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`started_at` integer,
	`completed_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_canvas_agent_turns_request` ON `canvas_agent_turns` (`canvas_id`,`request_key`);--> statement-breakpoint
CREATE INDEX `idx_canvas_agent_turns_canvas` ON `canvas_agent_turns` (`canvas_id`);--> statement-breakpoint
CREATE INDEX `idx_canvas_agent_turns_status` ON `canvas_agent_turns` (`status`);--> statement-breakpoint
CREATE TABLE `canvas_agent_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`canvas_id` integer NOT NULL,
	`turn_id` integer NOT NULL,
	`seq` integer NOT NULL,
	`type` text NOT NULL,
	`payload` text DEFAULT '{}' NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_canvas_agent_events_seq` ON `canvas_agent_events` (`canvas_id`,`seq`);--> statement-breakpoint
CREATE INDEX `idx_canvas_agent_events_turn` ON `canvas_agent_events` (`turn_id`);
