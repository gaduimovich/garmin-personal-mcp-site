CREATE TABLE `garmin_owner_pin` (
	`slot` integer PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	CONSTRAINT "owner_pin_singleton" CHECK("garmin_owner_pin"."slot" = 1)
);
