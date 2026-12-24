# Configuration

Every host setting can be passed as an environment variable with the `PLURAL_` prefix. The model and the API key are normally set in the app (Settings → AI provider) or with `plural agent`: the choice is kept in `tui.json` and the key in `credentials.json`, readable only by you, both in the data directory. Environment variables still work and are used when nothing is chosen there.

## Settings

| Variable | Default | Description |
|---|---|---|
| `PLURAL_PRESET` | none | A provider from the catalog, for example `nvidia`, `groq`, `deepseek`, `openrouter` or `ollama`. It sets the provider, endpoint and default model, and reads the key from the preset's own variable (`NVIDIA_API_KEY`, `GROQ_API_KEY`, …) or `PLURAL_API_KEY`, never another vendor's key. The list is in `src/plural/agent/providers/catalog.py` |
| `PLURAL_PROVIDER` | by key | `fake`, `anthropic`, `claude_code` or `openai`. When unset it follows `ANTHROPIC_API_KEY`, then `OPENAI_API_KEY` or `PLURAL_BASE_URL` with `PLURAL_MODEL`, and falls back to the demo agent. `plural run` then uses the agent set up on this computer instead, and fails when there is none |
| `PLURAL_MODEL` | `claude-opus-5-6` for Anthropic API keys; `claude-sonnet-5-6` for Claude Code | Model id, required for `openai` |
| `PLURAL_API_KEY` | `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` | Provider API key |
| `PLURAL_BASE_URL` | provider default | Custom endpoint, for example a local server |
| `PLURAL_EFFORT` | provider default | `low`, `medium`, `high`, `xhigh` or `max`. Leave it unset for OpenAI's `gpt-5.4` and later: over Chat Completions they call tools only with no effort set |
| `PLURAL_MAX_OUTPUT_TOKENS` | provider default | Output token cap per model response |
| `PLURAL_PROMPT_MODE` | `open` | `open` or `review`. A resumed room keeps its last mode when unset |
| `PLURAL_WORKSPACE` | current directory | Directory the agent works in |
| `PLURAL_DATA_DIR` | `~/.plural` | Event logs, host key, attachments, client preferences |
| `PLURAL_BIND_HOST` | `127.0.0.1` | Address a `--local` room listens on |
| `PLURAL_PORT` | `7777` | Port a `--local` room listens on |
| `PLURAL_RELAY_URL` | `wss://relay.plrl.host` | For development and tests only: a relay on this computer (`localhost`, `*.localhost`, `*.localtest.me`) to use instead of ours; any other is refused. `--local` keeps a room off any relay |
| `PLURAL_ADMISSION` | `approve` | `approve`: the host lets in everyone who uses the room link; `open`: anyone with it goes in at once |
| `PLURAL_JOIN_TIMEOUT_S` | `120` | Seconds before an unanswered request to join lapses |
| `PLURAL_MAX_PENDING_JOINS` | `5` | People who may wait to be let in at once |
| `PLURAL_MAX_PARTICIPANTS` | `20` | People in the room at once |
| `PLURAL_FIRST_TOKEN_TIMEOUT_S` | `120` | Seconds to wait for the model's first output before the run fails |
| `PLURAL_IDLE_TIMEOUT_S` | `60` | Seconds of silence mid-response before the run fails |
| `PLURAL_CONTEXT_WINDOW` | from the model | Model context size in tokens. Without it the host uses what the provider says: Anthropic, Claude Code and Codex, and every OpenAI-compatible server whose `GET /models` has it (OpenRouter, DeepSeek, Kimi, Mistral, Groq, vLLM). For the rest it looks the model up at models.dev (`PLURAL_MODEL_REGISTRY`). When nobody knows, it assumes `128000`, and the app says so. Set it to the real window for local models |
| `PLURAL_MODEL_REGISTRY` | `true` | Read the public list of models at `https://models.dev/api.json`: how much each takes in, and which came out since this version of Plural, to offer them. It is read when the providers are shown and the saved copy (`models.json` in the data directory) is over six hours old, or when a model is missing from it. The request is the same for everyone and carries nothing about you; `false` turns it off |
| `PLURAL_NAME_SESSIONS` | `true` | Ask the model, once, for a short name of a session after its first prompt: the fast model when there is one, else the session's own. `false` leaves the first prompt as the title |
| `PLURAL_COMPACT_RESERVE` | `16384` | Tokens left for the reply: the conversation is summarized once it comes this close to the window, or reaches half of a window smaller than twice this |
| `PLURAL_COMPACT_AT` | `400000` | Tokens at which the conversation is summarized even when the model's window holds more, at least 100000; a smaller window is summarized at its own limit |
| `PLURAL_IDLE_COMPACT_AT` | `200000` | Tokens from which a quiet room's conversation is summarized shortly before the model's prompt cache lapses, so whoever comes back does not write it all to the cache again; only for a cache that lasts at least half an hour (Claude Code); `0` turns it off |
| `PLURAL_COMPACT_KEEP` | `48000` | Tokens of the newest conversation a compaction keeps as they are, at most half of the size it compacts at; the rest is summarized |
| `PLURAL_DUMP_REQUESTS` | `false` | Save every request sent to the model as JSON in `~/.plural/logs/requests/<room>/`, images left out. For reading back what the agent saw; the files hold the whole conversation, so they stay on the host's machine |
| `PLURAL_FAST_MODEL` | picked from your credentials | The cheaper model for work that does not need the main one, today the conversation summary. By default `claude-haiku-5-5` with an Anthropic API key (not with another service that speaks its API), `gpt-5.4-mini` with OpenAI, `gemini-3.8-flash` with Gemini, and with Claude Code or Codex whichever of `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` is set. None when the main model is already a small one or nothing cheaper is reachable; then the main model does it. A summary the fast model fails at is retried on the main one |
| `PLURAL_FAST_PROVIDER` | the main provider | Provider for `PLURAL_FAST_MODEL`, for example `openai` to run it on `OPENAI_API_KEY` while the main model is Claude. It shares `PLURAL_BASE_URL` with the main model |
| `PLURAL_APPROVAL_TIMEOUT_S` | `120` | Seconds before an approval expires |
| `PLURAL_REJECTION_LIMIT` | `2` | Rejections of one kind of action per run before the agent stops asking the host |
| `PLURAL_PINNED_TOOLS` | none | Comma-separated tools or groups the agent always sees, for example `browser,board`. Other tools besides read, grep, glob, ls, edit, write, bash and skill are loaded on demand with `tool_search`. A group is an MCP server's name or the word a tool's name starts with |
| `PLURAL_GUEST_RUN_TOKENS` | none | Token budget for a run that includes a guest's prompt. Input, cache writes and output count; cache reads do not. The run ends after the turn that reaches it |
| `PLURAL_TOKEN_TTL_S` | `86400` | Capability token lifetime, at most 24 hours |
| `PLURAL_INVITE_TTL_S` | `3600` | Invite link lifetime |
| `PLURAL_MAX_IMAGE_BYTES` | `3750000` | Largest image a participant may attach (PNG, JPEG, GIF or WebP), at most `3750000`, which is Anthropic's 5 MB once in base64. The desktop and web apps shrink a bigger picture to fit. Claude Code and Codex CLI receive them too; an OpenAI-compatible model without vision does not see them, and the room is told |
| `PLURAL_MAX_DOCUMENT_BYTES` | `20000000` | Largest PDF a participant may attach, at most `24000000`. Claude models (API, Claude Code) read it as it is; any other model is told only that one was attached, and so is the room |
| `PLURAL_MAX_ATTACHMENT_BYTES` | `10000000` | Largest text file a participant may attach: any UTF-8 (or UTF-16, or single-byte) text, whatever its extension. Files that look like secrets (`.env`, keys) are refused; templates such as `.env.example` are not. Other binary files (zip, docx, video) are refused with a note of what is supported |
| `PLURAL_MAX_INLINE_TEXT_BYTES` | `256000` | How much of each text attachment goes into the prompt; a longer file is cut there, with a note saying so |
| `PLURAL_TYPING_TTL_S` | `6` | Seconds after which a typing indicator lapses without a refresh |
| `PLURAL_WEB_SEARCH` | `true` | Give the agent `web_search`: Pydantic AI's `WebSearchTool`, run by the session provider's own search engine. Works with an Anthropic or OpenAI API key; there is no search with Claude Code, Codex CLI or a custom `PLURAL_BASE_URL`. Each search waits for approval like other tools |
| `PLURAL_WEB_SEARCH_MODEL` | session model | Model that runs the search, written as `provider:model` like Pydantic AI, for example `anthropic:claude-haiku-4-5` to search cheaply. It applies only while the session uses that provider |
| `PLURAL_WEB_SEARCH_CONTEXT_SIZE` | `medium` | `low`, `medium` or `high`: how much page text the search reads (OpenAI) |
| `PLURAL_WEB_SEARCH_MAX_USES` | `5` | Searches per `web_search` call (Anthropic) |
| `PLURAL_WEB_SEARCH_ALLOWED_DOMAINS` / `PLURAL_WEB_SEARCH_BLOCKED_DOMAINS` | none | JSON lists such as `["docs.python.org"]`; only one of the two at a time on Anthropic |
| `PLURAL_WEB_SEARCH_CITY` / `_REGION` / `_COUNTRY` / `_TIMEZONE` | none | Location the results are localized for, for example `Almaty`, `KZ`, `Asia/Almaty` |
| `PLURAL_BROWSER` | `launch` | The browser the agent drives through Playwright MCP. `launch` opens a Chrome window of its own on first use; its profile lives in `~/.plural/browser`, so a login there is kept. A CDP endpoint attaches instead: `chrome` is the host's running Chrome once remote debugging is on in `chrome://inspect`. `off` turns the browser off |
| `PLURAL_DIAGNOSTICS` | `true` | On a Mac, tell the agent of the errors its edit brought, see [Problems named right after an edit](usage.md#problems-named-right-after-an-edit). `false` turns it off |

## Models

Two adapters cover most models. `anthropic` uses the official Anthropic SDK. `openai` speaks the OpenAI Chat Completions format, which also covers OpenRouter, Groq, Gemini, DeepSeek and local servers such as Ollama.

For a direct Claude Code session, install the official `claude` CLI, run `claude auth login`, then choose Claude Code in the app (Settings → AI provider) or run `plural agent use claude_code`. Plural invokes `claude -p` with the selected model. Claude Code's own tools are disabled so tool requests still run through Plural's host approval flow. `PLURAL_PROVIDER=claude_code` also selects it for a standalone host.

The list of Claude model IDs is a catalog, not proof of access: `plural agent test` checks that the model answers. The choice for each provider is remembered in `tui.json`.

```bash
ANTHROPIC_API_KEY=sk-ant-… plural host

PLURAL_PROVIDER=claude_code PLURAL_MODEL=claude-sonnet-5-6 plural host

PLURAL_PROVIDER=openai PLURAL_MODEL=gpt-5.4 OPENAI_API_KEY=sk-… plural host

PLURAL_MODEL=qwen3:4b PLURAL_BASE_URL=http://127.0.0.1:11434/v1 PLURAL_CONTEXT_WINDOW=4096 plural host
# NVIDIA NIM from the catalog
PLURAL_PRESET=nvidia NVIDIA_API_KEY=nvapi-… plural host
```

Without any of these `plural host` runs a scripted demo agent: any text lists the workspace, and `$ cmd` asks to run `cmd` through `bash`.

> [!NOTE]
> Local servers truncate silently when a prompt is longer than their window, and Ollama defaults to 4096 tokens. Start the server with a larger window (`OLLAMA_CONTEXT_LENGTH`) and set `PLURAL_CONTEXT_WINDOW` to the same value so compaction starts in time.

> [!NOTE]
> To use a Claude subscription, choose Claude Code: Plural runs the official `claude` CLI with its own sign-in and never handles a Claude login itself. Plural had a Claude OAuth provider until 0.4.10; a choice of it is forgotten on update and the agent goes back to the demo until you pick one.

## Relay

A relay lets people connect over the internet without opening a port on the host. It only routes frames: it never decides permissions and never stores content. Every room goes through the Plural relay at `wss://relay.plrl.host`, or stays on this computer with `--local`.

The relay server is in this repository. We run it from `deploy/relay.Dockerfile`; to run one for development:

```bash
plural relay --bind 127.0.0.1 --port 8787
```

The relay takes its port from `PORT` and its address from `PLURAL_RELAY_BIND` when no option is given.
