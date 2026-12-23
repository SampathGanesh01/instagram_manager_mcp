# instagram_manager_mcp

An [MCP](https://modelcontextprotocol.io) server that lets an AI agent prepare, review and publish Instagram photos and Reels, and read insights.

**The agent prepares, you review, you approve, the agent publishes.** Read [the limits of that approval](#approval-workflow) before relying on it.

Not affiliated with or endorsed by Meta or Instagram. You use your own Meta app and token, and you are responsible for following Meta's Platform Terms.

## Features

- Photo (JPEG) and Reel publishing with a separate, explicit publish step
- Read-only account and per-post insights
- Local JSON store with duplicate-publish protection
- Runs locally over stdio; no database or cloud service of its own

Not supported yet: carousels, Stories, scheduling, local file upload, deleting posts.

## Where it runs

Any machine with Node.js 22+ and any MCP client that can start a local (stdio) server, such as Claude Desktop or Claude Code. Web-only clients that need a remote HTTP server will not work.

Developed and tested on macOS. Linux and Raspberry Pi are expected to work but are untested; Windows is untested.

## Prerequisites

- Node.js 22 or later and npm
- An Instagram professional account (Creator or Business)
- A Meta developer app and a business portfolio
- Public HTTPS hosting for your media

## Meta setup

Meta's dashboard changes often, so menu names may differ. Follow Meta's current [Instagram Platform docs](https://developers.facebook.com/docs/instagram-platform/) where they disagree with this.

1. Switch your Instagram account to Creator or Business.
2. Create an app at [developers.facebook.com](https://developers.facebook.com) and add the Instagram API with **Unified Login** (Facebook Login for Business).
3. Create a login configuration that issues a **System User access token** with only the permissions you need:

   | Permission | Needed for |
   | --- | --- |
   | `instagram_basic` | Account and post details |
   | `instagram_content_publish` | Publishing |
   | `instagram_manage_insights` | Insights (optional) |

4. Generate the token and select your Instagram account as an asset.
5. Copy your Instagram user ID. With the token in the `TOKEN` shell variable:
   ```sh
   curl -H "Authorization: Bearer $TOKEN" \
     "https://graph.facebook.com/v27.0/me/assigned_instagram_accounts?fields=id,username"
   ```

This server does not support the Instagram Login (`graph.instagram.com`) token flow. Publishing to accounts you don't own or manage may require Meta App Review.

## Quick start

```sh
git clone https://github.com/SampathGanesh01/instagram_manager_mcp.git
cd instagram_manager_mcp
npm install
cp .env.example .env && chmod 600 .env   # then fill in the token and user ID
npm run verify:account                   # read-only check
npm test                                 # mocked; never calls Meta
```

## Configuration

Set these in `.env`, which git ignores. **Never commit it or paste the token into a chat or client config.** A non-expiring token is as sensitive as a password; revoke it if exposed.

| Variable | Required | Purpose |
| --- | --- | --- |
| `INSTAGRAM_ACCESS_TOKEN` | Yes | System User access token |
| `INSTAGRAM_USER_ID` | Yes | Your Instagram user ID |
| `INSTAGRAM_API_VERSION` | No | Graph API version (default `v27.0`) |
| `PUBLISH_POLL_SECONDS` | No | Recheck delay suggested to the agent (default `10`) |
| `INSTAGRAM_MCP_STORE_PATH` | No | Post store location (default `~/.instagram-mcp/pending.json`) |

## Connect a client

Run `npm run build`, then `which node`. Use that path for `/absolute/node` and your clone's path for `/absolute/path/to`. Desktop apps often don't inherit your shell `PATH`. The token stays in `.env`; do not add it to any client config.

### Claude Desktop

Edit `~/Library/Application Support/Claude/claude_desktop_config.json`, then quit and reopen Claude Desktop. Keep any servers already listed.

```json
{
  "mcpServers": {
    "instagram-publishing": {
      "command": "/absolute/node",
      "args": ["/absolute/path/to/instagram-publishing-mcp/dist/index.js"]
    }
  }
}
```

### Claude Code

```sh
claude mcp add --scope user instagram-publishing -- /absolute/node /absolute/path/to/instagram-publishing-mcp/dist/index.js
```

Check with `claude mcp list`.

## Tools

| Tool | Does | Example input |
| --- | --- | --- |
| `instagram_get_account` | Shows the connected account | `{}` |
| `instagram_prepare_photo` | Creates a photo container and saves a pending post | `{"image_url": "https://example.com/photo.jpg", "caption": "Hello #example"}` |
| `instagram_prepare_reel` | Creates a Reel container and saves a pending post | `{"video_url": "https://example.com/reel.mp4", "caption": "Behind the scenes", "share_to_feed": true}` |
| `instagram_list_pending_posts` | Lists saved posts | `{"include_published": false}` |
| `instagram_get_insights` | Account totals and per-post reach, views, likes, comments, saves, shares (read-only) | `{"limit": 5}` or `{"media_id": "..."}` |
| `instagram_get_publish_status` | Checks one post's processing and publishing state | `{"post_id": "post_<uuid>"}` |
| `instagram_publish_approved_post` | **Publishes to the live profile** | `{"post_id": "post_<uuid>", "approval_phrase": "PUBLISH"}` |

## Approval workflow

1. **Prepare** a photo or Reel. Nothing is visible on Instagram yet.
2. **Review** the media URL and caption yourself.
3. **Check status** until processing is `FINISHED`. Reels can take several minutes.
4. **Publish** by telling the assistant to publish that post.

**Limit of the approval phrase:** the server cannot verify that a human typed `PUBLISH`. The model fills in `approval_phrase` and could do so without being asked. Your real safeguard is the MCP client's per-call permission prompt: keep it **on** for `instagram_publish_approved_post`, never choose "always allow" for it, and read the post ID before approving.

### Post states

| State | Meaning |
| --- | --- |
| `pending` | Prepared. Can be published once processing is `FINISHED` |
| `publishing` | A publish call is in progress |
| `published` | Live on Instagram |
| `publish_unknown` | The publish call may or may not have succeeded. It is never retried automatically |
| `failed` | Meta could not process the media. Fix it and prepare again |
| `expired` | The container was not published within 24 hours. Prepare again |

If a post is `publish_unknown`, **check the Instagram profile first**. Prepare it again only if it is not there, otherwise you will post a duplicate.

## Storage

Posts (captions, media URLs, container IDs and states) are saved in `~/.instagram-mcp/pending.json`. Override with `INSTAGRAM_MCP_STORE_PATH`. The token is not part of a post record.

The server locks the store with `pending.json.lock` and never breaks a lock automatically. If a crash leaves one behind, make sure no server instance is running, then delete the lock file.

## Media requirements

Media must be at a **public, direct HTTPS URL** that Meta can download without a login, cookie or preview page.

| | Requirements |
| --- | --- |
| Photo | JPEG, up to 8 MB, aspect ratio 4:5 to 1.91:1, width 320 to 1440 px, sRGB |
| Reel | MP4 or MOV; H.264 or HEVC video; AAC audio up to 48 kHz; 23 to 60 fps; 3 seconds to 15 minutes; up to 300 MB; 9:16 recommended |
| Caption | Up to 2,200 characters, 30 hashtags, 20 mentions |

A container expires 24 hours after it is created. Meta's documentation gives both 50 and 100 as the limit on API-published posts per 24 hours; assume **50**.

### Hosting your media

The URL must return the file itself. Any static host or image CDN you control works. For a quick photo test, a Google Drive file shared with "Anyone with the link" has worked as `https://lh3.googleusercontent.com/d/<FILE_ID>=w1440-rj` (returns JPEG). This is unofficial and may stop working.

## Troubleshooting

| Code | Likely cause | Fix |
| --- | --- | --- |
| 190 | Token invalid or revoked | Put a valid SUAT in `.env`, restart the client |
| 10 / 200 | Missing permission or asset access | See the note below; check the System User's assigned accounts |
| 100 | Invalid parameter or object ID | Check `INSTAGRAM_USER_ID`, the API version and the inputs |
| 2207003 | Media download timed out | Use faster, direct hosting and prepare again |
| 2207052 | Media could not be fetched from the URL | Confirm the URL is public, direct HTTPS |
| 2207026 | Unsupported video format | Re-encode to the Reel requirements |
| 2207009 | Unsupported image aspect ratio | Crop to 4:5 to 1.91:1 |
| 2207027 | Media not ready to publish | Wait for `FINISHED`, then publish |
| 2207008 | Container temporarily unavailable or expired | Check status after a minute or two; if it persists, prepare again |
| 2207042 | Publishing limit reached | Wait; the limit is over a rolling 24 hours |

**Permission errors when publishing:** Meta's Facebook Login documentation also lists `pages_read_engagement` and a connected Facebook Page as requirements for publishing, while the Unified Login authentication page lists only `instagram_basic` and `instagram_content_publish`. If publishing returns a permission error, check this first.

## Running on a Raspberry Pi or other server

1. Install a **64-bit** OS and Node.js 22 or later.
2. Copy the project to `/home/<user>/instagram-publishing-mcp` without `node_modules` or `.env`:
   ```sh
   rsync -a --exclude node_modules --exclude .env --exclude dist ./ <user>@host:/home/<user>/instagram-publishing-mcp/
   ```
3. On the Pi:
   ```sh
   cd /home/<user>/instagram-publishing-mcp
   npm ci && npm run build
   ```
4. Move `.env` to that folder over a secure channel such as `scp`, then run `chmod 600 .env` on the Pi.
5. Run `npm run verify:account` on the Pi.
6. Point the client at the Pi. It runs the server over SSH, using stdio:
   ```sh
   ssh <user>@host /usr/bin/node /home/<user>/instagram-publishing-mcp/dist/index.js
   ```
   Claude Code:
   ```sh
   claude mcp add --scope user instagram-publishing -- ssh <user>@host /usr/bin/node /home/<user>/instagram-publishing-mcp/dist/index.js
   ```
   In Claude Desktop, set `command` to `ssh` and `args` to `["<user>@host", "/usr/bin/node", "/home/<user>/instagram-publishing-mcp/dist/index.js"]`.

Use SSH key authentication (the client cannot answer a password prompt), and check the Node path with `which node` on the Pi. If you have added the Mac server to a client, remove it first (`claude mcp remove --scope user instagram-publishing`).

**Stop using the Mac copy once the Pi is live.** The two machines have separate stores and cannot see each other's state, which can lead to duplicate publishes. Never run both against the same store either, such as a synced or network-shared file. To keep your history, copy `pending.json` to the Pi before switching.

## Project layout

```
src/meta/      Graph API client
src/storage/   post store (swap for SQLite here)
src/media/     media source (add upload providers here)
src/service.ts approval workflow
src/server.ts  MCP tools
tests/         mocked tests
```

## Contributing

Run `npm run typecheck && npm test` before opening a pull request. Tests must not call Meta or publish anything. Remove tokens and account details from bug reports.

## License

MIT. See [LICENSE](LICENSE).
