# Garmin Personal MCP for ChatGPT Sites

An unofficial, personal Garmin Connect MCP server hosted entirely by ChatGPT Sites. It calls Garmin's Personal API directly from the Site's server; there is no local relay, public credential form, or shared Garmin database. Live credential compatibility has not been verified.

This project implements 35 MCP tools: the 26 endpoint-specific names supplied for the deployment, plus nine operations matching the linked upstream's composite tool names. Default responses contain reviewed measurements, dates and activity IDs. The `fields` argument narrows that summary. Set `raw: true` on an individual call to opt into the complete response. Activity-file downloads also require `raw: true`.

## Use the test Site

Open [Garmin Direct MCP Test](https://garmin-direct-mcp-test-dec5.gaduimovich.chatgpt.site) and sign in with the Site owner's ChatGPT account. The Site is private and configured for one owner. On the connection page, choose **Pin this account** once to bind Garmin access to your signed-in ChatGPT account. The page never accepts or displays the Garmin key.

To connect the MCP tools, open the Site's ChatGPT plugin under **Plugins → Personal → Created by you** and install or connect it. In a new chat, verify all 35 tools are available. If the Site's test page or plugin asks you to sign in, use the same owner account.

The Git repository contains no Garmin credential. Each Site owner adds the credential under that Site's managed production secrets as `GARMIN_PERSONAL_API_KEY`. Never paste it into chat, a source file, or a tool argument. “Configured” only means the secret exists; it does not prove Garmin accepts it. A successful mock suite does not verify live authentication.

Do not use `GARMIN_MCP_API_KEY` from the linked upstream project here. That key protects the upstream MCP server itself; it is not a Garmin credential. The upstream project currently uses interactive Garmin account login and saved session tokens, while this Site uses a separate direct Personal API key exchange.

On the signed-in Site’s Garmin connection page, **Verify connection** sends the managed key from the server to Garmin and displays only a success or failure message. **Clear saved data** deletes encrypted bearer tokens and cached data; it does not remove the managed key. Remove the key separately from the Site's production secret settings when you want to revoke the connection.

## Create your own personal Site

1. Clone this repository and create a new **private** ChatGPT Site with Sites hosting enabled. The personal repo is private; grant your own account access before cloning.
2. Enable the Site's D1 database binding named `DB`, then run `npm run site:init -- <project_id> --replace` with the ID returned by Sites. This updates `.openai/hosting.json` from the included template, retaining the MCP capability.
3. A new database can initialize on first owner use or be provisioned with the migrations under `drizzle/` in order. For an existing v16 database with the original two tables, apply the pending migrations in order before serving the new Worker. It adds a nullable expiry column, a parts table and an owner/expiry index. Existing ciphertext and leases are preserved. Leave the existing vault and Garmin keys in place.
4. In the Site's managed production secrets, add `VAULT_KEY` as base64 for 32 cryptographically random bytes and add a credential supported by the direct Personal API flow as `GARMIN_PERSONAL_API_KEY`. Set `GARMIN_OWNER_EMAIL` to the owner's verified ChatGPT email for one-time pinning and keep the audience owner-only. Secret changes require a new deployment. Do not use the upstream server's `GARMIN_MCP_API_KEY` here. Live Garmin compatibility remains unverified.
5. Sign in to the private Site and connect its auto-created MCP plugin in ChatGPT.

Example Vault key generation on a system with OpenSSL:

```sh
openssl rand -base64 32
```

`VAULT_KEY` is the encryption key for persisted tokens and cached Garmin responses. It is never sent to the browser or an MCP client. A replacement derives different owner and record IDs. Follow the vault-key replacement steps below while the original key is active. The Garmin key is held only in the managed runtime secret and is exchanged server-side for a bearer token; it is not written to the database.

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

The audit findings, measurements and proposed sharing mode are in the [security review](docs/garmin-security-review.md).

## Garmin compatibility

This is an unofficial integration with undocumented Garmin Connect Personal API endpoints. Garmin may change or restrict these endpoints, and it is not affiliated with or endorsed by Garmin. Use it only with your own account and credential, subject to Garmin's terms.

## Source and license

The 26 endpoint-specific tool names are from the deployment list supplied for this Site. The linked [`limited/garmin-connect-mcp` project](https://github.com/limited/garmin-connect-mcp) currently registers 11 different composite tools and uses interactive Garmin account login with `python-garminconnect`; its `GARMIN_MCP_API_KEY` protects that server's remote endpoint. This TypeScript Site's direct Personal API credential flow is separate and is not verified as compatible with that upstream login flow. The upstream project is MIT-licensed; see [LICENSE](LICENSE).
