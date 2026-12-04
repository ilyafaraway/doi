# Provider setup

Install and sign in to at least one supported agent before using MonoCode. MonoCode runs the CLIs you install and reuses their existing logins.

Follow each provider’s linked installation guide for platform requirements and installation options. Use the installation and login commands below where provided.

- [Claude Code](https://claude.com/product/claude-code) - `claude auth login`
- [Codex](https://developers.openai.com/codex/cli) - `codex login`
- [Cursor CLI](https://cursor.com/cli) - `agent login`
- [Grok Build](https://docs.x.ai/build/overview) - `curl -fsSL https://x.ai/cli/install.sh | bash` then `grok login`
- [OpenCode](https://opencode.ai) - `opencode auth login`
- [Antigravity](https://antigravity.google/docs/cli-install) (macOS/Linux) - `curl -fsSL https://antigravity.google/cli/install.sh | bash`, then run `agy` once to sign in
- [Pi](https://pi.dev/) - `npm install -g @earendil-works/pi-coding-agent`
- [omp](https://omp.sh) - `curl -fsSL https://omp.sh/install | sh`
- [fx](https://fx.sh) - `curl -fsSL https://fx.sh/setup.sh | bash` then `fx login`
- [Hermes Agent](https://github.com/NousResearch/hermes-agent) - macOS/Linux: `curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash`; Windows PowerShell: `iex (irm https://hermes-agent.nousresearch.com/install.ps1)`; then run `hermes model`
- [Devin CLI](https://docs.devin.ai/cli) - macOS/Linux: `curl -fsSL https://cli.devin.ai/install.sh | bash` (or `brew install --cask devin-cli`); Windows PowerShell: `irm https://static.devin.ai/cli/setup.ps1 | iex`; then run `devin auth login` (MonoCode reuses that login)

One provider is enough. MonoCode probes for each CLI at startup and disables the ones it can’t find, with a hint about how to install them, so a missing Codex doesn’t stop you from working on anything else.

Once a provider is installed and signed in, open a project folder in MonoCode, choose that agent, and send a message. For sessions on another machine, install and authenticate the providers on the host as described in [remote access](remote-access.md).

To run MonoCode from a checkout, see [building from source](building.md). Return to the [README](../README.md) for desktop downloads.

## Accounts, routers, and MCP

Claude Code and Codex can each have more than one account. A project folder remembers which account its new chats use. Pick it from the project menu, or in Settings → Providers with that folder selected in the scope menu. A folder with no choice uses the global account, then the CLI's own login.

A subscription account is a separate sign-in. Its files live in an app-data directory. New chats set `CLAUDE_CONFIG_DIR` (and `CLAUDE_SECURESTORAGE_CONFIG_DIR`) or `CODEX_HOME` to that directory.

A router account is the same kind of directory plus a base URL and an API key. The key is stored in the OS keychain, not in app settings. Claude chats set `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, and `ANTHROPIC_API_KEY` to that key. Codex chats write a `monocode_router` provider into that profile's `config.toml` (`env_key = "OPENAI_API_KEY"`, `wire_api = "responses"`) and set `OPENAI_API_KEY` from the keychain. Paste the base URL the router documents for that CLI. Codex expects an OpenAI Responses endpoint.

### MCP

User and local MCP servers are stored inside the profile directory: Claude in `CLAUDE_CONFIG_DIR/.claude.json`, Codex in `CODEX_HOME/config.toml`. A Linear server saved in the work profile is loaded when a chat runs on that profile. Project files (`.mcp.json`, and `.codex/config.toml` inside the repo) are shared by every account. Router environment variables do not replace those files.

The Settings MCP page edits the default `~/.claude` and `~/.codex` profiles. To attach a connector to a named profile, add it with that profile's CLI (`CLAUDE_CONFIG_DIR` or `CODEX_HOME` pointed at the profile directory) or from a chat that is already running on that account.

### Cursor

The Cursor CLI can move `cli-config.json` with `CURSOR_CONFIG_DIR`. On macOS the login itself is one Keychain item (`cursor-access-token` and `cursor-refresh-token`, account `cursor-user`). `AGENT_CLI_CREDENTIAL_STORE=file` still writes a single `~/.cursor/auth.json`, not one file per profile. Several Cursor subscriptions therefore cannot be pinned per folder. ChatGPT and Codex subscriptions use the Codex accounts above.
