CREATE TABLE `brent_snapshot_diagnostics` (
	`id` text PRIMARY KEY NOT NULL,
	`observed_at` text NOT NULL,
	`premarket` integer NOT NULL,
	`payload` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `brent_diag_time_idx` ON `brent_snapshot_diagnostics` (`observed_at`);--> statement-breakpoint
CREATE INDEX `brent_diag_premarket_idx` ON `brent_snapshot_diagnostics` (`premarket`,`observed_at`);