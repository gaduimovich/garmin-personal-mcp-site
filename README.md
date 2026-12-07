# Garmin Personal MCP

Ask ChatGPT about your Garmin Connect workouts, sleep, steps, and training trends. The read-only connection runs on your own private ChatGPT Site. No home server, tunnel, or SiteRelay is required.

![Garmin Personal MCP preview showing the private connection page with a verified demo connection](docs/images/garmin-preview.png)

## Quick start

**[Remix the Garmin template in ChatGPT](https://garmin-personal-mcp-template.gaduimovich.chatgpt.site)** to start from a clean copy. Keep your copy private; add your own Garmin key and pin your account. The shared template does not have access to anyone’s Garmin data.

1. **Open your private Site.** Sign in as the owner. If prompted, select **Pin this account**.
2. **Verify the connection.** Select **Verify connection** and wait for confirmation. **Configured** only means a key is saved.
3. **Use it in ChatGPT.** Open **Plugins → Personal → Created by you**, connect the plugin for your Site, and start a new chat. Try: “Use my Garmin plugin to summarize my latest workout.”

Building a new Site? Follow the [setup guide](docs/guide.md#create-your-own-private-site). It covers getting a Garmin key, configuring the private Site, and publishing it with MCP enabled.

**Using Codex?** Open this checkout in Codex and ask: “Set up Garmin Personal MCP on a new private ChatGPT Site.” The repo’s [AGENTS.md](AGENTS.md) gives Codex the setup and verification steps.

## MCP tools

Ask in plain language. If you’re building or debugging a client, here are the exact tool names.

<details>
<summary>Browse all 35 MCP tools</summary>

| Category | Tool names |
| --- | --- |
| Activities & exports | `garmin_search_activities`, `garmin_get_activity`, `garmin_get_activity_workouts`, `garmin_list_activities`, `garmin_download_activity_file` |
| Daily activity & wellness | `garmin_get_day`, `garmin_get_daily_summary`, `garmin_get_daily_summaries`, `garmin_get_steps`, `garmin_get_stress`, `garmin_get_hydration`, `garmin_get_wellness_activities` |
| Sleep & recovery | `garmin_get_sleep`, `garmin_get_sleep_summaries`, `garmin_get_hrv`, `garmin_get_hrv_summaries`, `garmin_get_body_battery`, `garmin_get_spo2` |
| Training & heart rate | `garmin_get_training_status`, `garmin_get_heart_rate`, `garmin_get_heart_rate_zones`, `garmin_get_fitness_age` |
| Weight, body & nutrition | `garmin_get_body_metrics`, `garmin_get_weight_entries`, `garmin_get_weight_summary`, `garmin_get_weight_goals`, `garmin_get_nutrition_log` |
| Menstrual cycle | `garmin_get_menstrual_cycle_summary`, `garmin_get_menstrual_cycle_day` |
| Trends & comparisons | `garmin_get_trends`, `garmin_compare_periods`, `garmin_recent_overview` |
| Connection, settings & cache | `garmin_connection_status`, `garmin_get_user_settings`, `garmin_sync` |

</details>

Tools do not write to Garmin. `garmin_sync` only warms the Site cache. Activity-file downloads require explicit `raw: true`. For parameters and defaults, use each tool’s schema.

## Privacy

Your Garmin key is stored as a managed Site secret. Calls must match your pinned ChatGPT user ID. ChatGPT receives the data the tool returns, which is a limited summary by default. The tools do not write to Garmin.

[Architecture and setup screenshots](docs/guide.md#how-it-works) · [Security and data handling](SECURITY.md) · [License](LICENSE)

Credits: [Garmin Open MCP](https://github.com/limited/garmin-connect-mcp) was the reference for compatible tool names and arguments. This project implements those calls in TypeScript using Garmin’s Personal API. The upstream MIT notice is retained in [LICENSE](LICENSE).

Unofficial project. Not affiliated with or endorsed by Garmin.
