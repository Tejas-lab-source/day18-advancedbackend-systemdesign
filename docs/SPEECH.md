# Speech

Word count: 219 words (about 1.5 minutes)

## Full version

You book a trip. The seat is reserved. The hotel is reserved. Then your payment fails. Who gives the seat back?

In a small app, one database transaction can cancel everything. But here, flight, hotel and payment are separate services. Each one has its own database. One normal transaction cannot cover them all.

The Saga pattern helps here. Think of planning a party. You book a hall, then you order food. If the food shop says no, you call the hall and cancel it. So every step has an undo step.

I built this as a flight booking project. One service, the orchestrator, runs the steps in order. It saves every step in a database.

Now I make the payment fail. Watch. First the hotel is released. Then the seat. It goes in reverse.

Next, I kill the orchestrator just after the money is taken. The booking stops in the middle. After the restart, it reads the saved state. It asks the payment service, did you already take the money? The answer is yes. So it does not charge again.

Now fifty bookings want one last seat. Only one gets it. And with more servers, if one dies, another can continue its work.

I learned one big thing. A timeout does not mean it failed. Check first, then undo.

## 30-second version

Word count: 81 words

You book a trip, but the payment fails. Who gives the seat back?

Each service has its own database, so one transaction cannot fix it. The Saga pattern gives every step an undo step.

Here the payment fails. The hotel is released, then the seat.

Now I kill the main service right after the charge. It restarts, reads the saved state, and finishes the booking. The customer pays only once.

My lesson: a timeout does not mean it failed. Check first.
