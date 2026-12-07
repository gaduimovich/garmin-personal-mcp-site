# Garmin MCP reference

## 26 deployment-specific tools

- `garmin_get_user_settings`
- `garmin_search_activities`
- `garmin_get_activity`
- `garmin_get_activity_workouts`
- `garmin_download_activity_file`
- `garmin_get_daily_summary`
- `garmin_get_daily_summaries`
- `garmin_get_steps`
- `garmin_get_stress`
- `garmin_get_hydration`
- `garmin_get_wellness_activities`
- `garmin_get_sleep`
- `garmin_get_sleep_summaries`
- `garmin_get_heart_rate`
- `garmin_get_heart_rate_zones`
- `garmin_get_hrv`
- `garmin_get_hrv_summaries`
- `garmin_get_body_battery`
- `garmin_get_spo2`
- `garmin_get_fitness_age`
- `garmin_get_weight_entries`
- `garmin_get_weight_summary`
- `garmin_get_weight_goals`
- `garmin_get_nutrition_log`
- `garmin_get_menstrual_cycle_summary`
- `garmin_get_menstrual_cycle_day`

## 9 upstream-compatible operations

- `garmin_connection_status`
- `garmin_sync`
- `garmin_get_day`
- `garmin_list_activities`
- `garmin_get_training_status`
- `garmin_get_body_metrics`
- `garmin_get_trends`
- `garmin_compare_periods`
- `garmin_recent_overview`

The upstream names `garmin_get_sleep` and `garmin_get_activity` are supported by the corresponding deployment-specific tools, with compatible `day`, `include_raw`, and `include_samples` arguments. Tools do not write to Garmin; `garmin_sync` only warms the encrypted cache. Menstrual-cycle information is fetched only when its corresponding tool is explicitly called. Date ranges are bounded to one year and chunked to fit endpoint limits. Activity-file downloads are limited to 4 MiB and are never cached by the Site. Owner-bound download links expire after 15 minutes and fetch a fresh copy from Garmin when opened.

## Encryption and access

- Sites authenticates requests before dispatch and supplies the verified identity headers. Every Garmin data route requires the Site-scoped user ID pinned at enrollment. The configured verified email is used only to authorize one same-origin enrollment; it never substitutes for the ID on data routes. A missing pin denies data access, and there is no remote reset endpoint. The Site access key alone supplies no user identity. Use this Worker behind Sites authentication and keep the Site owner-private.
- D1 stores AES-256-GCM ciphertext with a fresh random 96-bit nonce and authenticated record ID. The owner index and record IDs are keyed hashes. Record lengths, part counts and expiration times are visible to the database. Bearers, caches and files are scoped to the user and Garmin credential. Rotating the credential starts a fresh cache and invalidates previous download links.
- The five-minute compact cache admits reviewed fields from daily summaries, daily steps and activity lists. It keeps enough rows for trend calculations. Raw JSON reads, profile and detailed activity reads, sleep, reproductive health, nutrition, weight and other sensitive detail responses stay in request memory. Explicit ZIP downloads are not stored by the Site; private links expire after fifteen minutes and fetch a fresh copy. Generic positional numbers and profile containers are omitted from compact data; exact dates, activity IDs and reviewed measurements remain personal.
- Existing v17 full-response cache entries are ignored by the new cache namespace. The database sweeps up to 32 expired owner records whenever a Garmin request acquires a new storage lease. It does not run while idle; there is no timer or external caller. On the Garmin connection page, **Delete expired cache** runs the same bounded deletion even while Garmin is idle. This owner-authenticated, same-origin JSON POST to `/api/garmin/cleanup-expired` returns `deleted_records` and `limit`. Repeat if a batch is full. Cleanup cascades to file parts and preserves rows with no expiry. There is no background schedule.
- **Clear saved data** also deletes unexpired and legacy rows for the signed-in owner. Previously delivered chat results, downloaded files and provider backups have separate retention.
- Upstream requests use a fixed Garmin HTTPS origin, explicit redirect rejection, timeouts, byte limits and disabled fetch caching. Tool discovery reads only public schema metadata. Errors exclude Garmin response bodies.

### Before replacing the vault key

1. Keep the original `VAULT_KEY` and owner identity active. Finish active tool calls and stop sending reads during the change so another call cannot repopulate the cache.
2. Choose **Clear saved data** and confirm. The server deletes the owner's records across Garmin credential generations and checks for remaining parent records under the same lease. Wait for the **Clear verified** message (`verified_empty: true` in the authenticated disconnect response). If verification fails, keep the original key and retry.
3. Replace the managed vault key only after verification. A successful empty check under a *new* key cannot establish deletion under the old one. The application uses a single vault key and provides no recovery for an unavailable old key.

## Local and recurring checks

The status page is plain HTML, CSS, and JavaScript, served by the same Worker as the MCP API. No React or UI framework is required. The tests inject synthetic Garmin responses. The built Worker runs against local D1 on loopback.

```sh
npm ci --include=dev --include=optional --ignore-scripts
npm audit --package-lock-only --include=dev --audit-level=low
npm run typecheck
npm run test:garmin
npm run build
npm run test:worker
```

The lockfile audit queries the npm advisory registry. The regression suite covers all 35 tools, owner authorization, encryption, expiry, raw opt-in, redirect rejection and cache behavior. The Worker test verifies a 4 MiB activity file through both MCP and HTTP and checks that neither download path persists the file.

The repository includes a GitHub Actions workflow for pull requests, pushes to `main`, manual runs and a daily 08:23 UTC check. It uses a read-only repository token and synthetic inputs. Dependabot is configured to check npm dependencies and GitHub Actions every Monday. GitHub runs schedules and reads Dependabot configuration from the default branch. Repository-level Dependabot alerts and automated security fixes are separate GitHub settings.

The audit findings, measurements and proposed sharing mode are in the [security review](garmin-security-review.md).

## Garmin compatibility

This is an unofficial integration with undocumented Garmin Connect Personal API endpoints. Garmin may change or restrict these endpoints, and it is not affiliated with or endorsed by Garmin. Use it only with your own account and credential, subject to Garmin's terms.

## Source and license

The 26 endpoint-specific tool names are from the deployment list supplied for this Site. The linked [`limited/garmin-connect-mcp` project](https://github.com/limited/garmin-connect-mcp) currently registers 11 different composite tools and uses interactive Garmin account login with `python-garminconnect`; its `GARMIN_MCP_API_KEY` protects that server's remote endpoint. This TypeScript Site's direct Personal API credential flow is separate and is not verified as compatible with that upstream login flow. The upstream project is MIT-licensed; see [LICENSE](../LICENSE).


## Related projects

- [Garmin Connect to ChatGPT MCP](https://github.com/NevoNadav/Garmin-Connect-to-ChatGPT-MCP) also runs on ChatGPT Sites and uses the Personal API. It additionally offers a hosted OAuth connection for external MCP clients.
- [barcia/garmin-mcp](https://github.com/barcia/garmin-mcp) is a single-user Cloudflare Workers deployment using the Personal API and OAuth.
- [Mason-Levyy/garmin-personal-mcp](https://github.com/Mason-Levyy/garmin-personal-mcp) uses Garmin’s Personal API through a local Python install or self-hosted Docker.
