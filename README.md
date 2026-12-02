# Common Basket

Common Basket groups orders for everyday essentials by neighborhood pickup point. Customers can shop from their assigned warehouse, follow pickup progress, and see their final delivery fee and wallet credit after trip settlement. Staff use the Operations screens to manage stock, prepare batches, dispatch trips, and resolve exceptions.

The React app lives in `client` and the Express API in `server`. Use the [demo script](docs/demo-script.md) for setup, the presentation walkthrough, and the deployed payment check.

## Submission details

| Item | Details |
| --- | --- |
| Course | CS1237 Full Stack Application Development |
| Repository | [Common Basket on GitHub](https://github.com/madhavgargagra/common-basket) |
| Live frontend | [Common Basket storefront](https://common-basket-swart.vercel.app) |
| Live backend | [Common Basket API health](https://common-basket-api.onrender.com/api/health) |

| Team member | Contributions |
| --- | --- |
| Add name | Add work contributed |
| Add name | Add work contributed |
| Add name | Add work contributed |

The demo uses a customer, an admin, a warehouse manager, and a driver. Use dedicated demo accounts with synthetic data and share their sign-in details with the evaluator through the course’s agreed channel. Keep real accounts, provider credentials, and environment files private.

## Tech stack

- **Frontend** — React, React Router, Vite, and Context for session and basket state.
- **Backend** — Node.js, Express, Zod input validation, bcrypt password hashes, and JWT access tokens with rotating refresh cookies.
- **Data** — MongoDB Atlas and Mongoose, including transactions and a geospatial index for pickup points.
- **Integrations** — Razorpay Test Mode for payments, Cloudinary for private receipts, Socket.IO for live updates, and Redis with BullMQ for background jobs.

## MVC architecture

React screens in `client/src` are the views. They call the Express API and render the JSON responses for customers and staff.

- `server/src/routes` maps HTTP methods and paths to controllers and applies authentication, authorization, rate limits, and upload middleware.
- `server/src/controllers` validates incoming data, coordinates database and service calls, and returns JSON responses.
- `server/src/models` defines the MongoDB documents and indexes with Mongoose.
- `server/src/services` holds shared operations such as checkout, payments, notifications, and session handling. `server/src/middleware` contains reusable request guards.

For example, placing an order goes from the React checkout to `POST /api/orders`, then to the orders controller. The controller calls the order service, which uses the Mongoose models to reserve stock and save the order.

## Advanced features

| Feature | Why it matters | How it works |
| --- | --- | --- |
| Socket.IO live updates | Shop stock, batch progress, order status, wallet activity, operations screens and notification pop-ups update without a page reload. | Authenticated sockets receive scoped change signals. The UI fetches current data through the API. |
| Redis and BullMQ jobs | Reservation expiry, late-batch reminders, and queued refunds can run independently of a browser session. | BullMQ runs scheduled jobs backed by Redis. The database records pending work and the refund processor uses idempotency keys for retries. |

## Local setup

Use Node.js 22.12 or newer and a MongoDB replica set such as Atlas. Inventory updates and their audit records use MongoDB transactions. A dedicated development database within your cluster keeps sample data separate.

```powershell
Copy-Item server/.env.example server/.env
npm.cmd --prefix server ci
npm.cmd --prefix client ci
```

Fill in `MONGODB_URI`, `ADMIN_PHONE`, `ADMIN_PASSWORD`, and `JWT_SECRET` in `server/.env`. Choose an admin password of at least 12 characters and at most 72 UTF-8 bytes. Generate the JWT secret with this command.

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

```powershell
npm.cmd --prefix server run seed:admin
npm.cmd --prefix server run dev
```

In a second terminal, run `npm.cmd --prefix client run dev` and open the URL printed by Vite. The storefront and the original API test page at `/demo.html` use its local API proxy.

### Accounts

Sign in with the seeded admin phone and password. New customers register with a phone number and password, and admins create staff accounts with an initial password. Phone numbers identify accounts and are self-reported at customer registration. Passwords use bcrypt and the application uses JWT sessions. Keep bootstrap passwords private and remove `ADMIN_PASSWORD` from the environment after seeding. Running the seed again preserves an admin's existing password.

If you used the earlier SMS sign-in, rerun the admin seed to set a password on the existing admin. Use `PATCH /api/admin/staff/:id` with a password to enroll existing staff. For an existing customer, first verify their identity independently, then set `LEGACY_CUSTOMER_PHONE` and `LEGACY_CUSTOMER_PASSWORD` in your local environment and run `npm.cmd --prefix server run migrate:customer-password`. This enrolls only an active customer account without a password, preserves its orders and profile, and invalidates its old sessions. Remove the temporary variables afterward. Users can change their own password after signing in.

### Optional Android SMS demo

The [Android gateway setup](android-gateway/README.md) covers the local Tailscale demo and the hosted SMS pilot. Password sign-in is available to all registered users. SMS sign-in is available only to registered customers on your test allowlist.

### Payments, jobs and receipts

- Add `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` from a Razorpay test account. Enable automatic capture. The storefront opens Checkout using the gateway order created by Express. Its payment-status button reads the server’s verified result. [Razorpay integration](https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/integration-steps/)
- Set `REDIS_URL` to a Redis connection that supports BullMQ, including `rediss://` when the service uses TLS. BullMQ scans for expired reservations, overdue batches, and pending gateway refunds. It processes each stored refund with an idempotency key. Without Redis, those scheduled jobs are disabled.
- Set `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and `CLOUDINARY_API_SECRET` for authenticated receipt uploads. Drivers submit one PNG or JPEG image up to 3 MB. Admins and the assigned driver request a short-lived receipt link.

## Deployment and payment verification

| Project | Root directory | Commands and settings |
| --- | --- | --- |
| Express web service | `server` | Install with `npm ci`, start with `npm start`, and use `/api/health` as the health check. Set `NODE_ENV=production` and use the port supplied by the host. |
| Vite static site | `client` | Install with `npm ci`, build with `npm run build`, and publish `dist`. Set `VITE_API_URL` to the HTTPS backend origin without `/api`. |

1. Set the backend’s `CLIENT_ORIGIN` to the exact HTTPS storefront origin. Configure the secrets listed in [the server environment example](server/.env.example) through the hosting dashboard. Leave the SMS settings at their defaults for password-only sign-in. To enable SMS for an allowlist of registered test customers, follow the [hosted pilot setup](android-gateway/README.md#hosted-pilot).
2. Configure the frontend to serve `index.html` for direct visits to React routes such as `/orders/:orderId` and `/operations/trips`. Verify that built assets and the existing `/demo.html` load as files. [Vercel’s Vite deployment guide](https://vercel.com/docs/frameworks/frontend/vite#using-vite-to-make-spas)
3. Prefer same-site HTTPS hosts for the frontend and backend. If the two hosts are on different sites, the refresh cookie requires `COOKIE_SAME_SITE=none` in production and a browser that permits that cookie. Verify sign-in again after a reload. Configure `TRUST_PROXY_HOPS` for the actual host proxy chain. Check both `/api/health` and Socket.IO on the deployed backend. [Render health checks](https://render.com/docs/health-checks) · [Render WebSocket support](https://render.com/docs/websocket)
4. In Razorpay **Test Mode**, point the `payment.captured` webhook at `https://<backend-host>/api/payments/webhook`. Its signing secret must match `RAZORPAY_WEBHOOK_SECRET` on the backend. Place a small test order with a nonzero amount due, check that the webhook delivery returned `2xx`, and confirm the order shows **Paid** in the storefront. [Razorpay webhook setup](https://razorpay.com/docs/webhooks/setup-edit-payments/) · [Razorpay webhook testing](https://razorpay.com/docs/webhooks/validate-test/)

### How the backend fits together

```mermaid
flowchart LR
    Client[React storefront and operations] -->|REST and Socket.IO| API[Express API]
    API -->|Mongoose and transactions| Mongo[(MongoDB)]
    API -->|Test checkout and refunds| Razorpay[Razorpay]
    Razorpay -->|Signed webhook| API
    API -->|Private receipt upload| Cloudinary[Cloudinary]
    Jobs[BullMQ worker] --> Redis[(Redis)]
    Jobs -->|Reservation expiry and pending refunds| Mongo
    Jobs -->|Submit refunds| Razorpay
```

Users have one role. Customer addresses map to pickup points by pincode. A pickup point belongs to a warehouse, whose inventory links products to stock quantities. Orders store pricing, address and pickup-point snapshots. A paid order joins one batch, a batch joins one trip, and the trip groups batches into stops. Expenses belong to trips. Each settlement links one trip to one eligible customer, and a dispute points to that customer's settlement.

```mermaid
erDiagram
    USER ||--o{ ORDER : places
    USER ||--o| WALLET : owns
    WAREHOUSE ||--o{ PICKUP_POINT : serves
    WAREHOUSE ||--o{ INVENTORY : stocks
    PRODUCT ||--o{ INVENTORY : appears_in
    CATEGORY ||--o{ PRODUCT : groups
    PICKUP_POINT ||--o{ BATCH : aggregates
    BATCH o|--o{ ORDER : groups
    TRIP o|--o{ BATCH : carries
    TRIP ||--o{ EXPENSE : incurs
    TRIP ||--o{ SETTLEMENT : generates
    USER ||--o{ SETTLEMENT : receives
    SETTLEMENT ||--o| DISPUTE : may_have
```

1. **Identity and pickup assignment.** Express verifies a bcrypt-hashed password and issues a JWT with a rotating refresh cookie. MongoDB enforces unique active pincodes, so customer onboarding can assign exactly one pickup point.
2. **Commerce and batching.** Reservations last up to five minutes. Reservation, optional wallet debit, payment confirmation and opening or locking a batch use MongoDB transactions. Count-based batch thresholds count each customer once. A Razorpay webhook is verified against the raw request body. The payment ID prevents replay from creating another paid order. If a second checkout quoted a zero delivery fee and another payment closes that batch first, the stale checkout is refunded and the customer starts a fresh checkout for the next batch.
3. **Fulfilment.** Admin confirms accessibility. The trip planner finds nearby points using the geospatial index and orders the stops by nearest neighbour. The estimate uses straight-line distance. The driver opens a timed pickup window and records a collection with its order code.
4. **Settlement.** Approved expenses are allocated once per eligible customer, in integer paise. When division leaves leftover paise, the earliest eligible customers receive one extra paise of the actual share until the total balances. The charged share stays within the delivery fee cap.
5. **Advanced features.** Socket.IO broadcasts batch counts to customers at that pickup point and order changes to the individual customer. Redis and BullMQ run reservation expiry, wait notices and gateway refunds independently of the HTTP request.

## Try the API

1. Sign in as the seeded admin. In the demo's Admin API form, send a `POST /admin/warehouses` with `{"name":"Central Warehouse","address":"Warehouse Road"}`. Copy the returned `_id`.
2. Send a `POST /admin/pickup-points` with the body below, substituting the warehouse ID. GeoJSON coordinates use longitude before latitude. Money uses integer paise.
3. Sign out and sign in with a different phone number. Save a profile with pincode `302026`. The response should show the pickup point. Try a different pincode to see the unserved-area response.
4. Create a category and product using the admin endpoints. Create an inventory entry through `POST /api/inventory` as admin or with the assigned warehouse manager's access token. The customer can now see goods stocked in that warehouse.

```json
{
  "name": "Campus Gate",
  "address": "Main entrance",
  "warehouseId": "replace-with-warehouse-id",
  "pincodes": ["302026"],
  "location": { "coordinates": [75.7, 26.8] },
  "thresholdConfig": { "metric": "CUSTOMERS", "value": 3 },
  "feeCapPaise": 6000,
  "baselineFeePaise": 8000
}
```

## API routes implemented

All paths below start with `/api`. Protected routes accept the access token as `Authorization: Bearer <token>`. The refresh and logout endpoints use the HTTP-only cookie and check the browser origin.

| Area | Routes |
| --- | --- |
| Authentication | `POST /auth/register`, `/auth/login`, `/auth/refresh`, `/auth/logout`, `/auth/password` |
| Profile | `GET /users/me`, `PATCH /users/me`, `PATCH /users/me/address`, `GET /pickup-points/me` |
| Availability | `GET /pickup-points/match?pincode=302026` |
| Admin | `GET` and `POST` for `/admin/warehouses`, `/admin/pickup-points`, `/admin/staff`, `/admin/categories`, and `/admin/products`. `PATCH` with an appended resource ID. `PATCH /admin/pickup-points/:id/accessibility`. `GET /admin/audit-logs`. |
| Catalogue | `GET /categories`, `GET /products`, `GET /products/:id` |
| Inventory | `GET /inventory`, `POST /inventory`, `PATCH /inventory/:id` |
| Checkout and returns | `POST /orders`, `GET /orders/my`, `GET /orders/:id`, `POST /orders/:id/reorder`, `POST /orders/:id/cancel`, `POST /orders/:id/receive-return` |
| Payments | `POST /payments/create`, `POST /payments/webhook`, `GET /payments/:orderId` |
| Batches | `GET /batches/current`, `GET /batches`, `GET /batches/:id`, `POST /batches/:id/trigger`, `POST /batches/:id/prepare`, `PATCH /batches/:id/picking`, `POST /batches/:id/unavailable` |
| Trips | `GET /trips`, `GET /trips/:id`, `POST /trips/plan`, `POST /trips/:id/confirm`, `POST /trips/:id/dispatch` |
| Stops | `GET /trips/:id/stops/:stopId/orders`, `PATCH /trips/:id/stops/:stopId`, `POST /trips/:id/stops/:stopId/verify-pickup`, `POST /trips/:id/stops/:stopId/report-inaccessible` |
| Expenses | `GET` and `POST /trips/:id/expenses`, `GET /trips/:id/expenses/:expenseId/receipt`, `POST /trips/:id/expenses/:expenseId/approve` |
| Settlement and wallet | `POST /trips/:id/settle`, `GET /settlements/my`, `GET /wallet`, `GET /wallet/transactions` |
| Notifications and disputes | `GET /notifications`, `PATCH /notifications/:id/read`, `POST /disputes`, `GET /disputes/my`, `GET /admin/disputes`, `GET` and `PATCH /admin/disputes/:id` |
| Operations | `GET /admin/dashboard`, `GET /admin/exceptions`, `GET` and `PATCH /admin/settings` |

Product creation takes `name`, `sku`, `categoryId`, and `pricePaise`, with optional `description` and `imageUrl`. Inventory creation takes `warehouseId`, `productId`, `available`, and `reason`, with optional `unavailable`. Inventory adjustments take `availableDelta`, `unavailableDelta`, and `reason`. Product listings support `search`, `categoryId`, `page`, and `limit`.

Registration and login take `{phone, password}`. Staff creation requires a password alongside the staff fields. Change your password using `{currentPassword, newPassword}` at `POST /auth/password`. Sign in again after a password change.

Checkout takes `{checkoutKey, useWallet, items: [{productId, quantity}]}`. Send the customer's wallet choice explicitly. Existing clients that omit `useWallet` keep automatic wallet credit. Generate a UUID for each new cart or wallet selection and reuse it when retrying that submission. Request gateway checkout with `{orderId}`. Status comes from the backend after payment verification.

Trip planning takes `{warehouseId, driverId, anchorPickupPointId, plannedAt}` with an ISO timestamp. Preparation accepts `{status}` with `PREPARING` or `READY_FOR_TRIP`. An unavailable item takes `{orderId, productId, unavailableQuantity}`, where the quantity is cumulative for the item. At a stop, the assigned driver can call customers with uncollected orders during active delivery. The driver sets `{status: "ARRIVED"}` and submits `{orderId, code}` to collect orders for that customer in the same batch with the matching code. Mark the stop `COMPLETED` after all handovers or after the pickup window. Warehouse staff confirm physical returns with `POST /orders/:id/receive-return` to make the stock available again.

Submit an expense as multipart form data with `description`, `amountPaise`, `submissionKey` (UUID), and `receipt`. Review it with `{status: "APPROVED"}` or `{status: "REJECTED"}`. The admin can settle a completed trip once all expenses have been reviewed. Disputes take `{settlementId, message}`.

Socket.IO uses `auth: {token}` on connection. Events include `batch:updated`, `order:updated`, `notification:new`, and `resource:changed`. On reconnect, the storefront reloads its open data and catches up with unread notices from the session.

## Verification

```powershell
npm.cmd --prefix server test
npm.cmd --prefix client run build
```

The integration suite uses a disposable MongoDB replica set. The initial run may download a MongoDB executable. It exercises the API using simulated external payment and receipt providers. Live Razorpay, Redis, Cloudinary and deployment require account-level configuration and their own smoke tests.
