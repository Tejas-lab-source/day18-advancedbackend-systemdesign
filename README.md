# Day 18/21: Saga Pattern → Distributed Flight Booking

One trip is booked across four services: flight, hotel, payment and an orchestrator. Each has its own database. If a step fails, the finished steps are undone in reverse order. If the orchestrator crashes, it continues from its saved state, without charging twice.

All flights, hotels and payments are **simulated**. No real money moves.

> **📸 SCREENSHOTS HERE:** add your images to `docs/images/` and link them here.
>
> **🎥 VIDEO LINK HERE:** paste your LinkedIn video link here.

## Architecture

```mermaid
flowchart LR
    B["Browser<br/>React dashboard"] --> W["web<br/>nginx"]
    W -->|"/api"| O["orchestrator<br/>saga state machine"]
    W -.->|"read-only numbers"| F & H & P
    O -->|"hold · confirm · release"| F["flight service"]
    O -->|"hold · confirm · release"| H["hotel service"]
    O -->|"charge · refund"| P["payment service"]
    O --> OD[("orchestrator DB<br/>saga, steps, events")]
    F --> FD[("flight DB")]
    H --> HD[("hotel DB")]
    P --> PD[("payment DB")]
```

The steps are: reserve seat → reserve hotel → charge payment → confirm. The undo steps are: refund payment, release hotel, release seat.

New to this? Read [docs/CONCEPT.md](docs/CONCEPT.md) first.

## Run it

You need [Docker Desktop](https://www.docker.com/products/docker-desktop/) (Windows, macOS) or Docker Engine with the Compose plugin (Linux). Nothing else. The commands are the same on all three. On Windows, use PowerShell and start Docker Desktop first.

```bash
git clone https://github.com/Tejas-lab-source/day18-advancedbackend-systemdesign.git
```

```bash
cd day18-advancedbackend-systemdesign
```

```bash
docker compose up -d --build --wait
```

Open **http://localhost:8080**. The first start takes longer because Docker downloads the images.

See the story in the logs:

```bash
docker compose logs -f --no-log-prefix orchestrator
```

Stop it. Add `-v` to also delete the saved data:

```bash
docker compose down
```

Settings are optional. To change them, copy `.env.example` to `.env`. If port 8080 is busy, set `WEB_PORT=8081` there.

## Try the failure demo

Click a button on the left of the dashboard:

| Button | What you will see |
|---|---|
| **Payment fails** | Payment turns red. Then the hotel is undone, then the seat |
| **Crash after the charge** | The orchestrator really dies (`SIGKILL`) after the money is taken, before it saves that. It restarts after 4 seconds, asks the payment service, and finishes. One charge |
| **Payment reply is late** | A timeout, but the money was taken. The status check finds it, so it is not charged again |
| **The undo fails too** | The undo is tried 4 times, then the booking waits for a human. Press "Problem fixed, try again" |
| **50 bookings, 1 seat** | 1 confirmed, 49 cancelled |
| **Kill it now** | Kills the orchestrator at any moment you like |

Under **Choose what fails** you can pick any step, any kind of error, a failing undo, and the crash point.

Or run three of them with one command. It prints the story and checks the results:

```bash
docker compose run --rm --build demo
```

To run only one, add its name (`payment`, `crash` or `rush`):

```bash
docker compose run --rm --build demo node scripts/demo.ts crash
```

You can also kill the orchestrator by hand during a booking. Then it stays dead until you start it again:

```bash
docker compose kill orchestrator
```

```bash
docker compose up -d orchestrator
```

To see another server take over, run three orchestrators and then use **Crash after the charge**. The dashboard keeps working, because the other two still answer:

```bash
docker compose up -d --scale orchestrator=3
```

## Tests

```bash
docker compose run --rm --build tests
```

The tests use real Postgres databases and real HTTP calls. They cover undo order, retries, timeouts, a failing undo, equal requests at the same time, 60 bookings for 10 seats with three orchestrators, and a real orchestrator process that is killed after every step. GitHub Actions runs the tests and the demo on each push.

### A measured run

In one run, `docker compose run --rm demo` measured **6,183 ms** for 50 bookings at once for one seat. That includes the demo pause of 1.5 seconds before each step, so it is **not** a speed benchmark. It ran on a 4-core Linux cloud machine. Your number will be different.

## Folder structure

```text
docker-compose.yml          starts everything
docker/create-databases.sql one database per service
backend/
  src/orchestrator/
    steps.ts                the four steps and their undo actions
    engine.ts               the state machine: forward, retry, undo
    store.ts                all SQL for the saved saga
    worker.ts               finds unfinished bookings, also after a crash
    client.ts               HTTP calls, timeouts, kinds of errors
    api.ts                  API for the dashboard, and the demo controls
    types.ts, config.ts, main.ts
  src/services/
    inventory.ts            hold, confirm, release (flight and hotel)
    payment.ts              charge, refund, money history
    stock.ts, main.ts
  src/shared/               database, idempotency keys, server, logs
  test/                     services, saga and crash tests
  scripts/demo.ts           the failure demo as one command
  run-forever.sh            restarts the orchestrator after a crash
web/                        React dashboard and nginx config
docs/                       concept, speech, recording plan, LinkedIn post
```

## Tech choices

- **Node.js 26 (LTS) and TypeScript.** Node runs the TypeScript files directly, so the backend has no build step. It has only two libraries: Express and pg.
- **PostgreSQL 18.** Four databases in one container. A Postgres transaction cannot span two databases, so the problem is real.
- **No message broker.** The orchestrator uses plain HTTP calls. The saved state gives us the restart, so a broker is not needed here.
- **React 19 and Vite 8** for the dashboard, served by nginx.

## Known limits

- All four databases run in one Postgres container. In production they would be separate.
- A held seat has no end time. If the orchestrator never comes back, the seat stays on hold. Real systems add an expiry time, and then the confirm step must handle an expired hold.
- If one undo is stuck, the earlier steps wait for the human too. The order stays strict.
- "Needs a human" is only shown on the dashboard. There is no alert, and the only action is "try again".
- Old idempotency keys are never deleted. The services also do not check that a repeated key has the same body.
- There is no login. The kill, reset and fault controls exist only because `DEMO_MODE=true`.
- The dashboard asks for new data every 400 ms. That is fine for a demo, not for many users.
