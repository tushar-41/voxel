# API contract

The browser calls these under `/api` (the web server strips that prefix). Bodies are JSON.
Errors are `{ "error": "message safe to show the user" }`. Sign-in is an httpOnly cookie, `voxel_session`.
Every route except signup, login, webhooks and health needs it, and returns 401 without it.
A room the caller is not a member of returns 404. A role without permission gets 403.

```ts
type User = { id: string; email: string; displayName: string };
type Role = 'host' | 'speaker' | 'viewer';
type Room = {
  id: string; name: string; role: Role; createdAt: string;
  live: boolean; recording: boolean;
  invites?: { speaker: string; viewer: string }; // codes; hosts only
};
type Recording = {
  id: string; status: 'recording' | 'processing' | 'ready' | 'failed'; createdAt: string;
};
```

| Endpoint | Body | Success | Notes |
|---|---|---|---|
| POST /auth/signup | email, password (8-200 chars), displayName (1-60) | 201 `{user}` + cookie | 409 if email taken |
| POST /auth/login | email, password | 200 `{user}` + cookie | 401 if wrong |
| POST /auth/logout | | 204 | |
| GET /auth/me | | 200 `{user}` | |
| GET /rooms | | 200 `{rooms}` newest first | |
| POST /rooms | name (1-80) | 201 `{room}` | caller becomes host |
| GET /rooms/:id | | 200 `{room}` | |
| POST /invites/:code/join | | 200 `{room}` | never lowers an existing role; 404 if unknown |
| POST /rooms/:id/token | | 200 `{token, url}` | LiveKit token, 10 min. Viewers can only subscribe |
| POST /rooms/:id/live | | 201 `{room}` | host; 409 if already live or nobody is in the call |
| DELETE /rooms/:id/live | | 200 `{room}` | host |
| GET /rooms/:id/live/:file | | HLS | members, while live. Entry `live.m3u8`; 404 until the first segment exists |
| GET /rooms/:id/recordings | | 200 `{recordings}` newest first | any member |
| POST /rooms/:id/recordings | | 201 `{recording}` | host; 409 if already recording or nobody is in the call |
| DELETE /rooms/:id/recordings/current | | 200 `{recording}` | host; it then moves to `processing` |
| GET /recordings/:id/hls/* | | HLS | room members, when ready. Entry `master.m3u8` |
| POST /webhooks/livekit | signed by LiveKit | 200 | |

## In-call state

- LiveKit room name = room id. Participant identity = user id, name = display name.
- LiveKit room metadata is JSON `{ live, liveStarting, recording, recordingStarting }` (booleans), kept current by the API,
  so everyone in a call sees when it is being recorded or broadcast. `...Starting` means requested, but
  Egress is not capturing yet.
- Chat uses LiveKit data channels through livekit-client's `sendChatMessage` / `RoomEvent.ChatMessage`
  or text streams, topic `lk.chat`. It is not stored.

## Recording pipeline

1. API inserts a `recordings` row, starts Egress writing `recordings/<id>/source.mp4`.
2. When Egress finishes, the API sets `source_key` and status `processing`, and queues `{ recordingId }`
   on `transcode` with the recording id as job id.
3. The worker writes `recordings/<id>/hls/master.m3u8` plus renditions `v0/index.m3u8`, `v0/seg_000.ts`...
   and sets status `ready`, or `failed` after the last attempt.
