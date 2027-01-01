# `@posttu/cli`

Command-line interface for **[Posttu](https://posttu.com)** — built for developers, CI/CD pipelines, and AI coding agents (Claude Code, Codex, Cursor, OpenClaw).

Turn videos and podcasts into clips, schedule posts across 18+ social platforms, send paywalled OnlyFans, Fansly, and Fanvue broadcasts & DMs, manage your unified inbox, monitor social listening keywords, trigger workflows, run 164 public social media scrapers, verify Svix webhooks, configure MCP in one command, or hit any `/api/v1/*` REST endpoint via `posttu api`.

- **Non-interactive by default** — zero blocking prompts; every command works purely via flags and environment variables
- **Agent-ready output** — consistent `--json`, `--pretty`, `--dry-run` on every mutating command, and semantic non-zero exit codes
- **Powered by `@posttu/sdk`** — strict TypeScript, automatic retries for eligible reads, and zero-dependency Svix HMAC-SHA256 webhook verification

---

## Recovering a platform write

For a raw platform write that accepts an idempotency key, add `--header "Idempotency-Key:$INTENT_ID"` to the original `posttu api POST` command. Reuse the same key only with the identical request and credential. For HTTP 409, inspect `error.code` and `error.details` in JSON stderr. Look up any confirmed IDs before retrying. The CLI never automatically repeats the write.

The CLI exits nonzero if a platform write lacks the required acknowledgement, including an unexpected HTTP 204. Check the destination manually when `error.outcome` is `unconfirmed`.

If the provider confirmed the action but Posttu could not save its receipt, the CLI keeps the successful exit code and original payload on stdout. **Read stderr even on success.** Keep the returned IDs, verify the destination manually and do not resubmit the write. With `--json`, stderr contains a separate `receipt` object and a `warning` when `receipt.status` is `unconfirmed`. Replays include `receipt.replayed` and, when available, `receipt.originalRequestId` and `receipt.requestId`. On errors, look under `error.receipt` and `error.warning`.

## Installation

```bash
# npm
npm install -g @posttu/cli

# pnpm
pnpm add -g @posttu/cli

# bun
bun add -g @posttu/cli

# Or run directly without installing
npx @posttu/cli --help
```

Requires **Node.js 18+**.

---

## Authentication

Create a Developer API Key in your Posttu dashboard under **Settings → API Keys**, then log in:

```bash
posttu auth login --key pt_live_your_api_key
```

Credentials are stored with `0600` file permissions at `~/.config/posttu/config.json`.

### Precedence & Environment Variables

1. CLI flags (`--api-key`, `--base-url`)
2. Environment variables (`POSTTU_API_KEY`, `POSTTU_BASE_URL`)
3. Saved config (`~/.config/posttu/config.json`)

Check active credentials or verify API connectivity:

```bash
posttu auth status --verify
posttu auth logout
```

---

## Clipper for podcasts and video

CLI 2.7 adds 47 commands under `posttu clipper`. Use `POSTTU_API_KEY` with explicit `clipper:read` access. The member needs Media access for recordings and estimates. Check [additional grants by action](https://docs.posttu.com/api-reference/clipper/overview). Use `--help` on a command to see the fields and a link to its request schema.

```bash
posttu clipper capabilities --json
posttu clipper list-sources --kind video --limit 5 --json
posttu clipper list-projects --status ready --limit 5 --json
posttu clipper get-project "$PROJECT_ID" --json

# Check an estimate request offline
posttu clipper estimate --action start --media-id "$MEDIA_ID" \
  --options '{"mode":"both","count":3,"aspect":"9:16"}' --dry-run --json

# Request a quote and approval with clipper:generate
posttu clipper estimate --action start --media-id "$MEDIA_ID" \
  --options '{"mode":"both","count":3,"aspect":"9:16"}' \
  --request-approval --idempotency-key "$INTENT_ID-estimate" --json

posttu clipper get-estimate "$ESTIMATE_ID" --json
```

Save a unique `INTENT_ID` before sending the estimate. An estimate costs no credits. When `data.status` is `approved`, check the credit cap against your budget. Use `data.estimateId`, `data.approvalId` and the exact `data.maxCredits` in the start request. Starting a project can spend credits.

```bash
posttu clipper start --estimate-id "$ESTIMATE_ID" --approval-id "$APPROVAL_ID" \
  --max-credits "$MAX_CREDITS" --idempotency-key "$INTENT_ID-start" --json
posttu clipper get-operation "$OPERATION_ID" --json

# Recover an interrupted start
posttu clipper find-operation --action start_clipper \
  --request-key "$INTENT_ID-start" --json
```

Every Clipper command supports `--dry-run`. Write commands require `--idempotency-key` to send. Reuse the same key and input only for an identical retry. The CLI keeps a successful JSON result on stdout and replay metadata on stderr.

Use positional IDs for path parameters. Supply request fields as kebab-case flags, `--body` with a JSON object, `--file` or `--stdin`. JSON field names match the [REST reference](https://docs.posttu.com/api-reference/clipper/overview). Keep private input and preview output out of shared logs. The service checks nested data, member access, revisions and available credits when you send a request.

```bash
# Read a short excerpt with clipper:transcript
posttu clipper read-excerpt "$PROJECT_ID" --limit 20 --json

# Preview a cut decision with the current revision
printf '%s\n' '{"revision":4,"changes":[{"cutId":"intro","patch":{"status":"kept"}}]}' \
  | posttu clipper edit-project "$PROJECT_ID" --stdin --dry-run --json

# Use clipper:rules to inspect or pause a recurring rule
posttu clipper list-rules --json
posttu clipper pause-rule "$RULE_ID" --rule-version "$RULE_VERSION" \
  --confirm PAUSE --idempotency-key "$INTENT_ID-pause" --dry-run --json
```

New rules start paused. A member enables them in Posttu. See [the Clipper guide](https://docs.posttu.com/guides/clipper) for private drafts, limits and job events.

## Quick Examples

### Multi-Channel Post Scheduling

```bash
# Preview payload safely without sending
posttu posts create \
  --text "Shipping our v2 creator toolkit today!" \
  --channels chn_twitter_1,chn_linkedin_2 \
  --schedule "$(node -p 'new Date(Date.now() + 86400000).toISOString()')" \
  --media med_banner_01 \
  --dry-run --json

# List scheduled posts as JSON
posttu posts list --status SCHEDULED --limit 20 --json

# Approve or reject queued posts
posttu posts approve --ids post_1,post_2
posttu posts reject --ids post_3 --reason "Update hero thumbnail"
```

### OnlyFans list members

Use `onlyfans:read`. Choose either a custom list ID or comma-separated user IDs. Both commands support `--dry-run`. For lists, pass `nextOffset` as `--offset` until null. The default page size is 20 and the maximum is 50.

```bash
posttu onlyfans list-members --channel ch_of123 --list-id 12345 --limit 20 --offset 0 --json
posttu onlyfans list-members --channel ch_of123 --ids 1001,1002 --json
```

### Creator Platform Shortcuts (OnlyFans, Fansly, Fanvue)

```bash
# OnlyFans profile, paywalled Mass DM broadcast, and direct message
posttu onlyfans me --channel ch_onlyfans_123
posttu onlyfans broadcast \
  --channel ch_onlyfans_123 \
  --text "Exclusive weekend drop is live!" \
  --price 15 \
  --media med_vault_01,med_vault_02 \
  --preview med_preview_01 \
  --lists fans \
  --online-only \
  --dry-run
posttu onlyfans dm --channel ch_onlyfans_123 --chat chat_987 --text "Thanks for subscribing!" --price 10

# Fansly profile, DM, and earnings
posttu fansly me --channel ch_fansly_123
# --price locks the entire text ($1–$1,000). Omit it for a free DM.
posttu fansly dm --channel ch_fansly_123 --chat chat_456 --text "Bonus notes" --price 12
# Access for subscribers or fans who pay $10. An empty array clears restrictions.
posttu fansly media-permissions --channel ch_fansly_123 --id am_123 --permissions '[{"subscribed":true},{"price":10}]' --dry-run --json
posttu fansly earnings --channel ch_fansly_123 --json

# Fanvue profile, mass message broadcast, and earnings
posttu fanvue me --channel ch_fanvue_123
posttu fanvue broadcast --channel ch_fanvue_123 --text "VIP update" --lists 147cafb4-e158-43ca-a557-14c5494192fa --dry-run --json
posttu fanvue earnings --channel ch_fanvue_123 --json
```

### Broadcasts

CLI 2.x uses `POST /api/v1/broadcasts` with `inbox:write`. Choose an explicit audience for every channel. Fanvue prices use cents. OnlyFans prices use dollars. Use `inbox:read` for list and progress. Preview locally before making a live request.

```bash
posttu broadcasts create --data @broadcast.json --dry-run --json
posttu broadcasts list --data '{"status":"SCHEDULED"}' --json
posttu broadcasts progress --id job_123 --scope single --json
posttu broadcasts cancel --id job_123 --scope single --dry-run --json
```

For X, Mastodon and Bluesky, use `broadcasts edit` with `--data`, `broadcasts resume` or `broadcasts retry-failed` with the same target flags. Use `--idempotency-key` on writes.

### Find automation templates

Use `posttu automations templates --help` to see every [platform, category and trigger](https://docs.posttu.com/api-reference/automations/list-templates). With `workflows:read`, omit filters to retrieve the available IDs. Each comma-separated list matches any value. Supplying multiple filters narrows the results.

```bash
posttu automations templates --json
posttu automations templates --platforms BLUESKY,MASTODON --category comment_to_dm --triggers new_dm --json
posttu automations templates --triggers rss --platforms TWITTER --dry-run --json
```

### Calendar, Unified Inbox, Listening & Workflows

```bash
# Grouped content calendar
posttu calendar list --start 2026-12-01T00:00:00Z --end 2026-12-31T23:59:59Z --json

# Unified inbox
posttu inbox list --limit 25 --unread --json
posttu inbox search --query "Complaints about late deliveries last week" --json
posttu inbox search --query "is:unread since:7d refund" --type COMMENT,MESSAGE --limit 20 --json
posttu inbox search --query 'keyword:"Product launch" sentiment:negative' --dry-run --json
posttu inbox reply --item inb_123 --channel ch_ig_1 --platform instagram --text "Appreciate you!"
posttu inbox dm --channel ch_instagram_1 --platform instagram --to chat_777 --text "Sent you the link!"

# Social listening
posttu listening keywords --json
posttu listening add --keyword "posttu" --platforms twitter,reddit,instagram
posttu listening analytics --days 30 --json

# Automation workflows
posttu workflows list --active --json
posttu workflows get wf_123 --json
posttu workflows trigger wf_123 --data '{"source":"ci","release":"1.0.0"}' --json
posttu workflows runs wf_123 --limit 10 --json
```

### Public Social Media Scrapers (27+ Platforms)

```bash
# List all supported scraper platforms and actions
posttu scrape list

# Scrape TikTok profile, YouTube video & transcript, Instagram profile, and more
posttu scrape tiktok profile --param handle=posttu --json
posttu scrape youtube video --param url=https://www.youtube.com/watch?v=dQw4w9WgXcQ --json
posttu scrape youtube video-transcript --param url=https://www.youtube.com/watch?v=dQw4w9WgXcQ --json
```

### RedGifs clips and publishing status

```bash
posttu redgifs posts list --channel redgifs_abc123 --order best --limit 10 --json
posttu redgifs posts list --channel redgifs_abc123 --order best --limit 10 --cursor 2 --json
posttu posts get post_abc123 --json
```

Use `--type g` for GIFs or `--type i` for images. Add `--dry-run` to preview a list request. Check `data.posts[].failureReason` on a Posttu post to see why the last publish attempt failed.

Use `new` (default) or `recent` for latest, `old` or `oldest` for oldest first, `best` for the Views ranking, and `trending` for trending clips. Pass `data.nextCursor` with the same order, type and limit for the next page. Deduplicate trending clips by ID across pages.

### Raw API Escape Hatch (`posttu api`)

Follow the endpoint page. Use `--query` for simple GET reads and `--data` for POST reports, searches and batches. Existing JSON POST calls remain supported.

```bash
posttu api GET /api/v1/bluesky/account/me --query channelId=ch_bsky_123 --json
posttu api POST /api/v1/fanvue/earnings --data '{"channelId":"ch_example","source":["tip"]}' --json

posttu api GET /api/v1/bluesky/posts --query channelId=ch_bsky_123 --query limit=10 --json

posttu api POST /api/v1/broadcasts \
  --data '{"message":"Flash sale!","channelFilters":[{"platform":"ONLYFANS","channelId":"ch_of_1","list":["12345"]}]}' \
  --json

# Load body from a file with @file syntax
posttu api POST /api/v1/posts/create --data @payload.json --dry-run --json
```

The CLI retries GETs and reviewed POST reads on network errors and HTTP `429`, `502`, `503` or `504`. It never automatically replays a write. For failures, `--json` writes the API error to stderr with any `requestId`, `retryable`, `outcome`, `partial` and `details` fields. Check partial or unconfirmed operations at each destination before sending again.

Platform requests can fail even with HTTP 200. A malformed response or an explicit failure in the response body is reported as an error. The HTTP status and available request ID are preserved. The request timeout includes reading the response body. If the error body is interrupted, check the destination before repeating a write.

### One-Command MCP Setup for AI Clients

Match the configured profile to the credential. Use [Simple MCP](https://posttu.com/dashboard/clipper?agents=simple) or [Full MCP](https://posttu.com/dashboard/clipper?agents=full) and select **Use a key**. Clipper-only keys for REST and `posttu clipper` cannot authenticate an MCP client. Choose `--profile full` (default) or `--profile simple`. Use [OpenClaw JSON](https://docs.openclaw.ai/tools/mcp) or [Codex TOML](https://developers.openai.com/codex/mcp/) with `POSTTU_API_KEY` set in the client environment. Check the generated destination before merging your settings.

Generate ready-to-paste MCP server configuration pointing to `https://posttu.com/api/v1/mcp`:

```bash
posttu mcp config --client claude-code
posttu mcp config --client claude-desktop
posttu mcp config --client cursor
posttu mcp config --client zed
posttu mcp config --client windsurf
posttu mcp config --client openclaw --profile simple
posttu mcp config --client codex --profile full

# Read the target file and rendered TOML from a JSON result
posttu mcp config --client codex --profile simple --json
```

### Verify Posttu / Svix Webhooks

```bash
posttu webhooks verify \
  --secret whsec_... \
  --id msg_2abc123 \
  --timestamp 1735689600 \
  --signature "v1,..." \
  --payload @webhook-body.json \
  --json
```

---

## Global Flags & Exit Codes

| Flag | Description |
| :--- | :--- |
| `--json` | Emit compact machine-readable JSON to stdout (and structured JSON errors to stderr) |
| `--pretty` | Pretty-print indented output (combines with `--json` for 2-space JSON) |
| `--api-key <key>` | Override API key for a single command |
| `--base-url <url>` | Override API base URL (default: `https://posttu.com`) |
| `--timeout <ms>` | Per-request timeout in milliseconds (default: `30000`) |
| `--dry-run` | Preview HTTP method, URL, query, and body on mutating commands without sending |

| Exit Code | Meaning |
| :---: | :--- |
| `0` | Success |
| `1` | API or runtime error |
| `2` | CLI usage, missing flag, or validation error |
| `3` | Authentication error (missing API key, `401`, or `403`) |
| `4` | Webhook signature or timestamp verification failure |

---

## Documentation & Links

- [Posttu CLI Docs](https://docs.posttu.com/cli)
- [Posttu TypeScript SDK (`@posttu/sdk`)](https://docs.posttu.com/sdk)
- [Posttu MCP Server](https://docs.posttu.com/mcp-server)
- [Posttu Website](https://posttu.com)

## Workspace webhooks

Use `posttu webhooks events|messages|list|get|create|update|delete`. Example: `posttu webhooks create --url https://example.org/hook --events post.publish.success --dry-run --json`. Update supports `--pause`, `--resume`, `--events` and `--description`. Recent payloads require `webhooks:messages`, metadata reads require `webhooks:read` and changes require `webhooks:write`. [Delivery and verification](https://docs.posttu.com/webhooks/subscriptions).

## License

MIT © [Posttu](https://posttu.com)

## Upload and use media

```bash
posttu media upload photo.jpg --type image/jpeg --dry-run
posttu media upload photo.jpg --type image/jpeg --json
# Apply the 18+ library tag
posttu media upload clip.mp4 --type video/mp4 --nsfw --json
posttu media status MEDIA_ID
posttu media finalize MEDIA_ID
posttu posts create --channels CHANNEL_ID --media MEDIA_ID --draft
posttu inbox dm --platform ONLYFANS --channel CHANNEL_ID --to CHAT_ID --media MEDIA_ID --dry-run
```

Upload waits for verification. Use finalize separately only for a previous successful PUT. Upload and post creation need `posts:write`, status needs `posts:read`, and DMs need `inbox:write`. Wait for `LIVE` before sending. Remove the DM dry-run flag only to deliver.

### Follow publishing progress

```bash
posttu posts create --channels ch_123 --text "Launch" --now --wait --timeout 120000 --idempotency-key "$SUBMISSION_KEY" --deadline 2030-04-01T20:00:00Z --dry-run --json
posttu posts get post_123 --wait --timeout 120000 --json
posttu posts list --phase delayed --updated-since 2030-04-01T00:00:00Z --json
posttu posts list --ids post_123,post_456 --limit 100 --json
posttu posts draft post_123 --revision 4 --dry-run --json
# Only after checking the platform and confirming the post is missing
posttu posts draft post_123 --revision 4 --confirmed-not-published --dry-run --json
```

Use `--now` for immediate submission. Without it, the CLI sends `shouldPostImmediately: false` explicitly. Omitting timing in a REST request can default to immediate submission. Create and draft require `posts:write`. Use `posts:read` for list, get and verification. The CLI applies `--phase` and `--status` on the server before pagination.

With `--wait`, create includes a `results` entry for each ID. Get returns a single result. Inspect `outcome` for `published`, `stopped`, `unconfirmed` or `timeout`. The default observation budget is 120000 ms. Use `--timeout` in milliseconds to change it. The command can exit 0 while a post is still pending. On HTTP 409, read `error.details.outcomes` in JSON stderr and verify each ID before sending again. Use the latest revision to stop an eligible retry on one channel. [Track publishing and retries](https://docs.posttu.com/guides/publishing-status).

## Publishing a release

After merging the version and lockfile update, run **Publish verified package** from the GitHub Actions tab on `main`. It installs locked dependencies, checks types, builds and tests the package, then publishes it with npm provenance. Configure the package's npm trusted publisher for this repository and `publish.yml`, or use a scoped `NPM_TOKEN` Actions secret. Never commit registry credentials.
