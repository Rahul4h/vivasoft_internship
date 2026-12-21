# VivaOrder

A small order checkout sample built with React, TypeScript, ASP.NET Core, PostgreSQL, and Redis. It demonstrates idempotent order creation: retrying a checkout with the same key returns the original order instead of creating a duplicate.

## Requirements

- .NET 10 SDK
- Node.js and npm
- Docker Desktop (for local PostgreSQL and Redis)

## Run locally

1. Create a local password in the current PowerShell session, then write it to the ignored `.env` file for Compose:

   ```sh
   $securePassword = Read-Host "Local PostgreSQL password" -AsSecureString
   $passwordPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassword)
   try { $env:POSTGRES_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($passwordPointer) }
   finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($passwordPointer) }
   Set-Content -Path .env -Value "POSTGRES_PASSWORD=$env:POSTGRES_PASSWORD"
   ```

   You can also copy `.env.example` to `.env` and replace its placeholder. `.env` is ignored by Git.

2. Start the data services from the repository root:

   ```sh
   docker compose up -d
   ```

3. Set the API connection string from the same environment variable and start the API in that PowerShell session:

   ```sh
   $env:ConnectionStrings__Orders = "Host=localhost;Port=5432;Database=vivaorders;Username=viva;Password=$env:POSTGRES_PASSWORD"
   dotnet run --project backend/VivaOrder.Api --urls http://localhost:5080
   ```

4. Start the frontend in another terminal:

   ```sh
   cd frontend
   npm ci
   npm run dev
   ```

5. Open <http://localhost:5173>.

The API exits at startup if `ConnectionStrings__Orders` is missing. It has no embedded database password or fallback. Compose also requires `POSTGRES_PASSWORD`; it has no default. For deployment, provide both values through your hosting platform's secret manager, use a managed database, and never commit `.env` or real credentials. Redis and frontend origin can be configured with `Redis__Connection` and `FrontendOrigin`.

## Idempotency design

- The frontend disables the purchase control and guards repeated events in memory.
- It generates one UUID per logical checkout and saves it before the network call. A network retry reuses that UUID; success clears it. A changed cart requires starting a new checkout key.
- Tabs in the same browser share the pending key and completed result. Web Locks serializes checkout startup across tabs, and **Order again** explicitly begins a new purchase intent. Separate devices need a server-issued/shared checkout identity; a browser-local key cannot coordinate them.
- The API validates the key and request and hashes the normalized payload. Reusing a key with different order details returns `409`.
- Redis caches successful responses for 24 hours to make fast retries cheap. A cache miss or Redis outage falls through to PostgreSQL.
- PostgreSQL stores the order and idempotency record in one transaction. The idempotency primary key is the concurrency boundary. If two requests with the same key arrive before either sees a record, PostgreSQL makes the second insert wait for the first transaction. After the first commits, the second insert hits the unique key; the API rolls back that transaction, reads the committed winner, and returns the same order. If the first transaction rolls back, the waiting request can create the order.
- The 24-hour TTL applies to Redis response entries. The PostgreSQL idempotency record is retained beyond that window, so retrying an old key still cannot create another order. Only a successful commit is cached. DB failures escape to the exception handler without writing a Redis entry, leaving the same key available for retry.

For a real multi-tenant shop, scope idempotency keys by authenticated customer/account and use schema migrations instead of `EnsureCreated` before deployment.

Payments, queues, and webhooks are not part of this sample. When added, use a stable payment operation key with the provider, persist provider event IDs behind a unique constraint, and deduplicate queue event IDs transactionally before applying business changes. Retried webhooks must update the existing order instead of creating a new one.

## Verify idempotency

With the API and Compose services running, run this from the repository root:

```sh
node backend/idempotency-smoke.mjs
```

It exercises 50 parallel retries, persisted row counts, payload mismatch handling, and a distinct key.

## Repository layout

- `backend/VivaOrder.Api` — ASP.NET Core API
- `backend/idempotency-smoke.mjs` — idempotency smoke script
- `frontend` — React and TypeScript frontend
- `docker-compose.yml` — local PostgreSQL and Redis services
