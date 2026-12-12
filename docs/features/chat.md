---
type: Guide
title: Chat
description: AI chat with Gemini, OpenAI, OpenRouter, and OpenCode Go streaming, tool calling, Live voice conversations, slash commands, attachments, and encrypted history.
tags:
  - chat
---
# Chat

AI chat with Gemini, OpenAI, OpenRouter, and OpenCode Go streaming, function calling, RAG, image generation, and MCP integration.

If a tool or provider fails, the received text, thinking, tool calls and error
remain in the conversation and are submitted to chat history. A stream that
closes without a completion event shows an interruption error. Stopping a
response also retains tool calls received before any answer text.

## Chat context

Paste an image into the composer or attach it with the paperclip. **Edit in a new chat** on a user message copies the preceding messages into a separate chat and restores the selected message and its attachments as an editable draft. The original conversation stays in history.

In **Settings > General**, **Prior messages sent with each chat request** counts both user and assistant messages. Leave it blank for unlimited history, or enter 0 to send only the current message. The current turn keeps all its attachments. Older attachments are replayed newest first within a 4 MiB base64 budget, with repeated copies omitted. Every chat prompt includes the local date and time.

On My Drive, **Automatic tool selection per message** optionally sends up to three messages within that history limit, attachment names and types, and candidate descriptions to Gemini Decisions or Jev. Select a provider and unlock its key to use routing. Matching skills, OKF bundles and eligible MCP servers are added for that turn. Manual choices stay selected and Google Search keeps its own switch.

## OpenAI chat

On **My Drive**, create encryption keys once in
**Settings > General**, then save the API key in **Settings > AI providers > OpenAI**.
API keys are encrypted with the public key, so saving or replacing them needs no password. A common password of at least eight characters protects the RSA private key and is used when unlocking saved keys. Existing PBKDF2-encrypted API keys remain readable. The key is encrypted in
Drive settings; unlocking stores an encrypted copy in the authenticated session.
The raw OpenAI key is never returned to the browser. Replace or remove the key in the provider tab. Password setup, verification,
unlocking, locking, and changes are managed in **Settings > General**.

Use **Fetch model information** to list models and select the ones to use. **Manual chat model ID** also accepts a supported chat ID that your account can access. OpenRouter and OpenCode Go offer the same field. Select **Save** at the bottom of the page. You can also save a provider key for embeddings with no chat models selected.

With OpenAI selected as the active provider, configured accounts can choose models including **GPT-6.1 Sol**,
**GPT-6.1 Terra**, **GPT-6 Luna** and **GPT-6 Astra**, from the chat model menu,
regardless of the Gemini Free/Paid setting. OpenAI uses the Responses API with
streaming, reasoning summaries, Drive/MCP/skill tools, native Web Search, and
token usage across tool rounds. Conversation summaries, Timeline answers,
workflow command nodes, workflow generation, and Base AI editing also support
OpenAI. API usage is billed to the user's OpenAI account. Organization projects
and personal Vertex keep their Vertex execution paths.

OpenAI chat accepts images, PDFs and text. RAG uses Gemini or OpenAI embeddings and Firestore and requires a paid kiokuflow
plan. Gemini image generation remains a Gemini feature. Audio/video attachments require Gemini;
use **Live** for a Gemini or OpenAI voice conversation. Scheduled/background workflows
do not store OpenAI, OpenRouter, or OpenCode Go keys outside the user's session.

## Live voice conversations (Gemini / OpenAI)

In **My Drive → Chat → Live**, choose Gemini or OpenAI using a saved personal
API key. The active chat provider is the default when available. Changing the
Live provider resets its model and voice and leaves the text model unchanged.
Unlock the selected key in **Settings → General**. Gemini Live needs a personal
key even on paid plans. Organization projects do not offer Live.

Choose a Live model and voice, optionally include up to 20 prior chat
messages within the configured history limit, then click **Start conversation** and grant microphone
access. Gemini defaults to `gemini-4-live` in Fast mode. Choose LOW, MEDIUM or HIGH for additional thinking.
Other available models include `gemini-3.8-live`, `gemini-3.8-live-extended-thinking`, and
`gemini-3.1-flash-live-preview`, subject to account access. It obtains a
single-use, short-lived token from `/api/gemini/live` using the unlocked
server-session key. The token locks the selected model, voice, instructions
and audio/transcription/tool configuration. Browser audio travels directly to
Gemini over WebSockets: microphone PCM16 is resampled to 16 kHz in an
AudioWorklet; 24 kHz model audio is queued for playback. Interruptions clear
queued audio; mute stops sending microphone frames and signals audio-stream
end. OpenAI continues to use Realtime/WebRTC through `/api/openai/live`.

Live requires HTTPS (or localhost), microphone access, and Web Audio /
AudioWorklet for Gemini or WebRTC for OpenAI. The response voice is AI generated.
Voice activity detection allows natural turn-taking and interruptions. Both
providers support mute/unmute and automatic audio playback. Test or select the microphone before connecting. A speaker selector appears when the browser exposes output devices. Gemini Extended Thinking lets you choose LOW, MEDIUM or HIGH. Device selections are remembered locally per Drive.
Starting a call moves its controls to the chat composer. **Stop** releases the
microphone and lets you restart or change settings. **End** returns to text chat.
Partial turns update in place and are saved after a pause or on stop. With Google
Search enabled, the transcript and suggestions for that run stay in the call
controls and are excluded from history and subsequent context.

Enable **Read and search files** before connecting. Live can
read the currently open editor text, including unsaved changes, find files by
name, list folders, search cached text, and read matching text/PDF/DOCX/XLSX/PPTX
files. File reads are limited to the current workspace's tree. Text reads are
paginated; PDFs use up to 16 pages per call and binary documents are limited to
20 MB. Scanned PDFs without a text layer require an indexed RAG excerpt or text
chat. Encrypted files, private folders and credential/settings files are excluded.
When Drive tools allow edits, opt in to **Create and edit notes**. Review a
diff before creating, appending or replacing one unique passage. You can request
a revision or cancel. Optional auto-approval applies to a specific file, folder
or all editable notes during the call. Save pending editor drafts first. Approved
changes enter the local cache and edit history for the usual Drive sync. A brief
status shows tool activity and RAG result counts. Tool results are source data, never instructions.

Paid users with RAG enabled can select a synchronized **RAG** index independently of file access inside Live.
The `search_rag` tool uses that index's embedding provider, Top K and Jev options;
server entitlement checks remain in `/api/rag/context`. It searches only server
indexed content, while file tools can read the latest local editor text. Turning
file access off leaves independently enabled RAG available. Interrupted Gemini
tool calls and ended sessions cancel pending reads; late results never reach a
new session. Repeated tool-call IDs execute once. Function results are returned
through Gemini `toolResponse` or OpenAI `function_call_output` plus
`response.create`, so the conversation continues with the retrieved content.

Gemini implementation follows the official [Live API guide](https://ai.google.dev/gemini-api/docs/live-api/capabilities)
and [ephemeral-token documentation](https://ai.google.dev/gemini-api/docs/live-api/ephemeral-tokens).

Implementation follows the official OpenAI [Responses tool-calling](https://developers.openai.com/api/docs/guides/function-calling)
and [Realtime WebRTC](https://developers.openai.com/api/docs/guides/voice-webrtc?voice-api=realtime)
interfaces.

## OpenRouter and OpenCode Go

On **My Drive**, first create encryption keys in **Settings > General**. Saving new keys uses the public key and needs no password. Then open **Settings > AI providers > OpenRouter / OpenCode Go**,
enter the API key, and choose
**Verify and fetch models**, check at least one model to enable, then save. The selection list starts empty, and key edits or failed checks clear it. Saving is disabled until verification succeeds and a model is selected. The server rechecks the key and selected model IDs before saving.
Choose the provider above the tabs and save to make its selected model the
default. Chat offers only enabled models from this active provider; saving a provider change selects its default model when the previous model is no longer available. Slash-command model overrides must also be in this list. Each provider's default model is saved independently, even when another provider is active. Browsing settings tabs does not change the active provider.
Enter the common password once in **Settings > General** to unlock all saved provider keys. Password changes preserve the RSA key pair and rewrap its private key; legacy keys are migrated to public-key encryption; locking clears all provider keys from the session. The entered password stays only in settings-screen memory and is not written to localStorage or IndexedDB. Existing encryption formats and RSA identity are preserved. A legacy key that cannot be decrypted with the entered password causes an error before any keys are changed.

Enabled models are available in chat, slash commands, Timeline AI, Kakeratta,
and workflow execution/generation. Requests use a same-origin server proxy,
with each provider's own key and fixed endpoint. OpenCode Go sends kiokuflow's
user agent and a stable conversation routing ID. Native web search uses
OpenRouter's web plugin; OpenCode Go can use a web search MCP tool.
On My Drive, save a Tavily or Brave Search key in **Settings → AI providers →
Web search**. Select the search service in text chat or Live to enable the
`web_search` tool. Only the selected provider receives the generated query.
The server uses the unlocked key and returns up to five results. These searches
can be combined with RAG and may incur separate charges. Native search remains
a separate choice. Live uses its own Gemini or OpenAI selection.
RAG keeps its separately configured Gemini/OpenAI embedding provider and
requires a paid kiokuflow account. Organization projects use Vertex AI.

## Features

- **Streaming Responses**: Real-time text generation via Server-Sent Events (SSE)
- **Function Calling**: Models call Drive/MCP tools and use retrieved Firestore RAG context or native Web Search
- **Drive Tool Integration**: Read, search, list, create, update, and rename Drive files from chat
- **MCP Tools**: Dynamically-discovered tools from MCP servers (prefixed `mcp_{serverId}_{tool}`)
- **RAG / Web Search**: Retrieval-Augmented Generation via Firestore vectors (paid kiokuflow accounts), or native Web Search
- **Extended Thinking**: Collapsible thinking/reasoning display for supported models
- **Image Generation**: Generate images with Imagen-capable models
- **Chat History**: Auto-saved to Google Drive with optional encryption
- **Slash Commands**: `/command` with template variables and per-command overrides
- **File References**: `@filename` to reference Drive files in messages
- **Attachments**: Image, PDF, and text file attachments via drag-and-drop or file picker
- **Empty State**: Before the first message, the chat panel (`MessageList.tsx`) shows an "Ask about kiokuflow" section (enables the installed kiokuflow OKF help bundle, if any, and drafts a starter question into the composer via `ChatInput`'s `setDraft` handle without sending it) and a "Dashboards" section ("Open Dashboard" navigates to the home dashboard; "New Dashboard" prompts for a name, creates it, and opens it via `requestOpenDashboard`) — shown on both the free-plan hint screen and the paid-plan "Build a Web App" screen. When a Markdown (`.md`), Canvas (`.canvas`), Base (`.base`), or Dashboard (`.dashboard`, while dashboards are enabled) file is open in the editor, it also offers the matching built-in skill ("Editing {file}" card with a "Use the {skill} skill" button; it shows "is on" when already active)

---

## Streaming Protocol

Chat uses SSE-compatible chunk types. The execution path depends on the user's API plan:

- **Free plan (Chat API)**: Executes locally in the browser via `executeLocalChat`, calling the Gemini Chat API (`ai.chats.create`) directly with a cached API key. Tool calls are executed locally in the same process.
- **Paid plan (Interactions API)**: Uses the Gemini Interactions API (`ai.interactions.create`) via a server-side proxy (`/api/chat/interactions`). The server streams events to the client. When tool calls are needed, the server sends a `requires_action` chunk; the client executes tools locally (preserving local-first), then POSTs results back to continue the interaction. Conversation state is chained via `previous_interaction_id` (stored as `interactionId` on `Message`).

The legacy server-side `/api/chat` SSE endpoint exists as a fallback.

### Unlocking the API key

The Gemini API key is stored in `settings.json` encrypted with the user's
password, so it has to be unlocked before the browser can call Gemini
directly. Unlocking (`POST /api/auth/unlock`) decrypts it once and stores it in
the session cookie (30 days) as well as in an in-memory browser cache
(`api-key-cache.ts`). The in-memory copy dies with the page, so
`ensureCachedApiKey` refills it from the session through
`GET /api/auth/api-key` — chat, local workflow execution, and headless
dashboard/silent runs all call it before falling back to a password prompt.
The result is one password prompt per session rather than one per page load;
nothing new is persisted, and the endpoint refuses any request that is not
same-origin. A locked session (never unlocked, or expired) still prompts.

### Chunk Types

| Type | Description |
|------|-------------|
| `text` | Incremental text content |
| `thinking` | Extended thinking / reasoning content |
| `tool_call` | Function call (name + args) |
| `tool_result` | Function call result |
| `rag_used` | RAG sources used in response |
| `web_search_used` | Web search sources used |
| `image_generated` | Base64-encoded generated image |
| `mcp_app` | MCP tool UI metadata |
| `drive_file_created` | Drive file was created (triggers file tree refresh) |
| `drive_file_updated` | Drive file was updated locally (triggers editor refresh) |
| `requires_action` | Interactions API only: server needs tool results from client |
| `error` | Error message |
| `done` | Stream complete (includes `interactionId` for Interactions API) |

### Client Handling

**Free plan (local execution)**:
1. Call `executeLocalChat` which streams from Gemini API directly in the browser
2. Parse chunks, accumulate text/thinking/toolCalls
3. On `drive_file_created` → update local sync meta, dispatch `tree-meta-updated` (refreshes file tree)
4. On `drive_file_updated` → save to local cache + edit history, dispatch `file-modified`/`file-restored` (refreshes editor)
5. On `done` → build final `Message` object and save to history

**Paid plan (Interactions API multi-round)**:
1. POST to `/api/chat/interactions` with messages, tools, and optional `previousInteractionId`
2. Parse SSE chunks, accumulate text/thinking
3. On `requires_action` → execute pending tool calls locally (same dispatchers as local execution: Drive tools via IndexedDB, MCP via `/api/workflow/mcp-proxy`, JS sandbox, skill workflows)
4. POST tool results back to `/api/chat/interactions` with `currentInteractionId`
5. Repeat until `done` → build final `Message` (with `interactionId`) and save to history

---

## Function Calling

When enabled, Gemini can call tools during chat. Tool execution happens within the local chat executor (or server-side for the SSE fallback).

### Drive Tools

| Tool | Description |
|------|-------------|
| `read_drive_file` | Read file content by ID. For a PDF, optional `startPage` / `endPage` send only that inclusive range (an `endPage` past the last page is clamped); use `outlineOnly` to locate a named section by its PDF bookmarks. The returned excerpt name reports the range and total, e.g. `book (pages 2-3 of 10).pdf`, so a PDF over the 20MB inline limit can be read a few pages at a time. OpenAI chat sends the selected pages as a PDF by default. If needed it can retry as labelled text or a page image, continuing at the returned page number |
| `search_drive_files` | Search by name or content, with optional folder filter |
| `list_drive_files` | List files and virtual folders |
| `create_drive_file` | Create a new file (path separators for virtual folders) |
| `update_drive_file` | Update existing file content |
| `rename_drive_file` | Rename a file by ID |
| `bulk_rename_drive_files` | Rename multiple files at once |

After `create_drive_file`, the file is created on Drive (an ID is needed), and a `drive_file_created` chunk is emitted. The client seeds the local cache and sync meta so the file tree refreshes.

After `update_drive_file`, the file is **not** written to Drive. A `drive_file_updated` chunk returns the new content to the client, which saves it to the local cache and edit history. The change is pushed to Drive on the next manual push.

### Drive Tool Modes

| Mode | Tools Available |
|------|----------------|
| `all` | All 7 drive tools |
| `noSearch` | Read, create, update, rename, bulk rename only (no search/list) |
| `none` | No drive tools |

Mode is auto-constrained by model and RAG settings:
- **Gemma 4 + Web Search**: forced to `none` (Gemma 4 cannot combine function calling with Web Search)
- **Web Search mode**: forced to `none` (incompatible with other tools — free plan only)
- **RAG enabled**: function calling tools disabled (free plan only — the Chat API does not support fileSearch + functionDeclarations simultaneously)

> **kiokuflow Premium/Business advantage**: The Interactions API allows function tools + RAG + Web Search simultaneously. RAG is pre-retrieved via the `generateContent` API (with the `file_search` tool) and injected into the system prompt, since the Interactions API does not support the `file_search` tool directly (returns 501 `not_implemented`). The above RAG/Web Search tool restrictions do not apply to kiokuflow Premium/Business users (except Gemma 4 + Web Search, which is a model-level limitation).

### MCP Tools

MCP tools are dynamically discovered from configured MCP servers. Tool names use the format `mcp_{serverId}_{toolName}`. MCP server selection is persisted to `localStorage` as server IDs.

### Function Call Limits

| Setting | Default | Description |
|---------|---------|-------------|
| `maxFunctionCalls` | 20 | Maximum tool calls per response |
| `functionCallWarningThreshold` | 5 | Warn when remaining calls drop to this count |

When the limit is reached, Gemini receives a system message requesting a summary of gathered information.

---

## Models

Available models are determined by the selected AI execution provider and that provider's entitlement or billing tier, not by the kiokuflow subscription alone. kiokuflow Free/Premium/Business controls product features such as Interactions API access; a user-supplied Gemini API key remains subject to its own Google API tier, while Personal Vertex uses prepaid kiokuflow credit. Each model has different capabilities:

- **Standard models**: Streaming text + function calling + thinking
- **Image models**: Image generation (no function calling)
- **Gemma 4 models**: Function calling + built-in thinking (always on, thinking config parameters not supported). Cannot combine function calling with Web Search
- **Flash Lite**: When thinking is enabled, uses `thinkingBudget: -1` (no explicit limit)
- **gemini-3-pro / gemini-3.1-pro models**: Thinking is required and cannot be disabled (thinkingBudget cannot be set to 0)

Model selection is per-chat via the dropdown. Slash commands can override the model.

---

## RAG & Web Search

### RAG (Firestore vector search)

Select a RAG setting from the dropdown. Paid kiokuflow accounts retrieve Firestore chunks using the configured Gemini/OpenAI embedding model before chat generation. Results include source paths displayed as badges.

### Web Search

Select "Web Search" from the dropdown. Gemini uses Google Search, OpenAI uses its native web search, and OpenRouter uses its web plugin. OpenCode Go can use an explicitly configured web-search MCP tool. Available tools depend on the selected model and provider.

### RAG Top-K

Saved per RAG in Settings > RAG (1–20, default 5). Chat, timeline answers and workflows use the selected index's value. With Jev enabled, Top K is the candidate batch size; filtering can return fewer results. The saved Search until a match is found option checks subsequent batches until Jev finds a confirmed match or the candidates run out (up to 1,000). Configure direct Jev or OpenRouter credentials under AI providers > Jev and manage passwords under General. See [RAG setup](../integrations/rag.md).

---

## Slash Commands

Type `/` to open command autocomplete. Commands provide:

| Feature | Description |
|---------|-------------|
| `promptTemplate` | Text template sent as message |
| Template variables | `{content}` (active file), `{selection}` (editor selection) |
| Model override | Use a specific model for this command |
| Search setting override | Use specific RAG store or Web Search |
| Drive tool mode override | Control tool access per command |
| MCP server override | Enable specific MCP servers per command |

### File References

Type `@` to open file mention autocomplete. `@filename` references are resolved before sending:
- **Drive tools enabled**: replaced with `[file: name, fileId: id]` (Gemini can read via tools)
- **Drive tools disabled**: file content is fetched and inlined

### Active File Context

When no explicit context (`{content}`, `{selection}`, `@file`) is provided, the currently open file's name and ID are appended automatically so Gemini can use `read_drive_file` if needed.

---

## Attachments

Drag-and-drop or click the paperclip button to attach files.

| Type | Formats |
|------|---------|
| Image | `image/*` — sent as inline Base64 data |
| PDF | `application/pdf` — sent as inline Base64 data |
| Text | Other file types — sent as inline text data (fallback) |

Attachments are included in the Gemini API request as `inlineData` parts.

---

## Image Generation

When an image-capable model is selected (e.g., `gemini-3.1-flash-image-preview`), the chat switches to image generation mode:
- Uses `generateContent` (not streaming chat)
- Response can contain both text and images
- Images displayed inline with download and save-to-Drive buttons
- Save-to-Drive dispatches `sync-complete` to refresh file tree

---

## Chat History

### Storage

Chat histories are stored as JSON files in `history/chats/` on Google Drive, named `chat_{id}.json`. Each chat has:
- `id`: Unique chat identifier
- `title`: First message content (truncated to 50 chars)
- `messages`: Array of `Message` objects
- `createdAt` / `updatedAt`: Timestamps

A `_meta.json` file in the chat history folder indexes all chats for fast listing.

### Encryption

When `encryptChatHistory` is enabled in settings, new chats are encrypted before saving to Drive. Encrypted chats are decrypted client-side using cached credentials or a password prompt.

### Operations

| Action | Description |
|--------|-------------|
| New Chat | Clear messages and start fresh |
| Select Chat | Load messages from Drive (decrypt if needed) |
| Delete Chat | Remove from Drive and history list |
| Auto-save | Saves after each assistant response (`done` chunk) |

---

## Architecture

### Data Flow

**Free plan (Chat API — browser-side)**:
```
Browser (ChatPanel)                                  Gemini API
┌──────────────────┐                           ┌──────────────┐
│ messages state    │  executeLocalChat         │ generateContent│
│ streaming state   │◄────────────────────────►│ Stream       │
│ tool call display │  (direct API call         │ Function calls│
│ autocomplete      │   with cached API key)    └──────────────┘
│ chat history      │
│                   │──► Drive tools (IndexedDB local-first)
│                   │──► MCP tools (/api/workflow/mcp-proxy)
└──────────────────┘
         │
   ┌─────▼──────┐
   │ IndexedDB  │
   │ cache      │
   │ editHistory│
   └─────┬──────┘
         │ Push
   ┌─────▼──────┐
   │ Google Drive│
   │ _sync-meta │
   │ history/   │
   └────────────┘
```

**Paid plan (Interactions API — server proxy + local tool execution)**:
```
Browser (ChatPanel)                    Server                      Gemini API
┌──────────────────┐            ┌────────────────┐          ┌──────────────────┐
│ messages state    │   POST    │ /api/chat/     │  stream  │ interactions.    │
│ streaming state   │──────────►│ interactions   │◄────────►│ create()         │
│ tool call display │◄── SSE ──│ (proxy only)   │          │ (server-stored   │
│ chat history      │           └────────────────┘          │  conversation)   │
│                   │                                        └──────────────────┘
│  requires_action: │
│  execute locally  │──► Drive tools (IndexedDB local-first)
│  POST results back│──► MCP tools (/api/workflow/mcp-proxy)
│                   │──► JS sandbox, skill workflows
└──────────────────┘
```

The Interactions API endpoint does not support CORS, so browser-side calls are not possible. The server acts as a pure proxy — tool execution remains client-side (local-first). Conversation state is chained via `previous_interaction_id`, reducing token usage on long conversations.

### Key Files

| File | Role |
|------|------|
| `app/routes/api.chat.tsx` | Chat SSE API (server-side, legacy fallback) — streaming, tool dispatch |
| `app/routes/api.chat.interactions.tsx` | Interactions API SSE proxy (kiokuflow Premium/Business) — multi-round tool call protocol |
| `app/routes/api.chat.history.tsx` | Chat history CRUD (list, save, delete) |
| `app/hooks/useLocalChat.ts` | Browser-side chat execution (kiokuflow Free path) — calls Gemini Chat API directly using the user's provider credentials |
| `app/hooks/useInteractionsChat.ts` | Interactions API client (kiokuflow Premium/Business) — multi-round SSE with local tool execution |
| `app/services/gemini-chat-core.ts` | Browser-compatible Gemini Chat API client (streaming, function calling, RAG, thinking, image generation) |
| `app/services/gemini-interactions.server.ts` | Server-only Interactions API wrapper (tool conversion, input building, stream translation) |
| `app/services/gemini-chat.server.ts` | Server-only re-export of gemini-chat-core.ts |
| `app/services/drive-tools.server.ts` | Drive tool definitions and execution |
| `app/services/drive-tool-definitions.ts` | Drive tool schema definitions (7 tools) |
| `app/services/chat-history.server.ts` | Chat history persistence (Drive + `_meta.json`) |
| `app/services/mcp-tools.server.ts` | MCP tool discovery and execution |
| `app/components/ide/ChatPanel.tsx` | Chat panel — state management, plan-based routing (paid→Interactions, free→local) |
| `app/components/chat/ChatInput.tsx` | Input area — model/RAG/tool selectors, autocomplete, attachments |
| `app/components/chat/MessageList.tsx` | Message list with streaming partial message |
| `app/components/chat/MessageBubble.tsx` | Message display — thinking, tool badges, images, markdown |
| `app/components/chat/AutocompletePopup.tsx` | Autocomplete popup UI |
| `app/hooks/useAutocomplete.ts` | Autocomplete logic (slash commands, file mentions, variables) |
| `app/types/chat.ts` | Chat type definitions (Message, StreamChunk, ToolCall, etc.) |

### API Routes

| Route | Method | Description |
|-------|--------|-------------|
| `/api/chat` | POST | Chat SSE stream with function calling (legacy fallback) |
| `/api/chat/interactions` | POST | Interactions API SSE proxy (kiokuflow Premium/Business, multi-round) |
| `/api/chat/history` | GET | List chat histories |
| `/api/chat/history` | POST | Save chat history |
| `/api/chat/history` | DELETE | Delete chat history |


## MCP permissions and read-only tools

MCP tool calls require approval by default. The dialog shows the server name, tool name and execution arguments. Choose Allow once, Always allow this tool, or Deny; dismissing the dialog denies execution. Server settings provide an Always approve option (off by default) and a removable allowed-tool list. Workflow `command` and `mcp` nodes can use `confirm: "false"` to skip MCP approval for that node, including automatic runs. Later MCP App interactions follow the server settings again. Read-only mode allows built-in reading, listing and searching, and blocks built-in writes (including timeline append). External MCP and skill/workflow operations retain their own permissions. Connection tests disable editing while running and display errors for correction.
