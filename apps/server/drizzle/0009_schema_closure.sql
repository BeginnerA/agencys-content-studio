ALTER TABLE `pipeline_runs` ADD `chain_kind` text;--> statement-breakpoint
ALTER TABLE `creation_sessions` ADD `agent_mode` integer;--> statement-breakpoint
ALTER TABLE `creation_sessions` ADD `decision` text;--> statement-breakpoint
ALTER TABLE `creation_sessions` ADD `decision_hash` text;--> statement-breakpoint
ALTER TABLE `creation_sessions` ADD `workflow_id` integer;--> statement-breakpoint
ALTER TABLE `creation_messages` ADD `agent_role` text;