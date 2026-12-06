CREATE TABLE `encrypted_record_parts` (
	`id` text NOT NULL,
	`part` integer NOT NULL,
	`payload` text NOT NULL,
	PRIMARY KEY(`id`, `part`),
	FOREIGN KEY (`id`) REFERENCES `encrypted_records`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `encrypted_records` ADD `expires_at` integer;--> statement-breakpoint
CREATE INDEX `records_owner_expiry` ON `encrypted_records` (`owner`,`expires_at`);