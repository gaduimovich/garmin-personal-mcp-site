# Garmin Personal MCP for ChatGPT Sites

An unofficial, personal Garmin Connect MCP server hosted entirely by ChatGPT Sites. It calls Garmin's Personal API directly from the Site's server; there is no local relay, public credential form, or shared Garmin database. Live credential compatibility has not been verified.

This project implements 35 MCP tools: the 26 endpoint-specific names supplied for the deployment, plus nine operations matching the linked upstream's composite tool names. Responses are bounded summaries by default, and personal identifiers are omitted. Set `raw: true` on an individual call to opt into the complete response. Activity-file downloads also require `raw: true`.

## Use the test Site

Open [Garmin Direct MCP Test](https://garmin-direct-mcp-test-dec5.gaduimovich.chatgpt.site) and sign in with the Site owner's ChatGPT account. The Site is private and configured for one owner. Its Connection page explains the managed-secret setup; it never accepts or displays the Garmin key.

To connect the MCP tools, open the Site's ChatGPT plugin under **Plugins → Personal → Created by you** and install or connect it. In a new chat, verify all 35 tools are available. If the Site's test page or plugin asks you to sign in, use the same owner account.

The Git repository contains no Garmin credential. Each Site owner adds the credential under that Site's managed production secrets as `GARMIN_PERSONAL_API_KEY`. Never paste it into chat, a source file, or a tool argument. “Configured” only means the secret exists; it does not prove Garmin accepts it. A successful mock suite does not verify live authentication.

Do not use `GARMIN_MCP_API_KEY` from the linked upstream project here. That key protects the upstream MCP server itself; it is not a Garmin credential. The upstream project currently uses interactive Garmin account login and saved session tokens, while this Site uses a separate direct Personal API key exchange.

On the signed-in Site's Connection page, **Verify Garmin connection** sends the managed key from the server to Garmin and displays only a success or failure message. **Clear saved data** deletes encrypted bearer tokens and cached data; it does not remove the managed key. Remove the key separately from the Site's production secret settings when you want to revoke the connection.

## Create your own personal Site

1. Clone this repository and create a new **private** ChatGPT Site with Sites hosting enabled. The personal repo is private; grant your own account access before cloning.
2. Enable the Site's D1 database binding named `DB`, then run `npm run site:init -- <project_id> --replace` with the ID returned by Sites. This updates `.openai/hosting.json` from the included template, retaining the MCP capability.
3. The Site creates its two D1 tables on the first authenticated request. Build and publish the Worker using the Sites source workflow; `drizzle/0000_noisy_glorian.sql` remains available as the schema reference and test fixture.
4. In the Site's managed production secrets, add `VAULT_KEY` as base64 for 32 cryptographically random bytes and add a credential supported by the direct Personal API flow as `GARMIN_PERSONAL_API_KEY`. Keep the audience owner-only. Secret changes require a new deployment. Do not use the upstream server's `GARMIN_MCP_API_KEY` here. Live Garmin compatibility remains unverified.
5. Sign in to the private Site and connect its auto-created MCP plugin in ChatGPT.

Example Vault key generation on a system with OpenSSL:

```sh
openssl rand -base64 32
```

`VAULT_KEY` is the encryption key for persisted tokens and cached Garmin responses. It is never sent to the browser or an MCP client. Losing or rotating it makes existing encrypted rows unreadable; clear the Site's encrypted records before starting with a replacement. The Garmin key is held only in the managed runtime secret and is exchanged server-side for a bearer token; it is not written to the database.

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

The upstream names `garmin_get_sleep` and `garmin_get_activity` are supported by the corresponding deployment-specific tools, with compatible `day`, `include_raw`, and `include_samples` arguments. Tools do not write to Garmin; `garmin_sync` only warms the encrypted cache. Menstrual-cycle information is fetched only when its corresponding tool is explicitly called. Date ranges are bounded to one year and chunked to fit endpoint limits. Activity-file downloads are limited to 4 MiB and expire after 15 minutes.

## Encryption and access

- Health responses and bearer tokens stored in D1 use AES-256-GCM with a fresh random 96-bit nonce per write. The record key and owner index are HMAC-derived; the database stores no plaintext health values or Garmin credential.
- The Site requires an authenticated ChatGPT identity for API routes and scopes D1 records to that identity. The Site's own access policy must remain private and owner-only because its managed Garmin secret is shared by the server runtime.
- Garmin requests use fixed HTTPS origins, reject redirects, apply timeouts and response-size limits, and return generic upstream errors without response bodies.
- The MCP endpoint exposes tool schemas through `tools/list` and supports calls through `/mcp`. Sites authenticates requests before dispatching them.

## Local checks

These checks use only in-memory synthetic Garmin responses and a fake key. They never contact Garmin or require a real key.

```sh
npx tsc --noEmit
node scripts/test-garmin.mjs
```

The mock suite exercises all 35 tools, including all 26 supplied deployment names and all nine upstream-compatible operations. Integration checks cover SQLite ciphertext, owner scoping, access failures, MCP discovery and an authenticated synthetic HTTP `tools/call`, managed-key verification without payload return, credential exchange formatting, redirects, safe errors, response summaries, and download opt-in. A passing mock suite does not prove that a live Garmin credential works.

## Garmin compatibility

This is an unofficial integration with undocumented Garmin Connect Personal API endpoints. Garmin may change or restrict these endpoints, and it is not affiliated with or endorsed by Garmin. Use it only with your own account and credential, subject to Garmin's terms.

## Source and license

The 26 endpoint-specific tool names are from the deployment list supplied for this Site. The linked [`limited/garmin-connect-mcp` project](https://github.com/limited/garmin-connect-mcp) currently registers 11 different composite tools and uses interactive Garmin account login with `python-garminconnect`; its `GARMIN_MCP_API_KEY` protects that server's remote endpoint. This TypeScript Site's direct Personal API credential flow is separate and is not verified as compatible with that upstream login flow. The upstream project is MIT-licensed; see [LICENSE](LICENSE).
