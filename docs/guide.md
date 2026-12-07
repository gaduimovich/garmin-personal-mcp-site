# Setup and maintenance

## Create your own private Site

You need ChatGPT Sites, access to this repository, Node.js 22.13 or later, and your own Garmin Personal API key. Your regular Garmin password and a key named `GARMIN_MCP_API_KEY` are not substitutes.

1. **Get a Garmin key.** Follow [Garmin’s Personal API key instructions](https://developer.garmin.com/gc-developer-program/personal/personal-api/). Sign in to Garmin Connect on the web, choose **Create Key**, pick an expiry, and save the key when Garmin displays it.
2. **Create a private ChatGPT Site.** Keep it owner-only and enable its D1 database binding named `DB`.
3. **Build from this repository.** Replace the placeholder with your new Site’s project ID:

   ```sh
   npm ci --include=dev --include=optional --ignore-scripts
   npm run site:init -- <project_id> --replace
   npm run build
   ```

   The init command adds your Site ID to the hosting manifest. Keep that generated ID in the checkout used to publish your private Site; do not commit it back to this template repository.

4. **Add the Site’s managed production secrets:**

   | Name | Value |
   | --- | --- |
   | `GARMIN_PERSONAL_API_KEY` | Your Garmin Personal API key |
   | `GARMIN_OWNER_EMAIL` | The verified email on your ChatGPT account |
   | `VAULT_KEY` | A new encryption key generated with `openssl rand -base64 32` |

   Don’t put these values in chat, Git, or tool arguments. The Site’s connection page never asks you to paste a key.

5. **Publish privately.** In the ChatGPT or Codex session with access to Sites and your checkout, ask: “Package this checkout and publish it to my existing private Site. Keep it owner-only and MCP enabled.” Wait for the successful deployment and open the returned private Site link. Then follow the [quick start](../README.md#quick-start).

## Setup screenshots

The connection page below uses demo responses. Neither image contains a real key or account data.

**Pin your ChatGPT account once**

![Garmin connection page showing Owner setup required and the Pin this account button](images/pin-account.jpg)

**Verify the Garmin connection**

![Garmin connection page showing Configured and the confirmation Garmin connection verified](images/verify-connection.jpg)

## How it works

```mermaid
flowchart TD
    Chat["ChatGPT · Garmin plugin"]
    subgraph Site["Your private ChatGPT Site"]
        Identity["Sites verifies your ChatGPT identity"]
        Worker["Garmin MCP · checks your pinned user ID"]
        Secret["Managed secrets · Garmin key and vault key"]
        Store["Encrypted D1 · tokens and selected cached summaries"]
    end
    Garmin["Garmin Connect Personal API"]

    Chat -->|"Read-only tool request"| Identity
    Identity -->|"Verified Site-specific user ID"| Worker
    Secret -->|"Server-side only"| Worker
    Worker <-->|"Encrypted storage"| Store
    Worker <-->|"HTTPS · key exchange and data reads"| Garmin
    Worker -->|"Summary by default"| Chat
```

Your email authorizes the initial **Pin this account** step. Later calls match the pinned user ID. The Garmin key stays in the Site’s secret store, not in chat or the plugin. ChatGPT does see the data the tool returns. No SiteRelay, tunnel, or home server is in this path.

Read [Security and data handling](../SECURITY.md) before changing credentials or retention settings.

## App listing assets

**Name:** Garmin Personal MCP

**Description:** Read your Garmin Connect workouts, steps, sleep, and training trends in ChatGPT. A private, read-only connection hosted on your own Site.

**Icon:** [512 × 512 PNG](garmin-plugin-icon.png) or [SVG](../worker/ui/favicon.svg). The Site uses the SVG as its favicon. That does not automatically set the ChatGPT plugin card artwork.

## Develop and test

Use Node.js 22.13 or later. These tests use synthetic data and local D1, not Garmin credentials.

```sh
npm ci --include=dev --include=optional --ignore-scripts
npm audit --package-lock-only --include=dev --audit-level=low
npm run typecheck
npm run test:garmin
npm run build
npm run test:worker
```

The GitHub Actions security workflow runs on pull requests, pushes to main, and a daily schedule. For the current tool names and parameters, use the Site plugin’s tool list rather than a second inventory in the docs.

## Related projects

- [Garmin Connect to ChatGPT MCP](https://github.com/NevoNadav/Garmin-Connect-to-ChatGPT-MCP) also runs on ChatGPT Sites and uses the Personal API. It additionally offers a hosted OAuth connection for external MCP clients.
- [barcia/garmin-mcp](https://github.com/barcia/garmin-mcp) is a single-user Cloudflare Workers deployment using the Personal API and OAuth.
- [Mason-Levyy/garmin-personal-mcp](https://github.com/Mason-Levyy/garmin-personal-mcp) uses Garmin’s Personal API through a local Python install or self-hosted Docker.
