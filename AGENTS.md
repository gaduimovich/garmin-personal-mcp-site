# Garmin Personal MCP: Codex setup

This repository builds a read-only Garmin Connect MCP for each user's own private ChatGPT Site. It does not need a home server or SiteRelay. For human-facing steps, see [the setup guide](docs/guide.md) and [security notes](SECURITY.md).

## When the user asks to set up Garmin

1. **Check prerequisites.** Use Node.js 22.13 or later and a Codex session with the ChatGPT Sites tools. Use the current Sites skill and native tools for hosting. If Sites isn't available, complete the local checks and tell the user what is blocked. Do not substitute a public Worker, shared Site, or custom tunnel.
2. **Choose the right private Site.** Reuse an existing Site only if the user identifies it for this install. Otherwise create a new owner-only Site for the requested setup. Keep D1 bound as `DB` and leave MCP enabled. Never make the Site or this repository public as part of setup.
3. **Prepare and validate the checkout.** Check for unrelated edits. Put the Site project ID returned by Sites in `SITE_PROJECT_ID` in your shell session, then run:

   ```sh
   npm ci --include=dev --include=optional --ignore-scripts
   npm run site:init -- "$SITE_PROJECT_ID"
   npm run typecheck
   npm run test:garmin
   npm run build
   npm run test:worker
   ```

   If the checkout is already linked to a different Site, stop and resolve the mismatch. Use `--replace` only for a verified intentional retarget of the deployment checkout. The generic source repository must not receive a user's Site ID or credentials.
4. **Have the user set managed production secrets.** Direct them to [Garmin's Personal API key instructions](https://developer.garmin.com/gc-developer-program/personal/personal-api/) and their private Site's secret settings. They set `GARMIN_PERSONAL_API_KEY` to the resulting key, `GARMIN_OWNER_EMAIL` to their verified ChatGPT email, and `VAULT_KEY` to a fresh 32-byte value generated with `openssl rand -base64 32`. Tell them to enter the values directly in the secret settings, not in chat, source, logs, preview fixtures, or tool arguments. Don't request values or replace any working secret without permission. An upstream MCP server key or Garmin password will not work here.
5. **Publish privately via Sites.** Use the supported Sites source and publication workflow for the intended project. Confirm the deploy succeeded, MCP is enabled, and only the owner has access. Do not change the Site's audience to troubleshoot sign-in.
6. **Finish in the user's account.** Give the user the private Site link. They sign in and choose **Pin this account** if prompted; no user ID environment variable is required. Ask them to select **Verify connection** and then connect the Site-generated plugin under **Plugins → Personal → Created by you** if needed. If tools are available, prefer `garmin_connection_status` with `verify: true` as the live test; don't fetch a workout unless asked. Distinguish a successful build, successful private deploy, configured key, and verified live connection. If someone needs to sign in or enter a secret, report that exact remaining step.

## Guardrails for changes

- Preserve the pinned-owner check, managed-secret handling, output filtering, retention, and read-only access.
- Use synthetic data for local tests. Never put real workout data, health details, keys, tokens, user IDs, or personal URLs in commits or screenshots.
- Before replacing a working vault key, follow [the documented procedure](SECURITY.md#replace-a-key).
