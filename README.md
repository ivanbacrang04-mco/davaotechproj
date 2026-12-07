# CIRCUIT ENTHUSIAST COMPUTER STORE

Full-stack e-commerce platform featuring separate Customer Storefront and Private Admin Dashboard interfaces backed by a centralized normalized SQL database and PayMongo online payment integration.

## Architecture Overview

- **Customer Storefront (`/`)**: Product catalog across 4 departments & 27 hardware categories, Product Detail Pages with specifications/reviews/comparison, Interactive Custom PC Builder with compatibility & wattage validation, Cart & Checkout, PayMongo Checkout integration (GCash, Maya, Credit Card, Debit Card, QR Ph), Customer Account, and Order Tracking.
- **Private Admin Console (`/admin` & `/admin/login`)**: Role-based access control (Super Admin, Admin, Sales Staff, Inventory Staff, Payment Staff), Real-time Overview & Daily/Weekly/Monthly/Yearly Revenue Charts, Product Management, Inventory Stock-In/Out & Logs, Order Fulfillment & PDF Invoices, PayMongo Payment Verification & Refunds, Promotions & Coupons, PDF/Excel/CSV Reports, Staff Management, Store Settings, and Audit Logs.

## Environment Variables

Copy `.env.example` and configure secrets via your runtime Secrets manager:

- `PAYMONGO_SECRET_KEY`: PayMongo server-side secret key (`sk_test_...` for development, `sk_live_...` after merchant activation). Never expose this to frontend JavaScript.
- `PAYMONGO_PUBLIC_KEY`: PayMongo public key.
- `PAYMONGO_WEBHOOK_SECRET`: Webhook signing secret from PayMongo Dashboard (`whsk_...`).
- `PAYMONGO_MODE`: `test` or `live`.
- `ADMIN_PASSCODE`: Optional environment passcode override for Super Admin login.
- `AUTH_TOKEN_SECRET`: Optional HMAC signing secret for Bearer session tokens.
- `DB_PATH`: SQLite database path (defaults to `./data/circuit_enthusiast.db`).

## Database Migrations

- Active runtime SQLite schema: `migrations/001_schema_sqlite.sql` (auto-initialized on server boot).
- PostgreSQL reference migration (30 normalized tables): `migrations/001_schema_postgres.sql`.

## Admin Setup Instructions

1. Navigate to `/admin/login`.
2. On first run (when no Super Admin exists and `ADMIN_PASSCODE` is unset), complete the inline **Claim Super Admin Account** form to securely hash and store your owner credentials (`scrypt`).
3. Inside `/admin` -> **Staff & Roles**, Super Admins and Admins can provision additional staff accounts (`Admin`, `Sales Staff`, `Inventory Staff`, `Payment Staff`).

## PayMongo Integration & Webhook Setup

1. Set `PAYMONGO_SECRET_KEY` and `PAYMONGO_WEBHOOK_SECRET` in server environment variables.
2. Register your webhook URL in PayMongo Developer Dashboard:
   `https://<your-domain>/api/payments/paymongo/webhook`
   Events: `checkout_session.payment.paid`, `payment.paid`, `payment.failed`, `checkout_session.cancelled`.
3. When `PAYMONGO_SECRET_KEY` is not yet configured, checkout routes to the built-in **PayMongo Sandbox Checkout Simulator** (`/paymongo-sandbox/:sessionId`) which emits HMAC-signed webhook payloads and marks records as `Simulated`.

## Key API Endpoints

- `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/admin/bootstrap`
- `GET /api/products`, `GET /api/products/:slug`, `GET /api/categories`, `GET /api/brands`
- `POST /api/checkout`, `POST /api/payments/paymongo/webhook`, `POST /api/payments/verify-order/:orderNumber`
- `GET /api/orders/track/:orderNumber`, `POST /api/inquiries`
- `GET /api/admin/overview`, `/api/admin/products`, `/api/admin/inventory`, `/api/admin/orders`, `/api/admin/payments`, `/api/admin/reports`, `/api/admin/staff`, `/api/admin/settings`

## Commands

```bash
npm install
npm run dev      # Starts Express + Vite on port 3000
npm run lint     # TypeScript type check (tsc --noEmit)
npm run build    # Production Vite build
```
