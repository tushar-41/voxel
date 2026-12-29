# Voxel

Video calls for small rooms, and live broadcast of a room to a large audience.
See [docs/PLAN.md](docs/PLAN.md) for the architecture, technology choices and build steps.

## Run it locally

Needs Node.js 22.12 or later, and Docker running.

    npm install
    cp .env.example .env
    npm run infra:up      # Postgres, Redis, LiveKit, Egress, S3 storage
    npm run db:migrate
    npm run dev           # web on :5173, API on :3000, transcode worker

Open http://localhost:5173 and create an account. To try a call alone, create a room, copy the speaker
link, and open it in a private window with a second account. The viewer link shows the broadcast.

Cameras work only on localhost or HTTPS, so other devices cannot join until the app is deployed.
If something does not start, http://localhost:3000/health names the service that is down.

Other commands: `npm test`, `npm run typecheck`, `npm run build`, `npm run infra:down`.
`npm run test:e2e` runs a five-person call, recording and broadcast in Chrome, with the app running.

## Layout

    apps/api                Express API, database migrations, tests
    apps/web                React client
    e2e/                    Full browser test
    docs/API.md             API contract
    infra/livekit.yaml      LiveKit server config
    infra/egress.yaml       Recorder and broadcaster config
    docker-compose.yml      Local services
