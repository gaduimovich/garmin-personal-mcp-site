# Garmin Personal MCP

Ask ChatGPT about your Garmin Connect workouts, sleep, steps, and training trends. The read-only connection runs on your own private ChatGPT Site. No home server, tunnel, or SiteRelay is required.

![Garmin Personal MCP preview showing the private connection page with a verified demo connection](docs/images/garmin-preview.png)

## Quick start

1. **Open your private Site.** Sign in as the owner. If prompted, select **Pin this account**.
2. **Verify the connection.** Select **Verify connection** and wait for confirmation. **Configured** only means a key is saved.
3. **Use it in ChatGPT.** Open **Plugins → Personal → Created by you**, connect the plugin for your Site, and start a new chat. Try: “Use my Garmin plugin to summarize my latest workout.”

Building a new Site? Follow the [setup guide](docs/guide.md#create-your-own-private-site). It covers getting a Garmin key, configuring the private Site, and publishing it with MCP enabled.

**Using Codex?** Open this checkout in Codex and ask: “Set up Garmin Personal MCP on a new private ChatGPT Site.” The repo’s [AGENTS.md](AGENTS.md) gives Codex the setup and verification steps.

## Privacy

Your Garmin key is stored as a managed Site secret. Calls must match your pinned ChatGPT user ID. ChatGPT receives the data the tool returns, which is a limited summary by default. The tools do not write to Garmin.

[Architecture and setup screenshots](docs/guide.md#how-it-works) · [Security and data handling](SECURITY.md) · [License](LICENSE)

Credits: [Garmin Open MCP](https://github.com/limited/garmin-connect-mcp) was the reference for compatible tool names and arguments. This project implements those calls in TypeScript using Garmin’s Personal API. The upstream MIT notice is retained in [LICENSE](LICENSE).

Unofficial project. Not affiliated with or endorsed by Garmin.
