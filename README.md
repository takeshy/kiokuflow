# kiokuflow

Open a PDF, EPUB, or Markdown note from your Drive, highlight a passage, and pin a memo to it. Highlights, memos, dashboards, chat history, and workflows are all plain files in *your* Drive — so the AI can read every one of them, and you can walk away with everything at any time. RAG stores searchable excerpts and embeddings on local disk when self-hosted, or in Firestore on the paid hosted service. Self-hostable.

**[Try kiokuflow at kiokuflow.net →](https://kiokuflow.net)** · [日本語版 README](./README_ja.md)

![kiokuflow](./public/images/cap.png)

## Why kiokuflow?

### Documents you read, with the notes you took

Open a PDF, EPUB, Markdown, text, or image file — in the main viewer or in a dashboard **File widget** — select a passage, right-click, and **Add to memo**. Every document gets its own memo timeline. Choose **Ask AI** from the same menu to quote the passage in your chat draft.

- **Quote-anchored highlights** — the quote is captured with its surrounding context and painted into the document via the CSS Custom Highlight API. Anchors are quote-first, so highlights survive document edits and EPUB reflow.
- **Jump both ways** — click a highlight to reach its memo; click the quote inside a memo to jump back to the exact passage.
- **A real timeline** — WYSIWYG or raw Markdown composer, pin/edit/delete, wiki links that open in the IDE, and a collapsible rail so highlights stay visible while you read.
- **Plain Markdown storage** — memos are ordinary files under `Dashboards/Memos/` in your Drive. Portable, searchable, syncable — and because they are just files, chat and RAG can use them too.

A built-in pdf.js viewer (selectable text, page navigation, zoom) and a client-side EPUB reader (font size, page width) make kiokuflow a comfortable place to actually read what you annotate.


### A dashboard assembled from your own files

The home screen is a drag-and-drop widget grid: file viewers with their memos, a memo list, Obsidian-style **Base** queries over a folder of notes, kanban boards that write status changes back into the source Markdown, a timeline microblog, an encrypted secret manager, live workflow output, and web embeds. Build several dashboards, pin one as home — each is saved as a `.dashboard` file in your Drive, editable as a rendered view or as raw YAML.

![Dashboard](./public/images/dashboard.png)

### AI that already has the context

Choose Gemini, OpenAI, OpenRouter, or OpenCode Go for streaming chat, with tools and attachments supported by the selected model. Gemini also supports image generation. Chat reaches straight into your files: read, search, create, and update. Add semantic search over your Drive with **RAG**, curated Markdown knowledge bases with **OKF bundles**, external tools over **MCP**, and reusable **Agent Skills** — then automate the whole thing with visual **workflows** that run in the browser and stream their output live.

![Visual Workflow Editor](./public/images/visual_workflow.png)

### Your data, your control

Personal chat history, workflows, settings and edit history live in a `kiokuflow/` folder in your own Google Drive. RAG adds a rebuildable search index: local JSON/Float32 files for standalone servers, or Firestore for the paid hosted service. Optional hybrid RSA + AES encryption protects sensitive files, and a standalone Python decryption script ships with the repo so you can always read your own data without kiokuflow.

kiokuflow is offline-first: files are cached in IndexedDB and load instantly, edits work with no connection, and Push/Pull syncs on your terms — with MD5 conflict detection, a diff-based resolution dialog, and recovery through Drive edit history or browser-local backups. The same `_sync-meta.json` format is spoken by the [Obsidian plugin](https://github.com/takeshy/obsidian-gemihub), so a vault and kiokuflow can share one Drive folder.

![Push/Pull Sync](./public/images/push_pull_en.png)

## Features

**Reading & annotation** — Per-document memo timelines on Markdown, PDF, EPUB, text, and image files, with quote-anchored two-way highlights, stored as plain Markdown · pdf.js PDF viewer · client-side EPUB reader · Memo List widget across every annotated document

**Dashboard** — Drag-and-drop grid with undo/redo, one-click column/row alignment, multiple dashboards and a pinned home · File, Memo List, Base (Obsidian `.base` queries as table/cards/list), Kanban (`.kanban` YAML, drag-to-restatus written back to Markdown), Secret Manager, Timeline, Workflow output (with auto-refresh), and Web widgets

**AI chat** — Gemini, OpenAI, OpenRouter, and OpenCode Go streaming chat with fetched model catalogues and multiple enabled models, plus model-dependent tools and attachments · Gemini / OpenAI Live voice conversations with voice selection, interruption, mute, saved transcripts, and file/RAG search · Gemini image generation · user-defined slash commands with `{content}` / `{selection}` / `@file` templates and per-command model and tool overrides · `/run @workflow.yaml` from chat

**Knowledge** — Local-disk RAG (or paid hosted Firestore RAG) using per-index Gemini/OpenAI embedding models, Top K, default-on BM25/vector hybrid search, and optional reranking (OFF / Jev / Gemini Decisions API) with search until a match is found · OKF knowledge bundles selectable per chat · MCP servers as tools (OAuth support, interactive MCP Apps) · Agent Skills, including one-click external skills from the catalog · plugins installed from GitHub or developed locally

**Search** — Switch between file-name/path and content tabs · words use keyword search over cached text; sentences use the synchronized server RAG index in local mode or on paid hosted plans · optionally expand results with fuzzy matching

**Editing** — WYSIWYG Markdown editor (wysimark-lite) · Obsidian-compatible JSON Canvas · unified-diff edit history for files and workflows · publish any document to a public URL · encrypted files, chat history, and workflow logs

**Wiki links** — Type `[[` to pick a note or drag files from the tree into raw Markdown to embed them. Use `[[Projects/Plan]]` to distinguish notes with the same name. Renaming or moving files in the tree updates unambiguous links in cached Markdown notes and records the changes in edit history. Preview supports nested notes up to three levels, Canvas diagrams and PDF pages such as `![[report.pdf#page=3]]`.

**Automation** — Visual workflow editor with 26 base node types (plus Sheets nodes on eligible paid plans), browser and server execution, YAML import/export, and live execution logs · AI workflow generation from natural language with streaming diff preview

Add an **AI Decision** (`decision`) node to evaluate text as true/false, a score, a choice, or a probability, or answer multiple questions in one request. It supports result variables and branch routing; batch answers continue to the next node and can be checked with `if`. Choose `gemini-decision-2`, Jev, or OpenRouter using the provider's configured, unlocked API key, independently of your chat/Vertex model. See the [decision node reference](./docs/workflows/workflow_nodes.md#decision) for YAML examples.

**Teams** — Organization projects on managed Cloud Storage and Vertex AI, with member roles, per-member AI budgets, and project-scoped dashboards and workflows

**Also** — Configurable keyboard shortcuts · curated Gemini and Gemma model selection, kept current in-app · encrypted secret storage · trash with recovery · English and Japanese UI

<details>
<summary>More screenshots</summary>

**Dashboard widgets** — kanban boards, workflow output, the timeline microblog, and Base view settings.






**Secret Manager** — RSA + AES encrypted values as self-contained `.encrypted` files in a Drive folder, searchable by name and visible metadata before unlocking.



**Ontologies** — In chat, open **Knowledge + → Try the member discount example** and choose **Run locally** to check five cases without an API key. Save the [example](docs/examples/member-discount.md) to use it in chat, or select an OKF bundle containing `ontology.md`. [Learn how to create and test rules](docs/features/ontology.md).

**Knowledge & skills** — OKF bundles in chat, AI-authored bundles, and one-click external skills.



![External Skills](./public/images/external_skills.png)

**Workflows** — node editing, live execution logs, and AI generation.


![Workflow Execution](./public/images/workflow_execution_en.png)

**Organizations** — shared projects with member management and project dashboards.

![Organization Project](./public/images/organization_general.png)
![Organization Settings](./public/images/organization_settings.png)
![Shared Project Dashboard](./public/images/organization_dashboard.png)

**Files** — context menu with publishing, history, encryption, and downloads; canvas editing.



</details>

Google sign-in requests only the non-sensitive `drive.file` scope. Built-in Google Calendar/Gmail integrations and notification emails have been removed. Local calendar notes remain available. Displaying an app name/logo on Google’s consent screen has separate brand-verification requirements.

## AI merge for Markdown and Timeline

When you edit the same note locally and on Google Drive, you can preview a version that keeps both changes.

1. Select **Suggest merge** for the note in the conflict dialog.
2. Compare the draft with each original and edit it directly if needed.
3. Select **Use merged version**, review any remaining conflicts, then select **Resolve All**.

![Merge preview showing the meeting time added locally and the request to prepare slides added on Drive](docs/images/merge-en.png)

*This web example uses sample data and a simulated AI response. The draft keeps both “10 AM” from the local note and “Please prepare the slides” from Drive.*

**An AI model is optional.** Sync and manual conflict resolution work without one. When the last synced version is available, kiokuflow can combine changes to separate lines or Timeline posts locally. Only overlapping passages go to the selected model. AI usage charges may apply.

Under **Settings → Sync**, **AI merge for Markdown** defaults to **Review first**. **Automatic** starts when the dialog opens and applies an AI draft only if combining independent insertions reproduces it exactly. **Off** hides the suggestion button. Choose a version manually for encrypted files, missing base revisions, or overlapping edits when AI is unavailable.

**To undo a merge**, restore the pre-merge local version from **Edit history** in the same browser, then push to update Drive. The browser keeps only the latest pre-merge snapshot per file. Clearing site data removes it.

## Getting Started

The fastest path is the hosted app: **[kiokuflow.net](https://kiokuflow.net)** — sign in with Google, create encryption keys once in **Settings > General** (the common password unlocks the private key; saving API keys needs no password), and register your chosen API key in the leftmost **AI providers** tab. Choose the active provider above its configuration tabs. Kakeratta and Bluesky share **Integrations**; commands and shortcuts share one settings tab.

Existing registered GemiHub users are directed to **Settings > Bring your existing workspace** ([`/settings/migration`](https://kiokuflow.net/settings/migration)) after signing in. Push edits from all devices in the old environment first. The tool copies notes, attachments, history, settings and encryption identity into the new Drive folder, leaving notes and attachments unchanged and moving only the old settings to Trash after verification. Return to the same page to resume. Keep your decryption password, rebuild RAG indexes, and check public links and external sync connections because file IDs change.

To run it yourself:

```bash
git clone https://github.com/takeshy/kiokuflow.git
cd kiokuflow
npm install
cp .env.example .env   # fill in OAuth credentials and SESSION_SECRET
npm run dev            # http://localhost:8132
```

You need Node.js 24+, a Google Cloud OAuth client, and credentials for your chosen AI provider (or prepaid personal Vertex AI). For RAG, configure and unlock a Gemini or OpenAI embedding key, then create and sync an index in **Settings > RAG**. Each RAG has Hybrid search (ON by default), Top K and a Reranking selector: OFF (default), Jev or Gemini Decisions API. Gemini uses the unlocked Gemini key; configure Jev directly or through OpenRouter under **AI providers > Jev**. Relevance scores are 0–3. Search until a match checks groups of 40 for scores of at least 1/3 for keyword hits or 2/3 for vector-only hits, up to 1,000 candidates. Scoring failures return original results with a warning; unscorable media retains its rank. The full walkthrough — creating the Cloud project, the OAuth consent screen, the `drive.file` scope and what it implies, environment variables, and Docker/production builds — is in **[docs/architecture/self-hosting.md](./docs/architecture/self-hosting.md)**.

## Plans

kiokuflow is MIT-licensed and offers free core features with your own AI-provider key; provider API usage is billed separately. Hosted Firestore RAG requires an active paid kiokuflow plan. Standalone local mode includes Premium personal features and disk-based RAG without a kiokuflow subscription; it excludes organizations, Vertex AI, public hosting, scheduled execution and Kakeratta Timeline synchronization. The hosted service adds three paid plans; see [docs/architecture/premium.md](docs/architecture/premium.md) for details.

| | Free | Lite — ¥300/month (≈$2) | Pro — ¥3,000/month (≈$20) | Business — ¥7,500/month (≈$50), per organization |
|---|---|---|---|---|
| Core reading, editing, dashboard and chat | ✓ | ✓ | ✓ | ✓ |
| Personal Drive upload limit | 5 GB/file | 5 GB/file | 5 GB/file | 5 GB/file |
| External sync token (Obsidian / Desktop) | ✓ | ✓ | ✓ | ✓ |
| PDF generation, temp edit URL | — | ✓ | ✓ | ✓ |
| Firestore hybrid RAG, per-index Top K and optional Jev/Gemini reranking | — | ✓ | ✓ | ✓ |
| Interactions API chat | — | ✓ | ✓ | ✓ |
| [Kakeratta persona answers](docs/integrations/kakeratta.md) | While kiokuflow is open | Also while closed | Also while closed | Also while closed (personal Drive) |
| [Kakeratta Timeline synchronization](docs/integrations/kakeratta.md) | — | Posts, threads and author names | Posts, threads and author names | Personal Drive |
| Scheduled workflows + page hosting from `web/` (`{slug}.kiokuflow.net`) | — | — | ✓, served from your own Drive | ✓, plus CDN, custom domains, workflow APIs |
| Google Sheets workflow nodes | — | — | — | ✓ |
| Shared organization on Cloud Storage + Vertex AI | — | — | — | 100 GB, $30/month AI budget included |

Don't want to manage a Gemini API key? Turn on **personal Vertex AI** in Settings and chat runs on kiokuflow's Vertex connection against a prepaid balance you top up in $10 (¥1,500) units — no expiry, available on any plan. A Business organization's included $30/month AI budget can be topped up the same way.

Business shared projects store files in managed Cloud Storage with Firestore metadata and use Vertex AI for chat. Personal source files stay in Drive; RAG stores excerpts and embeddings on local disk in local mode or in Firestore on the hosted service. Queries and relevant content are sent to the selected AI/embedding provider and, when selected for reranking, Gemini Decisions API, Jev or OpenRouter. See [docs/architecture/mounts.md](docs/architecture/mounts.md).

## Documentation

Documentation lives in [`docs/`](./docs/) as an OKF bundle — [docs/index.md](./docs/index.md) is the table of contents.

| Topic | Document |
|-------|----------|
| Chat & AI | [features/chat.md](./docs/features/chat.md) |
| Dashboard (widgets, memos) | [features/dashboard.md](./docs/features/dashboard.md) |
| Editor | [features/editor.md](./docs/features/editor.md) |
| Search | [features/search.md](./docs/features/search.md) |
| Sync & Offline Cache | [features/sync.md](./docs/features/sync.md) |
| Edit History | [features/history.md](./docs/features/history.md) |
| MCP | [integrations/mcp.md](./docs/integrations/mcp.md) |
| Plugins | [integrations/plugins.md](./docs/integrations/plugins.md) |
| RAG | [integrations/rag.md](./docs/integrations/rag.md) |
| Agent Skills | [integrations/skill.md](./docs/integrations/skill.md) |
| OKF Knowledge Sources | [references/OKF.md](./docs/references/OKF.md) |
| Workflow Execution Engine | [workflows/workflow_execution.md](./docs/workflows/workflow_execution.md) |
| Workflow Node Reference | [workflows/workflow_nodes.md](./docs/workflows/workflow_nodes.md) |
| Self-Hosting | [architecture/self-hosting.md](./docs/architecture/self-hosting.md) |
| Storage Mounts & AI Providers | [architecture/mounts.md](./docs/architecture/mounts.md) |
| Infrastructure | [architecture/infrastructure.md](./docs/architecture/infrastructure.md) |
| Paid Plans | [architecture/premium.md](./docs/architecture/premium.md) |
| Encryption | [architecture/encryption.md](./docs/architecture/encryption.md) |
| Utils (Context Menu, Trash, Commands) | [architecture/utils.md](./docs/architecture/utils.md) |

## Architecture

| Layer | Tech |
|-------|------|
| Frontend | React 19, React Router 7, Tailwind CSS v4, Mermaid |
| Backend | React Router server (SSR + API routes) |
| AI | Gemini / Vertex AI, OpenAI Responses and Realtime, OpenRouter, OpenCode Go; optional Jev/Gemini RAG reranking |
| Storage | Google Drive API (default mount), Cloud Storage (organization projects), Firestore |
| Auth | Google OAuth 2.0 → session cookies |
| Infrastructure | Compute Engine (shared VM), Cloud Build, Artifact Registry, Cloud DNS, Certificate Manager, Cloud Scheduler, Global HTTPS LB + CDN |
| Editor | wysimark-lite (Slate-based WYSIWYG) |

## Acknowledgments

kiokuflow's built-in Markdown, Base, and Canvas Agent Skills were initially informed by [kepano/obsidian-skills](https://github.com/kepano/obsidian-skills). The corresponding file-format support was independently implemented from publicly described formats and behavior and does not incorporate Obsidian source code. Base is described as a compatibility format rather than an independently standardized open format; Canvas follows the open [JSON Canvas specification](https://jsoncanvas.org/).

The WYSIWYG Markdown editor uses [takeshy/wysimark-lite](https://github.com/takeshy/wysimark-lite), a lightweight fork of [portive/wysimark](https://github.com/portive/wysimark). We are grateful to Steph Ango (@kepano), the Wysimark authors and contributors, and the maintainers of JSON Canvas. See [Third-Party Notices](THIRD_PARTY_NOTICES.md) for copyright and license details.

kiokuflow is an independent project and is not affiliated with, endorsed by, or sponsored by Obsidian.

## License

MIT


### Chat context and Live

Paste an image into chat or fork a user message with its attachments. In **Settings > General**, choose how many prior messages to send and optionally let Gemini Decisions or Jev add skills, OKF bundles and MCP servers per turn.

In **Chat → Live**, select Gemini or OpenAI independently of the text model using saved personal keys. Choose a voice and audio devices, then use the chat controls to mute, stop, change settings or restart. File access, RAG and Markdown edits are optional. Review note changes before applying them or set an auto-approval scope for the call. Gemini Live also supports Google Search, which keeps that run’s transcript out of history.

Save **Tavily** or **Brave Search** keys under **Settings → AI providers → Web search**. Select the search service separately in text chat and Live. Queries go to the selected service and may incur additional charges.

## MCP permissions and read-only tools

Chat displays images returned by MCP tools and passes them to vision-capable models in the same turn. In a workflow, set `saveImageTo: photos` on an `mcp` node and `attachments: photos` on the next `command`. To save files and linked resources, use `saveFileTo: files` followed by a `drive-save` node with `source: files` and `path: Exports/`.

MCP tool calls require approval by default. The dialog shows the server name, tool name and execution arguments. Choose Allow once, Always allow this tool, or Deny; dismissing the dialog denies execution. Server settings provide an Always approve option (off by default) and a removable allowed-tool list. Workflow `command` and `mcp` nodes can use `confirm: "false"` to skip MCP approval for that node, including automatic runs. Later MCP App interactions follow the server settings again. Read-only mode allows built-in reading, listing and searching, and blocks built-in writes (including timeline append). External MCP and skill/workflow operations retain their own permissions. Connection tests disable editing while running and display errors for correction.

## Production runtime

Production uses the 4 GiB shared Compute Engine VM `shared-apps` in `geminihub-486523` alongside Kakeratta and Geo MCP. The existing HTTPS load balancer, OAuth, session secrets, Firestore and storage remain in place. `cloudbuild.yaml` deploys immutable images to the VM through IAP; the old Cloud Run service stays at minimum zero for recovery. Operations and recovery are documented in `../kakeratta/infra/shared-vm/README.md`.
