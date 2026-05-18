# Identity Service

## 1. Overview

| Property | Value |
|----------|-------|
| **Service Name** | `identity-service` |
| **Port** | 3010 |
| **Type** | Core Business |
| **Database** | PostgreSQL — schema: `identity` |
| **Depends On** | PostgreSQL, RabbitMQ |

The Identity Service is the single source of truth for user profiles, settings, and status management. It handles user registration (triggered by Telegram interactions), settings configuration, and admin-initiated block/unblock actions. It publishes domain events when user state changes.

---

## 2. Tech Stack

| Technology | Purpose |
|-----------|---------|
| NestJS | Application framework |
| TypeORM | ORM for PostgreSQL |
| `amqplib` / `@nestjs/microservices` | Publish events to RabbitMQ |
| `@nestjs/config` + Joi | Environment variable validation |
| `@nestjs/terminus` | Health check endpoint |
| `class-validator` + `class-transformer` | Request validation |
| `nestjs-pino` | Structured JSON logging |

---

## 3. Responsibilities

- Register new users from Telegram interactions
- Manage user profiles (username, first name, language, status)
- Manage per-user settings (active certification, daily limit, SRS multiplier, reminder preferences)
- Block/Unblock users (admin action)
- Publish `user.registered` and `user.blocked` events to RabbitMQ
- Expose internal REST API consumed by gateways and notification-service

---

## 4. Database Schema (`identity`)

### 4.1 Entity: `User`

```sql
CREATE TABLE identity.users (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    telegram_id     BIGINT NOT NULL,
    username        VARCHAR(255),
    first_name      VARCHAR(255),
    language_code   VARCHAR(10) DEFAULT 'en',
    role            VARCHAR(20) NOT NULL DEFAULT 'USER',   -- USER | ADMIN
    status          VARCHAR(20) NOT NULL DEFAULT 'ACTIVE', -- ACTIVE | BLOCKED
    created_at      TIMESTAMP NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMP NOT NULL DEFAULT NOW(),

    CONSTRAINT uq_users_telegram_id UNIQUE (telegram_id)
);

CREATE INDEX idx_users_status ON identity.users (status);
```

### 4.2 Entity: `UserSettings`

```sql
CREATE TABLE identity.user_settings (
    id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id                   UUID NOT NULL,
    daily_question_limit      INT NOT NULL DEFAULT 20,
    srs_interval_multiplier   REAL NOT NULL DEFAULT 1.0,
    active_certification_id   UUID,  -- FK to content.certifications (cross-schema read)
    reminder_time             TIME NOT NULL DEFAULT '08:00',
    reminder_enabled          BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at                TIMESTAMP NOT NULL DEFAULT NOW(),

    CONSTRAINT uq_user_settings_user_id UNIQUE (user_id),
    CONSTRAINT fk_user_settings_user FOREIGN KEY (user_id) REFERENCES identity.users(id) ON DELETE CASCADE,
    CONSTRAINT chk_daily_limit CHECK (daily_question_limit BETWEEN 5 AND 100),
    CONSTRAINT chk_srs_multiplier CHECK (srs_interval_multiplier BETWEEN 0.5 AND 2.0)
);
```

### 4.3 Indexes

| Table | Index | Type | Purpose |
|-------|-------|------|---------|
| `users` | `uq_users_telegram_id` | UNIQUE | Fast lookup by Telegram ID |
| `users` | `idx_users_status` | B-tree | Filter active/blocked users |
| `user_settings` | `uq_user_settings_user_id` | UNIQUE | One settings record per user |

---

## 5. Internal REST API

These endpoints are consumed by bot-gateway and notification-service. They are **internal only** — not exposed to the internet.

### 5.1 Users

| Method | Endpoint | Description | Request Body | Response |
|--------|----------|-------------|-------------|----------|
| GET | `/users` | List users (paginated) | Query: `status`, `page`, `limit`, `search` | `{ data: User[], meta: Pagination }` |
| GET | `/users/:id` | Get user by ID | — | `User` |
| GET | `/users/telegram/:telegramId` | Get user by Telegram ID | — | `User` (404 if not found) |
| POST | `/users` | Register new user | `{ telegramId, username?, firstName?, languageCode? }` | `User` (201) |
| PATCH | `/users/:id/status` | Block/Unblock user | `{ status: 'ACTIVE' \| 'BLOCKED', reason?: string }` | `User` |

### 5.2 User Settings

| Method | Endpoint | Description | Request Body | Response |
|--------|----------|-------------|-------------|----------|
| GET | `/users/:id/settings` | Get user settings | — | `UserSettings` |
| PATCH | `/users/:id/settings` | Update user settings | Partial `UserSettings` fields | `UserSettings` |

### 5.3 Bulk Queries (for notification-service)

| Method | Endpoint | Description | Response |
|--------|----------|-------------|----------|
| GET | `/users/active-with-reminders` | Get all active users with reminders enabled, including their reminder_time | `User[]` with settings |

---

## 6. Events Published

| Event | Routing Key | Trigger | Payload |
|-------|-------------|---------|---------|
| User Registered | `user.registered` | New user created via `POST /users` | `{ userId: string, telegramId: number, username: string }` |
| User Blocked | `user.blocked` | User status changed to BLOCKED via `PATCH /users/:id/status` | `{ userId: string, telegramId: number, reason?: string }` |
| User Unblocked | `user.unblocked` | User status changed to ACTIVE via `PATCH /users/:id/status` | `{ userId: string, telegramId: number }` |

---

## 7. Business Rules

1. **Idempotent Registration:** If `POST /users` is called with a `telegramId` that already exists, return the existing user (200) instead of creating a duplicate. The `user.registered` event is only published on first creation.
2. **Cascade Settings:** When a user is created, a `UserSettings` record is automatically created with default values.
3. **Validation Constraints:**
   - `daily_question_limit`: 5–100
   - `srs_interval_multiplier`: 0.5–2.0
   - `reminder_time`: valid time format (HH:MM)
4. **Block Side Effects:** When a user is blocked, the `user.blocked` event is published. Consumers (bot-gateway) should reject further interactions from this user.

---

## 8. Health Check

**Endpoint:** `GET /health`

**Checks:**
- PostgreSQL connectivity (TypeORM connection)
- RabbitMQ connectivity

---

## 9. Environment Variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `PORT` | No | `3010` | HTTP server port |
| `DATABASE_URL` | Yes | — | PostgreSQL connection string (must target `identity` schema) |
| `DB_SCHEMA` | No | `identity` | PostgreSQL schema name |
| `RABBITMQ_URL` | Yes | — | RabbitMQ connection string |

---

## 10. Module Structure

```
identity-service/src/
├── main.ts                        # Bootstrap, global pipes, shutdown hooks
├── app.module.ts                  # Root module
├── database/
│   ├── database.module.ts         # TypeORM connection (identity schema)
│   └── migrations/                # TypeORM migration files
├── health/
│   ├── health.module.ts
│   └── health.controller.ts       # GET /health
├── users/
│   ├── users.module.ts
│   ├── users.controller.ts        # REST endpoints for user CRUD
│   ├── users.service.ts           # Business logic
│   ├── entities/
│   │   ├── user.entity.ts         # TypeORM entity
│   │   └── user-settings.entity.ts
│   └── dto/
│       ├── create-user.dto.ts
│       ├── update-user-status.dto.ts
│       └── update-user-settings.dto.ts
├── events/
│   ├── events.module.ts
│   └── event-publisher.service.ts # RabbitMQ event publishing
└── common/
    ├── interceptors/
    │   └── correlation-id.interceptor.ts
    └── filters/
        └── http-exception.filter.ts
```
