# Voxel build plan

Based on the "Video Calling and Live Streaming: Build Guide". Each step ends with something
you can check, and the next one starts only when you say so.

## Targets

Up to 20 people publishing per room, 1,000 broadcast viewers, call delay under 400 ms,
HLS delay of 6 to 30 seconds.

## How it fits together

- **Calls:** the browser gets a short-lived token from the API, then sends and receives
  media directly with LiveKit. Media never passes through the API.
- **Broadcast:** Egress joins the room, turns it into HLS files in S3, and viewers fetch
  those files through a CDN.
- **Recordings:** Egress writes an MP4, LiveKit notifies the API, and an FFmpeg worker makes
  several quality levels.

## Technology

| Technology | What it does here | Arrives in step |
|---|---|---|
| TypeScript, Node.js, Express | API: login, rooms, permissions, tokens | 0 |
| React, Vite | Web client. Vite because the app needs no server rendering | 0 |
| PostgreSQL | Permanent data: users, rooms, roles, recordings | 0 |
| Redis | Connects LiveKit to Egress; later holds the job queue | 0 |
| LiveKit | SFU: receives each person's media once and forwards it to the others | 0 |
| Docker Compose | Runs the services the same way on any machine | 0 |
| WebRTC | Browser technology for low-delay audio and video | 1 |
| livekit-client | Browser library for calls, screen share and chat | 3 |
| LiveKit Egress | Turns a room into an MP4 or HLS | 4 |
| VersityGW, then S3 | File storage: local stand-in first, real S3 when deployed | 4 |
| FFmpeg, BullMQ | Background conversion into 1080p, 720p and 480p | 5 |
| hls.js | Plays HLS in browsers | 5 |
| CDN (CloudFront or Cloudflare) | Serves video files to many viewers cheaply | 7 |
| Caddy or Nginx, TURN over TLS | HTTPS, and calls from networks that block UDP | 7 |
| GitHub Actions, Prometheus, Grafana, Loki, k6, LiveKit CLI | CI, monitoring, load tests | 8 |

Kubernetes, Helm and Terraform are left out until one server is not enough.

## Steps

Token figures are rough estimates, not quotes. "Written" is new text the model produces.
"Processed" also counts the conversation re-read on every tool call, most of it normally
cached at a lower price. Debugging can double a step.

| Step | Deliverable | Done when | Written | Processed |
|---|---|---|---|---|
| 0. Baseline | Project, database, services, health page | Health page shows all services running | done | done |
| 1. Raw WebRTC (optional) | One-to-one call without LiveKit, for learning | Two tabs connect and ICE is explained | 8-12k | 0.3-0.6M |
| 2. Accounts and rooms | Sign-up, login, rooms, roles, token endpoint | Tests show non-members get no token | done | done |
| 3. Call screen | Video grid, mute, screen share, chat | Five people can talk and share screens | done | done |
| 4. Recording | Egress, storage, verified webhooks, consent notice | A recording plays back | done | done |
| 5. Quality ladder | BullMQ and FFmpeg worker, HLS player | Playback switches between qualities | done | done |
| 6. Go live | Start and stop broadcast, viewer page | A viewer watches the live room | done | done |
| 7. Deployment | Server, HTTPS, TURN, S3, CDN, signed URLs | Calls work on mobile data | 15-25k | 0.8-1.5M |
| 8. Hardening | CI, monitoring, load and failure tests | Results and fixes are written down | 20-30k | 0.8-1.5M |

Steps 2 to 6 are built and checked locally with `npm run test:e2e`. Step 1 was skipped because it is
for learning only and nothing depends on it.

## Where this differs from the guide

- **Live quality switching:** the guide says hls.js adjusts playback during a broadcast. Its
  Egress request produces a single quality, so there is nothing to switch between. Live
  adaptive quality needs an extra transcoding stage. Step 6 starts with one quality.
- **Storage keys:** the guide sends S3 keys in each Egress request. They will live in the
  Egress service config instead, so they are not passed around with every request.
- **Local storage:** VersityGW stands in for S3, because MinIO's Docker images are no longer published.
- **Playback:** video files go through the API after a membership check. That is fine locally, but step 7
  must move them to a CDN with signed cookies before a large audience watches.
- **Viewers:** they watch the broadcast and never join the call, so they have no chat.
- **Recording quality:** `RECORDING_QUALITY` is 720p locally. Each recording or broadcast runs a whole
  browser, and 1080p overloaded a laptop that was also running five callers.
- **Postgres port:** 5433 on the host, because 5432 is often taken.

## Needed from the project owner

- Step 7: a server, a domain, and AWS or Cloudflare accounts. These cost money.
- Step 8: a GitHub repository.
