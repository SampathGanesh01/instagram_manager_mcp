<h1 align="center">instagram_manager_mcp</h1>

<p align="center">
  An MCP server that lets your AI agent prepare and publish Instagram posts, with your approval.<br />
  <sub>Not affiliated with or endorsed by Meta or Instagram.</sub>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue?style=for-the-badge" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/node-%3E%3D22-339933?style=for-the-badge" alt="Node 22 or later" />
  <a href="https://modelcontextprotocol.io"><img src="https://img.shields.io/badge/MCP-stdio-black?style=for-the-badge" alt="MCP over stdio" /></a>
</p>

## Usage

Clone, install and build:

```sh
git clone https://github.com/SampathGanesh01/instagram_manager_mcp.git
cd instagram_manager_mcp
npm install && npm run build
```

Add your [Meta token and user ID](#meta-setup), then check access (read-only):

```sh
cp .env.example .env && chmod 600 .env
npm run verify:account
```

Connect it to Claude Code (registers the server, makes publishing ask for approval, checks it connects):

```sh
npm run register            # same as scripts/register-mcp.sh (user scope)
scripts/register-mcp.sh --scope project   # or only for this repo (.mcp.json + .claude/settings.json)
scripts/register-mcp.sh --unregister      # remove it again
```

It is safe to run again (it replaces the previous registration), rebuilds when `src/` changed, sets `.env` to mode 600 and never prints it. To do it by hand instead:

```sh
claude mcp add --scope user instagram-publishing -- "$(which node)" "$PWD/dist/index.js"
# and add "mcp__instagram-publishing__instagram_publish_approved_post" to permissions.ask in ~/.claude/settings.json
```

Then just ask:

> Prepare an Instagram post with this image URL and caption.

The agent prepares it, you review it, and it is published only after you approve.

## Tools

### `instagram_get_account`

Checks the token and returns the connected account.

#### Returns

`username`, `instagram_user_id`, `token_valid`

### `instagram_prepare_photo`

Creates a photo container and saves a pending post. Does not publish.

#### Parameters

- **`image_url`** (`string`): public HTTPS URL of a JPEG
- **`caption`** (`string`): up to 2,200 characters

#### Returns

The [post](#post), including its `post_id`.

### `instagram_prepare_reel`

Creates a Reel container and saves a pending post. Does not publish.

#### Parameters

- **`video_url`** (`string`): public HTTPS URL of an MP4 or MOV
- **`caption`** (`string`): up to 2,200 characters
- **`share_to_feed`** (`boolean`, optional): defaults to `true`

#### Returns

The [post](#post), including its `post_id`.

### `instagram_list_pending_posts`

Lists posts that are not yet published.

#### Parameters

- **`include_published`** (`boolean`, optional)

#### Returns

`count` and a list of [posts](#post).

### `instagram_get_publish_status`

Checks processing and publishing state. Never publishes.

#### Parameters

- **`post_id`** (`string`)

#### Returns

The [post](#post) and a `next_step` hint.

### `instagram_publish_approved_post`

> [!CAUTION]
> This publishes to your live profile. The server cannot delete posts.

#### Parameters

- **`post_id`** (`string`): the post you approved
- **`approval_phrase`** (`string`): must be exactly `PUBLISH`

#### Returns

The published [post](#post), including `media_id`.

### `instagram_get_insights`

Reads account totals and per-post reach, views, likes, comments, saves and shares.

#### Parameters

- **`limit`** (`number`, optional): recent posts to read, 1 to 25, default 5
- **`media_id`** (`string`, optional): read one post only

#### Returns

`account`, `daily_reach` and `posts`.

## Types

### `Post`

- **`post_id`**, **`media_type`**, **`caption`**, **`media_url`**, **`created_at`**, **`container_id`**
- **`processing_status`**: `IN_PROGRESS`, `FINISHED`, `ERROR`, `EXPIRED`, `PUBLISHED` or `UNKNOWN`
- **`publishing_status`**:

| State | Meaning |
| --- | --- |
| `pending` | Prepared. Publishable once processing is `FINISHED` |
| `publishing` | A publish call is in progress |
| `published` | Live on Instagram |
| `publish_unknown` | May or may not be live. Never retried automatically |
| `failed` | Meta could not process the media |
| `expired` | Not published within 24 hours |

## Approval workflow

**Prepare → Review → Approve → Publish.** Nothing is published automatically.

> [!IMPORTANT]
> The server cannot verify that a *human* typed `PUBLISH`, because the agent fills in the field. Keep your MCP client's permission prompt **on** for `instagram_publish_approved_post` and never choose "always allow".

If a post is `publish_unknown`, check your Instagram profile before preparing it again, or you may post it twice.

## Meta setup

You need Node.js 22+, an Instagram Creator or Business account, and a Meta developer app.

1. Create an app at [developers.facebook.com](https://developers.facebook.com) with the Instagram API using **Unified Login**.
2. Create a login configuration that issues a **System User access token** with these permissions:
   - `instagram_basic`
   - `instagram_content_publish`
   - `instagram_manage_insights` (only for insights)
3. Generate the token and select your Instagram account as an asset.
4. Get your Instagram user ID, with the token in `$TOKEN`:
   ```sh
   curl -H "Authorization: Bearer $TOKEN" \
     "https://graph.facebook.com/v27.0/me/assigned_instagram_accounts?fields=id,username"
   ```

Menu names change, so follow [Meta's docs](https://developers.facebook.com/docs/instagram-platform/) where they differ. The Instagram Login (`graph.instagram.com`) token flow is not supported.

## Configuration

Set these in `.env`, which git ignores.

| Variable | Required | Purpose |
| --- | --- | --- |
| `INSTAGRAM_ACCESS_TOKEN` | Yes | System User access token |
| `INSTAGRAM_USER_ID` | Yes | Your Instagram user ID |
| `INSTAGRAM_API_VERSION` | No | Default `v27.0` |
| `PUBLISH_POLL_SECONDS` | No | Recheck delay suggested to the agent, default `10` |
| `INSTAGRAM_MCP_STORE_PATH` | No | Default `~/.instagram-mcp/pending.json` |

> [!WARNING]
> Treat the token like a password. Never commit it or paste it into a chat or client config.

## Media requirements

Media must be at a public, direct HTTPS URL that needs no login.

- **Photo**: JPEG, up to 8 MB, aspect ratio 4:5 to 1.91:1, width 320 to 1440 px, sRGB
- **Reel**: MP4 or MOV, H.264 or HEVC, AAC up to 48 kHz, 23 to 60 fps, 3 seconds to 15 minutes, up to 300 MB, 9:16 recommended
- **Caption**: up to 2,200 characters, 30 hashtags, 20 mentions

Meta's docs give both 50 and 100 as the daily limit for API-published posts; assume 50.

## Compatibility

Works with MCP clients that start a local (stdio) server, such as Claude Code and Claude Desktop. Web-only clients that need a remote HTTP server will not work. Developed on macOS; Linux and Raspberry Pi are untested, as is Windows.

Not supported yet: carousels, Stories, scheduling, local file upload and deleting posts.

<details>
<summary><b>Claude Desktop setup</b></summary>

Edit `~/Library/Application Support/Claude/claude_desktop_config.json`, then reopen the app. Use the output of `which node` for `command`.

```json
{
  "mcpServers": {
    "instagram-publishing": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/instagram_manager_mcp/dist/index.js"]
    }
  }
}
```

</details>

<details>
<summary><b>Raspberry Pi or remote server</b></summary>

Follow [Usage](#usage) on a 64-bit OS. To use it from another computer, run it over SSH with key authentication:

```sh
claude mcp add --scope user instagram-publishing -- ssh <user>@<host> /usr/bin/node /home/<user>/instagram_manager_mcp/dist/index.js
```

Run only one copy. Separate machines do not share records and could publish the same post twice.

</details>

<details>
<summary><b>Troubleshooting</b></summary>

| Code | Likely cause | Fix |
| --- | --- | --- |
| 190 | Token invalid or revoked | Update `.env` and restart the client |
| 10 / 200 | Missing permission or asset access | Check permissions and assigned accounts, then generate a new token |
| 100 | Invalid parameter or ID | Check the user ID, API version and inputs |
| 2207003 | Media download timed out | Use faster hosting |
| 2207052 | Media could not be fetched | Use a public, direct HTTPS URL |
| 2207026 | Unsupported video format | Re-encode the video |
| 2207009 | Unsupported aspect ratio | Crop the image |
| 2207027 | Media not ready | Wait for `FINISHED` |
| 2207008 | Container unavailable or expired | Retry shortly, or prepare again |
| 2207042 | Publishing limit reached | Wait; the limit covers a rolling 24 hours |

Some Meta docs also list `pages_read_engagement` and a connected Facebook Page for publishing. If publishing fails on permissions, check that.

If a crash leaves `pending.json.lock` behind, stop every server instance and delete it.

</details>

## Local development and testing

```sh
npm run typecheck
npm test
```

Tests use a mocked Graph API and never publish. The code is split so storage (`src/storage`) and media hosting (`src/media`) can be swapped.

## Contributing

Run both commands above before opening a pull request, and remove tokens and account details from bug reports.

## License

[MIT](LICENSE)
