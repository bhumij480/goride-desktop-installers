# GoRiDE in Biratnagar

**Proposed first promise** — Pick a meeting point, see what you’ll pay, and know when a driver has accepted. Getting back takes one tap to start a return trip and one review before it goes out.

Start with repeat trips around Traffic Chowk and Koshi Hospital. Treat these as candidate meeting points from GoRiDE’s existing place list. Confirm the exact public entrances with riders and drivers before promoting either. Test the airport separately because a map reference point can be far from the permitted pickup area.

## Why this bet

| Evidence | What to test in Biratnagar |
| --- | --- |
| [Pathao’s Nepal expansion announcement](https://pathao.com/np/blog/pathao-rides-all-over-nepal/?lang=en) includes Biratnagar. | A new app needs a specific reason for riders to open it a second time. Test a dependable return trip on a familiar route. |
| [inDrive Nepal](https://indrive.com/en-np/city-rides) lets riders and drivers agree on the fare. [Yango Nepal](https://yango.com/en_np/) presents an upfront price and tracking. | Show the passenger price and driver earnings before either commits. Ask both sides whether the price works on routes with detours. |
| [The Kathmandu Post](https://kathmandupost.com/money/2025/09/23/passengers-complain-of-overcharging-rude-riders-delays-on-ride-hailing-apps) reported riders seeing nearby vehicles without getting a ride, unexpected prices and difficult evening returns. | Measure successful pickups by time of day. Distinguish a search, a live offer and a confirmed driver. |

The reporting concerns Kathmandu. These sources establish competitor features and problems worth investigating. They give no Biratnagar conversion rates, driver supply estimates or proof of local demand.

## Run a two-week pilot

1. **Days 1–2, walk the route.** A local lead interviews 12 adult riders and 6 approved drivers separately across both ends, including evening commuters. Ask about the last failed trip, actual wait, fare paid, pickup landmark and reason to switch apps. Walk each proposed meeting point in daylight and at dusk. Record only aggregate counts and ordinary public landmarks. Confirm a staffed incident contact, driver eligibility, pickup permissions and local operating requirements before public rides.
2. **Days 3–7, concentrate supply.** Invite a small group of approved drivers for 08:00–10:00 and 16:00–19:00 Nepal time. Pick the best-supported vehicle class first. Have a coordinator check driver coverage at the start of each window. Share the booking link with consenting participants on site only when coverage exists. Count attempts, quotes seen, abandoned forms, lost GPS fixes and requests by hand. The database starts at submitted requests.
3. **Days 8–14, test the return.** For comparable evening windows alternate a short demonstration of Return trip with normal onboarding. Count successful return bookings, time to prepare the draft and wrong-pin corrections. Check whether a screen reader user and a rider who denies GPS can both finish. Compare matched windows by vehicle and driver availability. Keep pricing the same. Small samples are directional.
4. **Day 15, decide.** Review the first week’s seven-day repeats and both weeks’ dispatch results. Wait for the second week’s full follow-up before comparing repeat rates. If the evening group misses pickups, shift driver hours before adding a zone. If riders struggle to select pins, verify and add the five most requested entrances and their local Nepali spellings. If drivers regularly lose money on detours, test server-calculated route pricing against completed-trip costs before changing the tariff.

## What would justify expansion?

These are proposed decision thresholds, not reported results. Collect at least 100 requests and 30 first-time completers with seven full days of follow-up. Report counts alongside percentages and separate morning from evening. Continue the pilot if the sample is too small.

| Measure | Pilot target | How to interpret it |
| --- | --- | --- |
| Requests accepted within 90 seconds | ≥80% | Count all requests, including cancellations. Check the share with no offer if the target is missed. |
| Completed requests | ≥75% | Compare with the acceptance rate to identify pickup failures. |
| Repeat within seven days of the first completion | ≥25% | Count each eligible passenger once. Review later cohorts after their observation window closes. |
| Displayed price vs saved fare vs amount paid | Zero unexplained differences | Audit receipts with consent. GoRiDE records the fare and does not settle cash or external digital payments. |
| Driver economics | At least the local alternative in comparable hours | Compare after-fee earnings less fuel and other operating costs per **online** hour, including empty pickup time. Ask drivers for shift totals. The database alone cannot measure this. |

Stop expansion for an unresolved serious safety incident, a repeated fare discrepancy or a decline in driver economics. Track unfilled requests and cancellations alongside completions so a shorter wait among successful trips cannot hide worse availability.

## Operator tools

Run [the read-only pilot report](biratnagar-pilot.sql) with an authorized reporting role. It uses the last 14 complete Nepal calendar days by default. It returns counts and aggregates without names, numbers, messages or exact coordinates. Run it on a pilot-only dataset or compare against the field tally. The app has no campaign identifier, so the report includes all traffic in the selected period.

The booking flow uses the existing straight-line tariff. For the current Traffic Chowk and airport reference pins, the distance is about 3.16 km. A bike costs NPR 88, an auto NPR 121 and a car NPR 208. The driver receives NPR 187 for the car trip before operating expenses. This is a software example, not a market price survey. The road estimate can change without changing the quote. The rider must confirm both stops and the server recalculates the fare.
