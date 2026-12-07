# Garmin Personal MCP

Read workouts, steps, sleep, and training trends from your Garmin Connect account in ChatGPT. This unofficial, read-only integration runs on your own private ChatGPT Site. No home server, tunnel, or SiteRelay required.

## Connect to a Site that’s already set up

1. Open your private Site and sign in with the ChatGPT account that owns it. If you see **Pin this account**, select it.
2. Select **Verify connection**. Wait for confirmation that Garmin accepted your key. **Configured** alone only means a key is saved.
3. In ChatGPT, open **Plugins → Personal → Created by you** and select the plugin for your Site. Choose **Install** or **Connect** if prompted. Start a new chat and ask: **“Use my Garmin plugin to summarize my latest workout.”**

If the plugin doesn’t appear, check that the Site was published with MCP enabled and that you’re using the same ChatGPT account, then start a new chat.

<details>
<summary>See the two setup screens</summary>

Screenshots from the actual setup page using demo responses. No account data or real keys.

**Pin your ChatGPT account once**

![Garmin connection page showing Owner setup required and the Pin this account button](docs/images/pin-account.jpg)

**Verify the Garmin connection**

![Garmin connection page showing Configured and the confirmation Garmin connection verified](docs/images/verify-connection.jpg)

</details>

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

4. **Add the Site’s managed production secrets:**

   | Name | Value |
   | --- | --- |
   | `GARMIN_PERSONAL_API_KEY` | Your Garmin Personal API key |
   | `GARMIN_OWNER_EMAIL` | The verified email on your ChatGPT account |
   | `VAULT_KEY` | A new encryption key generated with `openssl rand -base64 32` |

   Don’t put these values in chat, Git, or tool arguments. The Site’s connection page never asks you to paste a key.

5. **Publish privately.** In the ChatGPT or Codex session with access to Sites and your checkout, ask: “Package this checkout and publish it to my existing private Site. Keep it owner-only and MCP enabled.” Wait for the successful deployment and open the returned private Site link. Then follow **Connect to a Site that’s already set up** above.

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

[Tool list, maintenance, and tests](docs/reference.md) · [Plugin icon and description](docs/plugin-listing.md)
