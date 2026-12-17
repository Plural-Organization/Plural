# ADR 0042: an organization pays for the people who share

Status: accepted

## Context

The hub has had plans and limits since ADR 0023, and nothing to pay with: every organization is free after its trial. A team has to be able to pay, and Plural has to be able to give a plan to someone without payment.

## Decision

- **Polar is the merchant of record.** It sells, takes the card, works out the tax and sends the invoices. Neither the app nor the hub sees a card. Both only open Polar's pages.
- **One place is one contributor.** A guest is free. The number paid for follows the number of contributors: the hub sets it within a minute or so of a change, and nobody edits it by hand. One place is the least.
- **Places are units, not Polar's seats.** A seat there waits for a person to claim it. Who shares is already the hub's to say.
- **Monthly changes go on the next invoice; yearly ones are charged at once,** because the next yearly invoice may be a year away. After a refused charge the hub waits six hours.
- **The payer is a person.** Polar's customer is the account that paid, and the subscription names the organization. Only the owner can start paying. Only the payer sees the card and the invoices, also after the organization has a new owner.
- **The hub decides access, from dates.** A subscription, a plan given by staff and the trial are kept apart, so none overwrites another. The wire says which one applies (`source`) and until when.
  - A subscription gives access until its period ends, and seven days more if it was to renew. A failed payment also leaves seven days. So access ends by itself if Polar is never heard from again.
- **A webhook is only a hint.** The hub checks its signature, then asks Polar what the subscription is now. Messages may repeat, be late or come out of order. Each subscription is also asked about once a day.
- **What renews cannot be orphaned.** Deleting the organization, or the account that pays, is refused with `409 subscription_active` until the subscription is cancelled.
- **Staff give plans on a page of the accounts service.** Who is staff is in its settings, by account id, and nothing in the service can change it. Each change is recorded with who made it and why.
- **A hub without payment settings works as before,** and says so with `available: false`.

## Consequences

- The app shows the price, but Polar charges what its product says. They are changed together.
- The app learns of a payment by asking again: when its window comes back to the front, and every 15 seconds while the plan is shown.
- If the organization has a new owner, the old one goes on paying until they cancel. The new owner can then subscribe.
- When a subscription ends, nothing is removed. Whoever already shares goes on, and the free limits apply to what is added.
- History length and the limits on storage, pages and connectors are not enforced by plan yet.
