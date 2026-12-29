# Recording plan

## Before recording

1. Start Docker Desktop. Then run this and wait until it is finished:

   ```bash
   docker compose up -d --build --wait
   ```

2. Open http://localhost:8080 and press **F11** for full screen. Set the recorder to 1920 × 1080 and the browser zoom to 100%.
3. Choose light or dark with the button at the top. Close notifications.
4. **Practice once**: click "Payment fails", "Crash after the charge" and "50 bookings, 1 seat". This also warms everything up.
5. Press **Reset**. The numbers must show 10 free seats, 10 free rooms and ₹0 charged.
6. Optional: show the logs in a second window. For the video, the log on the dashboard is enough.

   ```bash
   docker compose logs -f --no-log-prefix orchestrator
   ```

## The plan

The times fit a speaking speed of about 145 words per minute. In a test run, the payment demo took about 8 seconds, the crash demo about 10 seconds and the last-seat demo about 6 seconds.

| Time | Click or show | Line of the speech |
|---|---|---|
| 0:00 – 0:09 | Your face, or the empty dashboard | "You book a trip… Who gives the seat back?" |
| 0:09 – 0:22 | Point at the four step boxes and the service names in them | "In a small app, one database transaction can cancel everything…" |
| 0:22 – 0:37 | Point at the "Undo:" line in each box | "The Saga pattern helps here… every step has an undo step." |
| 0:37 – 0:44 | Point at the Orchestrator tile | "I built this as a flight booking project…" |
| 0:44 | **Click "Payment fails"** | "It saves every step in a database." |
| 0:46 – 0:54 | Payment turns red. Hotel, then seat, become "Undone" | "Now I make the payment fail. Watch…" |
| 0:54 | **Click "Crash after the charge"** | "Next, I kill the orchestrator just after the money is taken." |
| 0:59 – 1:03 | Red banner. Point at the Money tile: ₹8,500 is charged | "The booking stops in the middle." |
| 1:03 – 1:13 | "RESUMED" and "status check" in the log. Then Confirmed. Point at "Double charges: 0" | "After the restart, it reads the saved state… So it does not charge again." |
| 1:13 | **Click "50 bookings, 1 seat"** | "Now fifty bookings want one last seat." |
| 1:15 – 1:22 | One green square: 1 confirmed, 49 cancelled | "Only one gets it. And with more servers…" |
| 1:22 – 1:30 | Your face, or stay on the result | "I learned one big thing…" |

If you speak faster than the screen, wait for it. A short pause is good here. You can also record the screen first and the voice later.

## Plan for the 30-second version

| Time | Click or show | Line |
|---|---|---|
| 0:00 – 0:11 | Point at the four steps | "You book a trip… The Saga pattern gives every step an undo step." |
| 0:11 | **Click "Payment fails"** just before you finish that line | |
| 0:15 – 0:19 | Payment turns red. Hotel, then seat, become "Undone" | "Here the payment fails…" |
| 0:19 | **Click "Crash after the charge"** | "Now I kill the main service…" |
| 0:23 – 0:30 | Red banner, "RESUMED", Confirmed | "It restarts, reads the saved state…" |
| 0:30 – 0:34 | Point at "Double charges: 0" | "My lesson…" |

## If something goes wrong

| Problem | What to do |
|---|---|
| The page does not open | Run `docker compose ps`. All services must be "healthy". If not, run `docker compose logs` |
| Port 8080 is busy | Copy `.env.example` to `.env`, set `WEB_PORT=8081`, start again, and open http://localhost:8081 |
| The buttons are grey | The orchestrator is restarting. Wait about 5 seconds |
| A normal booking says "sold out" | You used all 10 seats or rooms. Press **Reset** |
| Reset says "Wait until all bookings are finished" | Wait a few seconds and press it again |
| The steps are too fast or too slow | Change `STEP_DELAY_MS` in `.env`, then run the start command again |
| You want a completely clean start | Run `docker compose down -v`, then the start command |
| The dashboard does not work at all | Record the terminal instead: `docker compose run --rm --build demo` |
