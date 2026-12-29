🚀 Day 18/21 (Advanced Backend & System Design) — Saga Pattern → Distributed Flight Booking

You book a trip. The seat is reserved, the hotel is reserved, and then the payment fails. Who gives the seat back?

❌ Problem
Each service has its own database, so one normal transaction cannot cover them all.

Seat ✅ → Hotel ✅ → Payment ❌
Seat ↩️ ← Hotel ↩️ ← undo in reverse

🧠 The concept
1. Split the booking into small local transactions, one per service.
2. Give each step an undo: release seat, release hotel, refund payment.
3. If a step fails, undo the finished steps in reverse order.
4. Save the state before every call, so a crash does not lose the booking.
5. Put the step that cannot be undone (issuing the ticket) last.

📖 Definitions
• Saga: a chain of local transactions, each with an undo
• Compensation: a new action that fixes an earlier one, like a refund
• Orchestrator: the service that runs the steps in order
• Idempotency key: the same request sent twice does the work once

🛠️ The Project
Four services in Node.js and TypeScript, each with its own PostgreSQL database, plus a React dashboard. All data is simulated.

I killed the orchestrator right after the payment was taken, before it could save that. After the restart it asked the payment service first, then finished the booking. One charge. I also sent 50 bookings for one last seat: 1 confirmed, 49 cancelled.

📜 Real log lines
[SAGA] BK-4EDF3CE9 Charge payment (try 1)
[PAYMENT] BK-4EDF3CE9:payment: 201 {"status":"CHARGED","amount":8500}
[SAGA] BK-4EDF3CE9 DEMO: killing the orchestrator now, before it can save the result
[SAGA] BK-4EDF3CE9 RESUMED: the last orchestrator stopped in the middle, continuing from the saved state
[SAGA] BK-4EDF3CE9 Payment charged: status check says it already happened, so not sending it again
[SAGA] BK-4EDF3CE9 BOOKING CONFIRMED

💡 My lesson: a timeout does not mean it failed. Check first, then undo.

💼 Open to Backend & Distributed Systems opportunities

Code -> https://github.com/Tejas-lab-source/day18-advancedbackend-systemdesign

#SystemDesign #BackendDevelopment #DistributedSystems #Microservices #NodeJS #PostgreSQL
