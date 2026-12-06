# Garmin MCP security review

Reviewed against base commit `bdc11af` on December 5, 2026, then integrated with the 35-tool v16 source at `4f43a6d`. The review covered the browser API, MCP dispatcher, outgoing requests, response shaping, encrypted D1 storage, dependency lockfile and production Worker build. The tests used synthetic data.

| Finding | Change and verification |
| --- | --- |
| A second Site viewer could have used the single server-side Garmin credential if sharing changed. | Private browser routes and MCP data calls require the Site identity and the configured verified owner email. Tests cover a second viewer, missing identity, missing owner configuration and denial before storage access. |
| Selecting fields could disclose names, locations or free text from a cached response. | Compact mode admits reviewed keys and scalar types and bounds nesting and list sizes. Nested projections pass through the same filter on cache hits. A raw call can still return the original personal data. |
| The server buffered request bodies before enforcing their limit. Worker Fetch also rejected the old redirect option. | The server counts bytes as it reads and cancels oversized streams. The client requests manual redirect handling, rejects non-success statuses and disables framework fetch caching. Tests cover streams, multibyte JSON and redirect responses on both credential exchange and data reads. |
| A single D1 row could exceed platform limits for a permitted download. Expired records could accumulate, and a delayed request could rewrite data after a clear. | D1 batches store large authenticated envelopes in pieces of at most 1 MiB. Expiry is checked at read time. A bounded sweep reclaims expired rows on later writes. A lease check in the write prevents a stale writer from restoring cleared data. The Worker test compares both representations of a full 4 MiB file and checks cascading deletion. |
| The internal record listing used only the owner index, so it could return a previous Garmin key’s cached values. A delayed clear could also delete records after another request acquired the lease. | Listing now checks the same record ID as direct reads. A leased clear checks the current nonce in the deletion statement. SQLite tests cover key replacement and removal, a stale clear, repeated clearing and deletion of file parts while preserving another owner’s data. |
| The original lockfile had 35 npm advisory findings, including 3 critical. The production subset had 6 findings, including 1 critical. | Updated Next.js, React Server Components, the Worker toolchain and affected transitive packages. Both full and production audits of the revised lockfile reported zero known advisories. New advisories can appear without a code change. |

## Performance

The same synthetic authenticated HTTP requests were exercised against SQLite with counted SQL statements and an injected Garmin transport. The yearly case requests 366 days of steps in 14 chunks. These are operation counts. Network latency and deployed throughput require separate measurements.

| Request | D1 reads before | D1 reads after | Garmin requests before / after |
| --- | ---: | ---: | ---: |
| MCP tool discovery | 2 | 0 | 0 / 0 |
| Year of steps, cold | 30 | 17 | 15 / 15 |
| Same year, warm | 16 | 15 | 0 / 0 |
| Same year, forced refresh | 30 | 2 | 14 / 14 |

The merged Worker includes one storage schema read when the D1 binding is first used. Metadata-only discovery skips that read. Each cold or forced-refresh example adds one bounded expiry cleanup statement. A request reuses its bearer and cryptographic keys. Compact range output retains at most three chunk summaries. Test assertions cover the post-change read and upstream call counts.

## Proposed obfuscation for sharing

The current compact response is designed for the owner's private analysis. Activity IDs, dates and distinctive measurements can identify a person when combined with other records. For sharing trends with a coach or another chat, an opt-in sharing mode could reduce that exposure.

Minimize retention first. The hardened five-minute cache stores versioned projections of reviewed daily, step and activity-list records. Unknown shapes and sensitive endpoints are processed in memory, and ordinary raw reads fetch fresh. Original activity ZIPs remain an explicit download opt-in. For a future sharing mode, compute the aggregate in request memory and discard the input. Retain only the fields needed for an explicitly saved export.

1. **Define the output.** Start with weekly step, sleep and resting-heart-rate summaries. Omit activity IDs, exact dates and times, GPS, routes, device identifiers, free text, original files and reproductive-health data. Use relative weeks and round totals or medians to documented intervals. When a week has fewer than three contributing days, suppress it and report incomplete coverage.
2. **Apply the policy on the server.** Aggregate before serializing any MCP text, embedded resource or browser response. Reject raw output and file requests within sharing mode. Intersect field selection with the sharing schema. For a future multi-activity export that needs joins, use export-scoped random aliases so separate exports cannot be joined by a stable identifier.
3. **Test the privacy and utility tradeoff.** Use synthetic sparse weeks, overlapping exports, GPS-bearing activities and nested unknown fields. Check all output paths on warm and cold caches for prohibited values. Compare rounded results with known fixture totals and document rounding and suppression in the result.
4. **Roll out by explicit choice.** Preview the exact export and its date granularity before release. Repeated exports, unusual training patterns and small groups still carry linkage risk. Original Garmin records, previously delivered chats and downloaded files retain their own contents.

## Rollout considerations

Configure `GARMIN_OWNER_EMAIL` and apply migration `0001_encrypted_record_retention.sql` with the new Worker. A credential rotation invalidates prior cache entries and download links. Legacy records lack an indexed expiry and can be removed with **Clear saved data**. Pinning the owner assumes Sites supplies trusted identity headers. Hosted identity propagation, real Garmin authentication and data coverage for undocumented upstream shapes require an owner-controlled check before relying on a deployment.

`GARMIN_PERSONAL_API_KEY` and `VAULT_KEY` have separate roles. The current vault imports the same 32 vault-key bytes for AES-GCM and HMAC indexing. Both ciphertext and owner indexes depend on that key. Use Clear saved data under the old vault key and wait for the verified-empty result before replacing it. Keep reads quiescent until the key change is complete. Rotating first can leave rows that the new owner index cannot locate for deletion. Independent encryption and indexing subkeys would require a versioned migration.

Replacing the Garmin key changes which records the application can read. Restoring the same Garmin key can make its unexpired records accessible again. **Clear saved data** deletes records from all Garmin key generations for the signed-in owner, including when the Garmin key has already been removed. Revocation of an upstream credential is handled by Garmin.

Synthetic HTTP and MCP failure tests check application console output and error responses for fixture keys, bearer tokens, owner email and health text. Provider access logs, database backups and copies already delivered to a client are outside these tests.
