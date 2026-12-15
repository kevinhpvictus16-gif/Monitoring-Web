CREATE TABLE "alert_logs" (
	"id" serial PRIMARY KEY NOT NULL,
	"channel" text DEFAULT 'telegram' NOT NULL,
	"severity" text DEFAULT 'info' NOT NULL,
	"message" text NOT NULL,
	"delivered" boolean DEFAULT false NOT NULL,
	"error_detail" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "device_logs" (
	"id" serial PRIMARY KEY NOT NULL,
	"device_id" integer NOT NULL,
	"status" text NOT NULL,
	"latency_ms" integer,
	"ups_battery_charge" integer,
	"message" text DEFAULT '' NOT NULL,
	"is_transition" boolean DEFAULT false NOT NULL,
	"checked_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "devices" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"ip_address" text NOT NULL,
	"category" text NOT NULL,
	"switch_type" text,
	"location" text DEFAULT '' NOT NULL,
	"snmp_community" text DEFAULT 'public' NOT NULL,
	"snmp_version" text DEFAULT '2c' NOT NULL,
	"snmp_port" integer DEFAULT 161 NOT NULL,
	"monitor_profile" text DEFAULT 'snmp' NOT NULL,
	"internet_url" text DEFAULT 'https://www.google.com/generate_204' NOT NULL,
	"dns_target" text DEFAULT 'google.com' NOT NULL,
	"probe_mode" text DEFAULT 'live' NOT NULL,
	"sim_state" text DEFAULT 'normal' NOT NULL,
	"ups_battery_threshold" integer DEFAULT 25 NOT NULL,
	"last_status" text DEFAULT 'unknown' NOT NULL,
	"last_latency_ms" integer,
	"sys_name" text,
	"sys_descr" text,
	"sys_uptime" text,
	"ups_battery_charge" integer,
	"ups_battery_minutes" integer,
	"ups_battery_voltage" text,
	"ups_battery_temp" integer,
	"ups_output_source" text,
	"last_error" text,
	"last_checked_at" timestamp,
	"created_by_uid" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "devices_ip_port_unique" UNIQUE("ip_address","snmp_port")
);
--> statement-breakpoint
CREATE TABLE "probe_results" (
	"id" serial PRIMARY KEY NOT NULL,
	"device_id" integer NOT NULL,
	"probe_type" text NOT NULL,
	"status" text NOT NULL,
	"latency_ms" integer,
	"target" text DEFAULT '' NOT NULL,
	"error_detail" text,
	"checked_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "probe_results_device_type_unique" UNIQUE("device_id","probe_type")
);
--> statement-breakpoint
CREATE TABLE "telegram_settings" (
	"id" serial PRIMARY KEY NOT NULL,
	"chat_id" text DEFAULT '' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"alert_on_down" boolean DEFAULT true NOT NULL,
	"alert_on_recovery" boolean DEFAULT true NOT NULL,
	"alert_on_ups_low" boolean DEFAULT true NOT NULL,
	"ups_threshold_default" integer DEFAULT 25 NOT NULL,
	"poll_interval_sec" integer DEFAULT 60 NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ticket_actions" (
	"id" serial PRIMARY KEY NOT NULL,
	"ticket_id" integer NOT NULL,
	"step_number" integer NOT NULL,
	"action_note" text NOT NULL,
	"cause_update" text,
	"status_after" text DEFAULT 'in_progress' NOT NULL,
	"technician_uid" text NOT NULL,
	"technician_name" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ticket_attachments" (
	"id" serial PRIMARY KEY NOT NULL,
	"ticket_id" integer NOT NULL,
	"action_id" integer,
	"file_name" text NOT NULL,
	"original_name" text NOT NULL,
	"mime_type" text NOT NULL,
	"file_size" integer NOT NULL,
	"file_url" text NOT NULL,
	"caption" text DEFAULT '' NOT NULL,
	"uploaded_by_uid" text NOT NULL,
	"uploaded_by_name" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tickets" (
	"id" serial PRIMARY KEY NOT NULL,
	"ticket_number" text NOT NULL,
	"device_id" integer,
	"device_name" text NOT NULL,
	"device_ip" text NOT NULL,
	"device_category" text DEFAULT 'router' NOT NULL,
	"title" text NOT NULL,
	"cause" text DEFAULT '' NOT NULL,
	"action_summary" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"priority" text DEFAULT 'high' NOT NULL,
	"created_by_uid" text NOT NULL,
	"created_by_name" text NOT NULL,
	"assigned_to_name" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"resolved_at" timestamp,
	CONSTRAINT "tickets_ticket_number_unique" UNIQUE("ticket_number")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" serial PRIMARY KEY NOT NULL,
	"uid" text,
	"username" text NOT NULL,
	"email" text,
	"display_name" text NOT NULL,
	"password_hash" text NOT NULL,
	"photo_url" text,
	"role" text DEFAULT 'technician' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "users_uid_unique" UNIQUE("uid"),
	CONSTRAINT "users_username_unique" UNIQUE("username")
);
--> statement-breakpoint
ALTER TABLE "device_logs" ADD CONSTRAINT "device_logs_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "probe_results" ADD CONSTRAINT "probe_results_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_actions" ADD CONSTRAINT "ticket_actions_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_attachments" ADD CONSTRAINT "ticket_attachments_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_attachments" ADD CONSTRAINT "ticket_attachments_action_id_ticket_actions_id_fk" FOREIGN KEY ("action_id") REFERENCES "public"."ticket_actions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE set null ON UPDATE no action;