# The Saga Pattern, from zero

## 1. The problem

You plan a birthday party. You book a hall. Then you order the food. Then the food shop calls: "Sorry, we cannot do it."

Now you have a hall and no food. Nobody will cancel the hall for you. **You** must call and cancel it.

A flight booking has the same problem:

1. Reserve a seat
2. Reserve a hotel room
3. Take the payment
4. Confirm the booking

If the payment fails, the seat and the room are still reserved. Somebody must give them back.

### Why one database transaction does not solve it

A **database transaction** is a group of changes that are saved all together, or not at all. If something fails, the database does a **rollback**: it removes all changes of the group.

In a small app with one database, this is perfect. Put all four steps in one transaction and you are done.

But in our project each step belongs to a different **service**. A service is a small program with its own job. Each service has its **own database**. A normal transaction lives inside **one** database. The payment database cannot roll back the flight database. It does not even know that it exists.

### The old answer: two-phase commit

**Two-phase commit** (2PC) is a way to make several databases commit together. A **coordinator** (the boss program) asks in two rounds:

1. **Prepare**: "Can you all save this?" Each database checks, **locks** the data, and answers yes or no. A lock means other users cannot change that data for now.
2. **Commit**: if everyone said yes, the boss says "save it". If anyone said no, the boss says "cancel it".

The big weakness is **blocking**. Imagine that a database said "yes", and then the boss crashes. The database may not save, because maybe another one said no. It may not cancel, because maybe the boss already told others to save. So it must **wait, and keep its locks**, until the boss comes back. Other users who need the same rows wait too.

There is a second problem. Every participant must support 2PC. Most payment companies and web APIs do not.

## 2. The simple idea

- Split the big job into small steps.
- Each step is a normal **local transaction**: a transaction inside one service's own database.
- Each step has an undo step, called a **compensating action** (or compensation).
- If a step fails, run the undo steps of the finished steps, in **reverse order**.

That is a **saga**. The name comes from a 1987 paper by Hector Garcia-Molina and Kenneth Salem.

A compensation is not a rollback. A rollback makes it look like nothing happened. A compensation is a **new action** that fixes the result. A refund does not delete the charge. Your bank statement shows both.

## 3. How it works, step by step

Who decides what comes next? There are two styles:

- **Orchestration**: one service, the **orchestrator**, tells each service what to do. Like the conductor of an orchestra.
- **Choreography**: there is no boss. Each service sends out an **event** ("seat reserved"), and the next service reacts to it. Like dancers who follow each other.

This project uses orchestration. The whole flow is in one place, so it is easy to see, save and restart.

| Step | Service | Compensation |
|---|---|---|
| 1. Reserve seat | flight | Release seat |
| 2. Reserve hotel | hotel | Release hotel |
| 3. Charge payment | payment | Refund payment |
| 4. Confirm | hotel, then flight | None. The ticket is final |

When the payment is refused:

```mermaid
sequenceDiagram
    participant U as User
    participant O as Orchestrator
    participant D as Orchestrator DB
    participant F as Flight
    participant H as Hotel
    participant P as Payment

    U->>O: Book a trip
    O->>D: Save the new saga
    O-->>U: Accepted, here is the booking id
    O->>D: Save "seat: RUNNING"
    O->>F: Hold a seat
    F-->>O: OK
    O->>D: Save "seat: DONE"
    O->>D: Save "hotel: RUNNING"
    O->>H: Hold a room
    H-->>O: OK
    O->>D: Save "hotel: DONE"
    O->>D: Save "payment: RUNNING"
    O->>P: Charge
    P-->>O: Refused
    O->>D: Save "payment: FAILED", saga: COMPENSATING
    Note over O,P: Undo in reverse order
    O->>H: Release the room
    H-->>O: OK
    O->>D: Save "hotel: UNDONE"
    O->>F: Release the seat
    F-->>O: OK
    O->>D: Save "seat: UNDONE", then saga: CANCELLED
```

### The order of the steps is a design decision

Some actions cannot be undone. You cannot "un-send" an email. In our project, an issued ticket cannot be undone by the saga. So these steps go **last**. When they run, everything that could say no has already said yes.

The step after which there is no way back is called the **pivot**. In our project it is the last call: the flight service issues the ticket. Inside the Confirm step we confirm the hotel first, because a confirmed room can still be released. The ticket is the very last call.

## 4. How our code does it

### The steps are a list

`backend/src/orchestrator/steps.ts` describes the four steps. Each one has `run`, `isDone` (asks the service what happened) and `undo`:

```ts
name: 'payment',
doing: 'Charge payment', done: 'Payment charged', undone: 'Payment refunded',
run: (saga, options) =>
  post(`${paymentUrl}/payments`, { bookingId: saga.id, amount: saga.amount }, options),
```

### The state machine

A **state machine** is a program that is always in one known state and moves between them by clear rules. Ours is in `backend/src/orchestrator/engine.ts`. The states are in `types.ts`:

```mermaid
stateDiagram-v2
    [*] --> RUNNING
    RUNNING --> CONFIRMED: all steps done
    RUNNING --> COMPENSATING: a step failed
    COMPENSATING --> CANCELLED: all undone
    COMPENSATING --> NEEDS_HUMAN: an undo keeps failing
    RUNNING --> NEEDS_HUMAN: confirm gives no clear answer
    NEEDS_HUMAN --> COMPENSATING: human retries the undo
    NEEDS_HUMAN --> RUNNING: human retries the confirm
```

Going backward is one line. `findLast` gives us the reverse order:

```ts
const next = saga.steps.findLast((step) => NEEDS_UNDO.includes(step.status));
```

### Save first, then call

The state is in Postgres, not in memory. Before each call we save "I am about to do this":

```ts
step.status = 'RUNNING';
step.attempts++;
await this.store.save(saga, step, 'info', `${definition.doing} (try ${step.attempts})`);
```

After a crash, `RUNNING` tells us: "a request may be out there, go and check". If we saved only after the call, we could forget that we ever sent it.

### Idempotency keys

**Idempotent** means: doing it twice has the same result as doing it once. An **idempotency key** is a unique name for one action. We send the same key on every try, for example `BK-1234ABCD:payment`. The undo has its own key: `BK-1234ABCD:payment:undo`.

The service saves the key and does the work in **one local transaction** (`backend/src/shared/idempotency.ts`):

```ts
const claim = await tx.query(
  'INSERT INTO idempotency_keys (key) VALUES ($1) ON CONFLICT DO NOTHING', [key]);
```

If the key is already there, the service does no work. It sends back the saved answer. If two equal requests come at the same moment, the second one waits until the first is finished, and then gets the same answer.

### Files to know

| File | Job |
|---|---|
| `orchestrator/steps.ts` | What each step does, and how to undo it |
| `orchestrator/engine.ts` | The state machine: forward, retry, undo |
| `orchestrator/store.ts` | All SQL for the saved saga |
| `orchestrator/worker.ts` | Finds unfinished sagas, also after a crash |
| `orchestrator/client.ts` | HTTP calls: timeout, and which errors are permanent |
| `services/inventory.ts` | Hold, confirm, release (seats and rooms) |
| `services/payment.ts` | Charge, refund, and the money history |
| `shared/idempotency.ts` | Same key, one time work |

## 5. What happens when things fail

### Two kinds of errors

- **Permanent error**: the service clearly says no. Sold out. Card refused. Trying again will not help. We start the undo at once.
- **Retryable error**: a timeout, a network problem, or a 5xx answer ("I have a problem"). It may work in a moment. We try again.

Between tries we wait longer each time. This is **exponential backoff**. We also add a small random part, called **jitter**, so that many bookings do not all retry at the same moment.

### A timeout does not mean "failed"

A **timeout** means only: "I stopped waiting". The payment may be done, and only the answer was late. If you undo now, you cancel a paid booking. If you charge again without a key, you may take the money twice.

So after an unclear result, the orchestrator **asks first**:

```ts
if (outcomeUnknown && (await this.checkIfDone(saga, definition))) {
```

If the payment service says "CHARGED", we continue. If it does not know the payment, we send it again with the same key.

What if there is still no clear answer after 3 tries? Then we go backward, and we undo the unclear step **too**. If nothing was charged, the refund does nothing except leave a `CANCELLED` marker. This marker matters. If the old charge request arrives very late, the service sees the marker and refuses it.

### The orchestrator dies in the middle

1. The payment service takes the money. The orchestrator dies before it can save that.
2. The database still says `payment: RUNNING`.
3. The orchestrator starts again. It finds the unfinished saga.
4. The step is `RUNNING`, so it asks the payment service: did this happen? Answer: `CHARGED`.
5. It saves `DONE` and goes on to Confirm. One charge. The seat is still ours.

A new booking and a booking after a crash use exactly the same code. There is no special recovery path that nobody tests.

### The compensation fails too

An undo may not just be skipped, because then a seat or money is lost. So we retry it, with the same key. After 4 tries we stop. The booking becomes `NEEDS_HUMAN`, and the dashboard shows it in red. A person fixes the problem and presses "try again". In a real company this would also send an alert.

If the **Confirm** step gives no clear answer, we do not undo. The ticket may be issued already, and we cannot take that back. So this also goes to a human, who continues it **forward**.

## 6. What changes with many servers and many users

### Many users: the last seat

50 bookings can want the last seat at the same moment. A wrong solution is: read "1 seat free", then write "0 seats free". Two bookings can both read 1. This is a **race condition**: the result depends on who is faster.

We check and change in one statement:

```sql
UPDATE stock SET free = free - 1 WHERE id = $1 AND free > 0
```

The database lets only one update at a time change this row. One booking wins. The other 49 change zero rows and get "sold out".

### Missing isolation

Database people use the word **ACID** for four promises of a transaction. The "I" is **isolation**: other users do not see your half-finished work. A saga does **not** have this. Between step 1 and step 4, others can see that the seat is gone, even if the booking is cancelled 5 seconds later.

We cannot remove this problem, but we can make it safe. The seat is first only `HELD` (pending). It is not sold yet. Everybody can see that it may come back. Only the last step makes it `CONFIRMED`. This is called a **semantic lock**: a lock that is a normal value in your data, not a database lock. No database transaction stays open while we wait.

A small unfairness stays. Booking A holds the last seat. Booking B is told "sold out". Then A's payment fails and the seat is free again. B is already gone. Real systems use a waiting list, or just accept it.

### Many servers

If we run three orchestrators, two could work on the same saga. To stop this, an orchestrator takes a **lease**: "this booking is mine for 4 seconds". While it is alive, it renews the lease again and again. If it dies, the lease ends, and another orchestrator takes the booking.

```sql
ORDER BY created_at LIMIT $1 FOR UPDATE SKIP LOCKED
```

`SKIP LOCKED` lets each server take different bookings without waiting for the others.

What if a server was only frozen, and wakes up after its lease ended? Every save checks `lease_owner`, so its save is refused. It may still send one old request, but the idempotency key makes that harmless.

You can try it: `docker compose up -d --scale orchestrator=3`, then crash one.

## 7. When to use it, and when not

**Use a saga when**
- one business job touches several services, each with its own database
- each step can be undone, or can be placed last
- it is OK that the data is only correct at the end (**eventual consistency**)

**Do not use it when**
- all data is in one database. Use a normal transaction. It is simpler and safer
- other users must never see a half-finished state
- you split your app into services only because it is popular. Maybe they should be one service

| | One local transaction | Two-phase commit | Saga: orchestration | Saga: choreography |
|---|---|---|---|---|
| Several databases | No | Yes, if all support it | Yes | Yes |
| Other users see half-finished work | No | Normally no | Yes | Yes |
| Holds database locks across services | No | Yes | No | No |
| If the coordinator dies | No coordinator | Prepared databases wait with locks | Sagas pause and continue later | No coordinator |
| How it goes back | Rollback | Rollback | Compensations | Compensations |
| Easy to see the full flow | Yes | Yes | Yes, in one place | Hard, spread over services |
| Good for | One database | A few databases that you own | Flows with several steps and rules | Short, simple flows |

There is also **TCC** (Try, Confirm, Cancel). First every service **tries** (holds something), then all **confirm** or all **cancel**. Our seat and hotel steps work in this way: hold, confirm, release. The payment does not. It is a real charge, with a refund as its undo.

## 8. Common mistakes and wrong beliefs

- **"A saga is a distributed ACID transaction."** No. It has no isolation. Others can see the middle.
- **"Compensation is a rollback."** No. It is a new action, and it can fail.
- **"Timeout means it failed."** No. It means you do not know. Check first.
- **"Idempotency keys make the network deliver exactly once."** No. A request can arrive twice. The key makes the second one harmless.
- **"Retry everything."** No. A refused card stays refused.
- **A new key on every retry.** Then the service thinks it is a new payment.
- **State only in memory.** After a restart, nobody knows about the half-finished booking.
- **Steps that cannot be undone in the middle.** Put them last.
- **"The orchestrator is a single point of failure."** Only if you run one. The state is in the database, so another copy can continue. But the database itself must then be reliable.

## 9. Interview questions

**1. Why not use one database transaction for all services?**
A normal transaction works inside one database. Each service has its own database, so no single one can commit or roll back all of them.

**2. What is wrong with two-phase commit?**
It can block. If the coordinator dies after the databases said "yes", they must keep their locks and wait. Also, many systems, such as payment APIs, do not support it.

**3. Orchestration or choreography?**
Orchestration has one service that controls the flow. It is easier to follow and debug. Choreography uses events and has no central controller. It is fine for short flows, but hard to follow when there are many steps. I chose orchestration because I wanted the state in one place.

**4. The payment call timed out. What do you do?**
I do not know if the money was taken. So I ask the payment service for the status. If it was charged, I continue. If not, I retry with the same idempotency key.

**5. What if a compensation fails?**
I retry it with backoff and the same key. After a limit, I mark the booking for a human. I never ignore it.

**6. How do you avoid a double charge when the orchestrator crashes?**
I save the step as RUNNING before the call. After the restart I ask the payment service if it happened. And if a request is sent twice, the idempotency key means the money is taken only once.

**7. A saga has no isolation. How do you handle that?**
I use a pending state. A seat is first HELD, and becomes CONFIRMED only at the end. And I change the seat count with one atomic UPDATE, so the last seat is never sold twice.

**8. How do you decide the order of the steps?**
Steps that can be undone go first. The step that cannot be undone goes last, when nothing else can say no.

## 10. Read this just before recording

1. One booking uses several services, and each has its own database.
2. One database transaction cannot cover them all.
3. Two-phase commit can, but it can block and hold locks.
4. A saga is a list of local transactions, each with an undo.
5. If a step fails, the finished steps are undone in reverse.
6. The orchestrator saves its state before every call.
7. After a crash, it reads the saved state and continues.
8. A timeout means "I do not know". Check, then decide.
9. Idempotency keys make retries safe, so there is no double charge.
10. If an undo keeps failing, a human gets it. The ticket goes last because it cannot be undone.
