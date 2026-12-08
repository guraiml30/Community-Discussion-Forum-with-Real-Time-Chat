# Agora: Community Discussion Forum with Real-Time Chat

A full community platform. It has forum threads with nested comments, votes, tags and categories, plus live channels and direct messages with presence, typing indicators and unread counts. On top of that come @mention and reply notifications, typo-tolerant search, a report button with a moderation queue, an automatic toxicity filter, signed file uploads, outgoing webhooks and a daily digest job.

## Run it (Windows, Docker Desktop)

```powershell
cd D:\Python\agora        # wherever you unzipped it
.\runall.cmd              # or double-click runall.cmd
```

The first build takes about 5–10 minutes. When it finishes, the browser opens at **http://localhost:3200**.

| Service | URL | Notes |
|---|---|---|
| Web app (Next.js PWA) | http://localhost:3200 | |
| API (NestJS) | http://localhost:3201/health | |
| Realtime gateway (Socket.IO) | http://localhost:3202/health | the browser connects here for live events |
| Postgres, Redis, Meilisearch | internal only | no host ports, so nothing clashes with other projects |

These ports don't overlap with Job Tracker / LearnHub (3000/3001/8000), SpendWise (5173/4000) or PantryPal (3100/3101), so all of them can run side by side.

**Demo logins** (password `demo1234` for all):

| Email | Who |
|---|---|
| admin@agora.dev | Priya, admin (can manage roles, webhooks and jobs) |
| mod@agora.dev | Rahul, moderator (mod queue, bans, pin/lock) |
| alice@agora.dev | Alice, member |
| bob@agora.dev | Bob, member |

> To see real-time chat, open a normal window as **Alice** and a private/incognito window as **Bob**. Go to Chat → Direct messages. Typing, presence dots and new messages appear instantly in the other window.

Other commands: `runall status`, `runall logs api` (or `ws`, `web`, `db`, `redis`, `meili`), `runall test`, `runall stop`, `runall reset` (wipes data and reseeds). `.\runall.ps1 …` and `./runall.sh …` do the same. You can also just run `docker compose up -d --build`, since there's no `.env` to create (see `.env.example` for optional overrides).

## What's in the demo data

- 7 categories, 12 discussions with threaded comments, votes and karma.
- One spam post that the toxicity filter held for review, plus a rude comment reported by a member. Both are waiting in the **Moderation** queue.
- Chat channels `#general`, `#webdev`, `#hackathons` and `#random` with history, plus an Alice ↔ Bob DM.

## Features

**Forum**
- Hot / New / Top feeds. Hot uses a log-scaled score with time decay; pinned posts stay on top.
- Category and tag filters, and pagination.
- Markdown posts with preview, toolbar, and image upload or paste.
- Edit, soft delete, bookmarks.
- Threaded comments to any depth: reply, collapse, edit and delete, sorted by score then age.
- Up/down votes on posts and comments. Votes update the author's karma, and you can't vote on your own content.
- Moderators can pin and lock threads.

**Real-time chat**
- Public channels (anyone can create one) and 1:1 DMs.
- History loads over REST with a "load older" button; new messages, typing and presence arrive over Socket.IO.
- Online dots everywhere, a member list per room, and unread badges per room.
- File and image messages.
- Sending is rate-limited per socket (8 messages per 10 s). If the socket is down, messages are sent over HTTP instead.

**Notifications**
- @mentions in posts, comments and chat; replies to your post or comment; new DMs.
- Pushed instantly to the bell icon with a toast, and stored so you can catch up later.
- A daily 09:00 digest (BullMQ repeatable job) sends yesterday's top posts.

**Search**
- Meilisearch with typo tolerance and highlighted matches, filterable by category, plus people search.
- If Meilisearch is unavailable, it falls back to Postgres automatically.

**Moderation and safety**
- A report button on posts, comments and messages.
- Automatic toxicity scoring on everything written: severe words, insults, spam phrases, link spam, shouting and repetition. Scores of 0.8 or more are **held** (hidden until a moderator approves); 0.5 or more are published but **auto-flagged**.
- The mod queue can keep/publish or remove content and ban for 1, 7 or 30 days. Admins can change roles. Every action goes to an audit log.
- Banned users can't log in or post.
- Rate limiting is per user rather than per IP, because all traffic arrives through the web/ws containers.
- Markdown is rendered with everything escaped first; only `https:` and own-upload links and images are allowed.

**Integrations**
- Webhooks (admin) for `post.created`, `comment.created` and `message.created`. They're delivered by a BullMQ queue with retries and signed with `X-Agora-Signature: sha256=HMAC(body, secret)`. Recent deliveries are shown, and there's a "send test" button.
- Uploads go to a Docker volume and are served through HMAC-signed URLs. Images, PDF and text only, 5 MB max.
- The web app is an installable PWA: a manifest plus a service worker that caches the shell and visited pages.

## Architecture

```
browser ──HTTP──▶ web (Next.js :3200) ──/api/* proxy──▶ api (NestJS :3201) ──▶ Postgres (Prisma)
   │                                                     │  ├─▶ Meilisearch (search index)
   └──Socket.IO──▶ ws (:3202) ◀── Redis pub/sub ─────────┘  └─▶ Redis (BullMQ: webhooks, digest)
                   │  ▲
                   └──┘ internal HTTP (x-internal-key): room access checks + message writes
```

- **The API is the single writer.** The ws gateway authenticates sockets with a short-lived JWT from `GET /auth/socket-token`. It checks room access and forwards `message:send` to the API's internal endpoint. The API saves the message, runs the toxicity filter, sends notifications and publishes the event to Redis. The gateway relays Redis events to `user:<id>` or `room:<id>` socket rooms. So REST and socket sends behave the same, and every event has one source.
- The gateway uses the **Socket.IO Redis adapter**, and presence is reference-counted in Redis, so you can run several ws replicas.
- The session lives in an httpOnly cookie. The browser only talks to `localhost:3200` for HTTP; the Next route handler proxies `/api/*` to the API.

```
apps/
  api/   NestJS + Prisma: auth, forum, chat, moderation, notifications, search, files, webhooks, jobs, seed
  ws/    Socket.IO gateway: auth, rooms, typing, presence, rate limit, Redis relay
  web/   Next.js 14 App Router PWA (Tailwind): feed, post, editor, chat, search, profiles, mod tools
```

## Tests

- `apps/api/test/logic.test.ts` (11 tests) covers slugs, mention parsing, the hot score, vote transitions, toxicity scoring, signed URLs, webhook signatures, comment-tree building and DM keys.
- `apps/api/test/api.test.ts` uses Supertest with a mocked database to check auth and role guards: 401 when signed out, 403 for members on the mod queue, 403 for mods on webhooks, rejected internal calls without the key, and validation errors.
- `apps/web/e2e/forum.spec.ts` (Playwright, against the running stack) covers create post → comment → vote, and a DM that appears live in a second browser.

```powershell
.\runall.cmd test                      # API tests inside a Node container
cd apps\web; npm install; npx playwright install chromium; npx playwright test   # with the stack running
```

CI (`.github/workflows/ci.yml`) runs typecheck and tests for the API, typecheck for ws, typecheck and build for web, then the e2e suite against the composed stack.

## Design choices

- **Separate realtime service.** Chat sockets run in their own container instead of inside the API, so they scale on their own. Writes still go through the API.
- **Meilisearch over its REST API** (plain `fetch`) instead of an SDK, with a Postgres fallback.
- **Rule-based toxicity filter.** It runs offline with no API key. The `toxicity()` function in `apps/api/src/common/logic.ts` is the single place to plug in an ML or hosted moderation API later.
- **Local volume for uploads** instead of S3/MinIO (MinIO's images are no longer on Docker Hub). URLs are signed the same way an S3 presigned URL would be.
- `prisma db push` runs on start instead of migration files, which keeps the demo zero-setup.
