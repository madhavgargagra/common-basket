# Common Basket demo script

## Deployed checks

| Check | Result |
| --- | --- |
| Admin sign-in | The Operations page stayed signed in after a browser refresh. |
| Razorpay Test Mode | A ₹10 test order reached **Paid** after checkout. |
| Redis and BullMQ | The scheduled jobs ran on Render and an unpaid test order reached **Expired**. |
| Cloudinary | A driver uploaded a receipt, the admin opened and approved it, and the driver's dashboard showed **Approved**. |
| Pickup and settlement | The deployed demo trip is dispatched. Finish pickup and settle the trip to complete this check. |

## Before presenting

- Open the deployed storefront and check the backend at `/api/health`. Sign in, refresh the browser, and confirm the session stays active. Open `/operations/trips` directly while signed in as admin to check that deep links work.
- Use dedicated demo accounts for the admin, warehouse manager, driver, and three customers. Assign the two staff accounts to one demo warehouse. Sign in with passwords for the deployed demo.
- Add stock for Hand Wash (₹89), Laundry Detergent (₹119), Potato Chips (₹30), and Rice (₹75). Give each customer a different served pincode in the same warehouse’s service area.
- Create three nearby pickup points as follows. Set a ₹60 delivery fee cap, an ₹80 standard delivery fee, and an order-count threshold of one for each point. Confirm accessibility shortly before planning the trip.

| Pickup point | Pincode | Latitude | Longitude | Accessibility |
| --- | --- | ---: | ---: | --- |
| Campus Gate | `302026` | 26.800 | 75.700 | Accessible |
| Library Entrance | `302027` | 26.802 | 75.702 | Accessible |
| Closed East Gate | `302028` | 26.804 | 75.704 | Inaccessible |

Use an isolated demo database so earlier orders don’t enter the route or change the settlement totals. Keep a synthetic JPG or PNG receipt ready for an ₹80 trip expense.

## Walkthrough

| Step | Role | Show in the app | Expected result |
| --- | --- | --- | --- |
| 1 | Customer | Check pincode `302026` on the homepage. Open the catalogue and add one of each sample product. | Campus Gate is assigned and the order contains four types of everyday essentials. |
| 2 | Customer | Reserve stock and complete Razorpay Test Mode checkout. Check the order status. Prepare one paid order for each of the other two pickup points as well. | The orders show **Paid** after webhook confirmation. With the demo threshold of one, each batch locks. |
| 3 | Warehouse manager | Open a batch from Notifications, start preparation, mark each available item packed, and mark each batch ready. | All three batches are ready for trip planning. |
| 4 | Admin | Open Trips. Plan from Campus Gate with the demo driver and a future planned time. Review the stops, confirm, and dispatch. Open Exceptions. | Campus Gate and Library Entrance are scheduled. Closed East Gate is held and has no pickup code. |
| 5 | Driver and customers | The driver opens the dispatch notice. At each accessible stop, mark arrival, show the countdown, verify the code from the customer’s order screen, and complete the stop. | Two orders are collected and the trip is completed. The third customer still sees that pickup is on hold. |
| 6 | Driver and admin | Upload the ₹80 sample receipt. Approve the expense as admin and settle the trip. | Two customers are included in the settlement. The held order stays out of this trip. |
| 7 | Customers | Open the delivered orders and follow the link to Wallet. | Each customer sees ₹60 initially paid, a ₹40 final share, ₹20 returned to their wallet, and ₹40 saved against the ₹80 standard fee. |

## Advanced features to demonstrate

- **Socket.IO** — For a separate pickup point or fresh batch, set the threshold to two orders. Keep two browsers signed in as different customers for that pickup point. Complete the first order and show the batch count updating in the other browser without a reload.
- **Redis and BullMQ** — Set a short reservation window on the isolated demo backend before recording this example. Reserve an item, leave the order unpaid, then show **Expired** and the unit back in stock after the scheduled job runs. Restore the intended reservation duration before the main demo.

## Deployed Razorpay check

1. Use the deployed frontend and backend from the README. Check that the storefront’s build points to the correct backend origin.
2. The Razorpay account owner sets the Test Mode webhook to `https://<backend-host>/api/payments/webhook`, selects `payment.captured`, and confirms the signing secret matches the backend environment. [Razorpay webhook setup](https://razorpay.com/docs/webhooks/setup-edit-payments/)
3. Use a test customer with an amount due after wallet credit. Complete a small **Test Mode** payment. Check the webhook delivery result in Razorpay and confirm that the same order moves from **Pending** to **Paid** in Common Basket. [Razorpay webhook testing](https://razorpay.com/docs/webhooks/validate-test/)
4. Use the recorded storefront and API URLs in the README. Confirm the team’s contributions and add the presentation PDF to `docs` before submission.
