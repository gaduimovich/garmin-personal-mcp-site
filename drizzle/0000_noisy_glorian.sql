CREATE TABLE `leases` (
	`owner` text PRIMARY KEY NOT NULL,
	`nonce` text NOT NULL,
	`until` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `encrypted_records` (
	`id` text PRIMARY KEY NOT NULL,
	`owner` text NOT NULL,
	`payload` text NOT NULL
);
