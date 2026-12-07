# Security and data handling

## Access and credentials

- Keep the Site owner-only. The configured verified email is used once to authorize **Pin this account**. Later Garmin calls require the pinned Site-scoped user ID. A Site key or an email match alone does not grant data access.
- Keep the Garmin API key and vault key in the Site’s managed secrets. The Garmin credential is exchanged server-side over HTTPS; the Worker rejects redirects. Never paste real credentials into chat, tooling arguments, or GitHub.
- This access control relies on ChatGPT Sites authenticating requests and providing trusted identity headers. Do not expose the Worker directly as an unauthenticated Internet endpoint.

## What is stored

- Bearer tokens and selected short-lived summaries are encrypted in D1. Detailed and raw reads are not put in the compact cache. Activity files are explicitly requested and fetched fresh, not stored by the Site.
- The Site removes expired cache rows in bounded batches during use. **Delete expired cache** runs a batch on demand. There is no scheduled cleanup when the Site is idle.
- **Clear saved data** deletes the owner’s saved tokens and cache, not the Garmin key. It does not delete prior chat results, downloaded files, or provider backups.

## Replace a key

For a Garmin key replacement, update the managed secret and verify the connection again. **Clear saved data** removes older cached records if you no longer want to retain them.

Before replacing the vault key, pause new reads and run **Clear saved data** while the original key is still active. Wait for **Clear verified**, then replace the key. An empty check under a new key cannot verify removal of records written under the old key.

## Report a problem

Contact the maintainer privately. Include the affected route, version, and a sanitized description. Do not include real keys, raw health data, or account identifiers.
