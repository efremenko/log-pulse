CREATE TABLE `events` (
	`id` text PRIMARY KEY NOT NULL,
	`object_name` text NOT NULL,
	`event_type` text NOT NULL,
	`event_at` integer NOT NULL,
	`term_code` text NOT NULL,
	`exact_deadline_at` integer,
	`deadline_at` integer,
	`contact_name` text NOT NULL,
	`contact_phone` text NOT NULL,
	`description` text NOT NULL,
	`status` text NOT NULL,
	`author_name` text NOT NULL,
	`author_role` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`confirmed_at` integer,
	`cancelled_at` integer,
	`version` integer DEFAULT 1 NOT NULL,
	`failure_stage` text,
	`failure_code` text,
	`failure_message` text,
	`failure_at` integer
);
--> statement-breakpoint
CREATE INDEX `events_event_at_idx` ON `events` (`event_at`);--> statement-breakpoint
CREATE TABLE `facts` (
	`id` text PRIMARY KEY NOT NULL,
	`event_id` text NOT NULL,
	`key` text NOT NULL,
	`kind` text NOT NULL,
	`label` text NOT NULL,
	`raw_value` text NOT NULL,
	`normalized_value` text NOT NULL,
	`display_value` text NOT NULL,
	`required_for` text NOT NULL,
	`optional_for` text NOT NULL,
	`sort_order` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`event_id`) REFERENCES `events`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `facts_event_key_uq` ON `facts` (`event_id`,`key`);--> statement-breakpoint
CREATE TABLE `recipients` (
	`id` text PRIMARY KEY NOT NULL,
	`event_id` text NOT NULL,
	`stream_id` text NOT NULL,
	`audience` text NOT NULL,
	`channel` text NOT NULL,
	`name` text NOT NULL,
	`contact_normalized` text NOT NULL,
	`contact_display` text NOT NULL,
	`linked` text NOT NULL,
	`planned_times` text NOT NULL,
	`status` text NOT NULL,
	`block_reasons` text NOT NULL,
	`sort_order` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`event_id`) REFERENCES `events`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`stream_id`) REFERENCES `streams`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `recipients_stream_idx` ON `recipients` (`stream_id`,`sort_order`);--> statement-breakpoint
CREATE TABLE `streams` (
	`id` text PRIMARY KEY NOT NULL,
	`event_id` text NOT NULL,
	`audience` text NOT NULL,
	`channel` text NOT NULL,
	`status` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`template_key` text NOT NULL,
	`subject_doc` text,
	`body_doc` text NOT NULL,
	`generated_subject_doc` text,
	`generated_body_doc` text NOT NULL,
	`final_subject` text,
	`final_text` text NOT NULL,
	`sms_length` integer,
	`sms_segments` integer,
	`validation` text NOT NULL,
	`block_reasons` text NOT NULL,
	`llm_used` integer NOT NULL,
	`fallback_reason` text,
	`error_message` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`event_id`) REFERENCES `events`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `streams_event_audience_uq` ON `streams` (`event_id`,`audience`);--> statement-breakpoint
CREATE TABLE `wms_snapshots` (
	`id` text PRIMARY KEY NOT NULL,
	`event_id` text NOT NULL,
	`fetched_at` integer NOT NULL,
	`status` text NOT NULL,
	`error_code` text,
	`error_message` text,
	`raw_data` text,
	`filtered_data` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`event_id`) REFERENCES `events`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `wms_snapshots_event_idx` ON `wms_snapshots` (`event_id`,`created_at`);