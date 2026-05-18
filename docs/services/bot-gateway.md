# Bot Gateway Service

## 1. Overview

| Property | Value |
|----------|-------|
| **Service Name** | `bot-gateway` |
| **Port** | 3000 |
| **Type** | Inbound Gateway |
| **Database** | None (stateless — context stored in Redis) |
| **Depends On** | Redis, RabbitMQ, identity-service, content-service, learning-engine-service |

The Bot Gateway serves two roles in one service:

1. **Telegram Gateway** — Receives webhooks from Telegram, parses commands, manages conversation state in Redis, and orchestrates responses by calling core services (sync REST) and publishing events (async RabbitMQ).
2. **Admin REST API** — Provides a JWT-authenticated REST API (`/api/v1/admin/*`) for the Admin SPA. Validates admin credentials, proxies requests to core services, and aggregates dashboard statistics.

---

## 2. Tech Stack

| Technology | Purpose |
|-----------|---------|
| NestJS | Application framework |
| Telegraf (`nestjs-telegraf`) | Telegram Bot SDK — commands, inline keyboards, inline mode, group events |
| `ioredis` | Conversation context, duel distributed locks, rate limiting |
| `amqplib` / `@nestjs/microservices` | Publish events to RabbitMQ |
| `@nestjs/axios` | Sync REST calls to core services |
| `@nestjs/throttler` | Per-user rate limiting |
| `@nestjs/terminus` | Health check endpoint |
| `nestjs-pino` | Structured JSON logging |
| `helmet` | HTTP security headers |
| `@nestjs/passport` + `passport-jwt` | JWT authentication for Admin REST API |
| `bcrypt` | Admin password hashing and verification |

---

## 3. Responsibilities

- Receive and validate Telegram webhooks (`POST /webhook/telegram`)
- Parse bot commands and callback queries
- Manage per-user conversation context (state machine) in Redis
- Call identity-service, content-service, and learning-engine-service synchronously (REST) for data retrieval
- Publish async events to RabbitMQ for score calculation and state updates
- Handle Telegram inline mode for question sharing
- Apply rate limiting per Telegram user
- Authenticate admin via JWT (credentials from environment variables)
- Proxy Admin REST API requests to core services (`/api/v1/admin/*`)
- Aggregate dashboard statistics from multiple services
- Apply CORS for admin-web origin on Admin API routes
- Provide health check endpoint

---

## 4. Telegram Commands

### 4.1 Private Chat Commands

| Command | Handler | Description | Sync Calls | Events Published |
|---------|---------|-------------|-----------|-----------------|
| `/start` | `handleStart()` | Register user (if new) or show welcome back. Set active certification if first time. | `POST identity:/users`, `GET identity:/users/telegram/:id` | `user.registered` (via identity-service) |
| `/quiz` | `handleQuiz()` | Start Marathon (SRS) session. Fetch due questions from learning-engine. | `POST learning:/sessions`, `GET content:/questions/next` | — |
| `/blitz` | `handleBlitz()` | Start Blitz session (10–15 random questions). | `POST learning:/sessions`, `GET content:/questions/random` | — |
| `/exam` | `handleExam()` | Start Mock Exam session. | `POST learning:/sessions`, `GET content:/questions/exam` | — |
| `/focus` | `handleFocus()` | Start Weak Area Focus session (bottom 3 categories). | `POST learning:/sessions`, `GET learning:/focus/:userId` | — |
| `/stats` | `handleStats()` | Show user profile, total answered, accuracy, current streak. | `GET identity:/users/telegram/:id`, `GET learning:/stats/:userId` | — |
| `/leaderboard` | `handleLeaderboard()` | Show leaderboard (daily/weekly/monthly/all-time). | `GET learning:/leaderboard` | — |
| `/readiness` | `handleReadiness()` | Show exam readiness score per domain. | `GET learning:/readiness/:userId` | — |
| `/achievements` | `handleAchievements()` | Show unlocked and locked achievements. | `GET learning:/achievements/:userId` | — |
| `/settings` | `handleSettings()` | Configure: active cert, daily limit, reminder time, SRS multiplier. | `GET/PATCH identity:/users/:id/settings` | — |
| `/explain` | `handleExplain()` | Get AI explanation for last answered question (Redis cached). | `GET content:/questions/:id` | — |

### 4.2 Group Chat Commands

| Command | Handler | Description | Sync Calls | Events Published |
|---------|---------|-------------|-----------|-----------------|
| `/duel` | `handleDuel()` | Start a multiplayer duel in the group. | `GET content:/questions/random` | `duel.started` |
| `/leaderboard` | `handleLeaderboard()` | Show group/global leaderboard. | `GET learning:/leaderboard` | — |

### 4.3 Callback Query Handlers

| Callback Data Pattern | Handler | Description | Events Published |
|----------------------|---------|-------------|-----------------|
| `answer:{sessionId}:{questionId}:{answerId}` | `handleAnswer()` | User selects an answer in a quiz session. | `question.answered` |
| `duel_answer:{duelId}:{questionId}:{answerId}` | `handleDuelAnswer()` | User answers a duel question in group. | `duel.answer_submitted` |
| `next:{sessionId}` | `handleNextQuestion()` | Navigate to next question in session. | — |
| `explain:{questionId}` | `handleExplain()` | Request AI explanation via inline button. | — |
| `settings:*` | `handleSettingsCallback()` | Settings menu navigation. | — |

### 4.4 Inline Mode

| Trigger | Handler | Description |
|---------|---------|-------------|
| `@botname` or `@botname SAA` | `handleInlineQuery()` | Return random questions as inline results. User can share in any chat. Read-only (no tracking). |

---

## 5. Admin REST API

### 5.1 Authentication

Single admin authenticates via JWT. Credentials are read from environment variables — no database lookup.

```
1. Admin sends POST /api/v1/admin/auth/login { username, password }
2. Service compares against ADMIN_USERNAME and verifies ADMIN_PASSWORD_HASH (bcrypt)
3. On success → returns JWT token (signed with JWT_SECRET, expires in JWT_EXPIRATION)
4. All subsequent admin requests include Authorization: Bearer <token>
5. JwtAuthGuard validates token on every protected endpoint
```

**JWT Payload:**
```typescript
{ sub: 'admin', role: 'ADMIN', iat: number, exp: number }
```

### 5.2 Admin Endpoints

All admin endpoints are prefixed with `/api/v1/admin/` and protected by `JwtAuthGuard`.

| Method | Endpoint | Description | Proxied To |
|--------|----------|-------------|------------|
| POST | `/auth/login` | Admin login (public) | — (local) |
| POST | `/auth/refresh` | Refresh JWT token | — (local) |
| GET / POST / PUT / DELETE | `/certifications[/:id]` | Certification CRUD | content-service |
| GET / POST / PUT / DELETE | `/certifications/:certId/categories[/:id]` | Category CRUD | content-service |
| GET / GET / POST / PUT / DELETE | `/questions[/:id]` | Question CRUD (paginated, filterable) | content-service |
| GET / GET / PATCH | `/users[/:id][/:id/status]` | User list, detail, block/unblock | identity-service |
| GET | `/dashboard/stats` | Aggregate stats (users, questions, sessions) | identity + content + learning |
| POST / GET | `/etl/sync`, `/etl/history` | Trigger ETL sync, view history | content-service |
| GET | `/leaderboard` | Leaderboard by type and certification | learning-engine-service |

### 5.3 Rate Limiting

| Scope | Limit | Window |
|-------|-------|--------|
| Per IP address (Admin API) | 100 requests | 1 minute |
| Per Telegram user (Bot) | 30 requests | 1 minute |

---

## 6. Conversation Context (Redis State Machine)

Each user's conversation state is stored in Redis to track multi-step interactions:

**Redis Key:** `user:ctx:{telegramId}`
**Type:** Hash
**TTL:** 1 hour (reset on each interaction)

```typescript
interface ConversationContext {
  state: 'IDLE' | 'QUIZ_ACTIVE' | 'BLITZ_ACTIVE' | 'EXAM_ACTIVE' | 'FOCUS_ACTIVE' | 'DUEL_ACTIVE' | 'SETTINGS' | 'AWAITING_EXPLAIN';
  sessionId?: string;          // Active quiz session ID
  currentQuestionId?: string;  // Current question being displayed
  certificationCode?: string;  // Active certification
  duelId?: string;             // Active duel (group context)
}
```

**State Transitions:**
```
IDLE → /quiz → QUIZ_ACTIVE → answer → ... → session complete → IDLE
IDLE → /blitz → BLITZ_ACTIVE → answer → ... → session complete → IDLE
IDLE → /exam → EXAM_ACTIVE → answer → ... → submit/timeout → IDLE
IDLE → /focus → FOCUS_ACTIVE → answer → ... → session complete → IDLE
IDLE → /settings → SETTINGS → callback → ... → done → IDLE
IDLE → /duel → DUEL_ACTIVE → ... → duel finished → IDLE
```

---

## 7. Redis Key Reference

| Key Pattern | Type | Purpose | TTL |
|-------------|------|---------|-----|
| `user:ctx:{telegramId}` | Hash | Conversation context / state machine | 1 hour |
| `duel:{duelId}:q:{questionId}:lock` | String (SETNX) | Distributed lock for duel answer (first-correct-wins) | 30s |
| `ai:explain:{questionId}` | String | Cached AI explanation text | 7 days |
| `rate:{telegramId}` | String (INCR) | Rate limiting counter per user | 1 minute |

---

## 8. Events Published to RabbitMQ

| Event | Routing Key | When | Payload |
|-------|-------------|------|---------|
| Question Answered | `question.answered` | User selects an answer in any quiz mode | `{ userId, questionId, answerId, isCorrect, timeMs, sessionId, mode }` |
| Duel Started | `duel.started` | `/duel` command in group | `{ duelId, groupId, certificationId, timeoutSeconds, totalRounds }` |
| Duel Answer Submitted | `duel.answer_submitted` | User answers a duel question | `{ duelId, userId, questionId, answerId, timestamp }` |

---

## 9. Events Consumed from RabbitMQ

| Event | Routing Key | Action |
|-------|-------------|--------|
| User Blocked | `user.blocked` | Update local cache; reject subsequent commands from this user. |
| User Unblocked | `user.unblocked` | Remove user from blocked cache; allow interactions again. |
| Duel Finished | `duel.finished` | Send duel results message to the Telegram group. |
| Achievement Unlocked | `achievement.unlocked` | Send congratulatory message to the user. |
| Quiz Completed | `quiz.completed` | Send session summary to the user. |

> Note: Some notification-bound events (quiz.completed, achievement.unlocked) may be consumed by bot-gateway for direct Telegram message delivery, OR by notification-service. The routing depends on whether the message needs scheduling or can be sent immediately. Immediate feedback → bot-gateway. Scheduled/batched → notification-service.

---

## 10. Resilience Patterns

### Circuit Breaker

Applied to all sync REST calls (identity-service, content-service, learning-engine-service):

| Parameter | Value |
|-----------|-------|
| Failure threshold | 5 consecutive errors |
| Cooldown period | 30 seconds |
| Half-open test | 1 request |

**Fallback behavior when circuit is OPEN:**
- `/start` → "⏳ System is starting up, please try again shortly."
- `/quiz`, `/blitz`, `/exam` → "⏳ Quiz service is temporarily unavailable. Please retry in 30 seconds."
- `/leaderboard` → Return last cached leaderboard from Redis (if available)

### Rate Limiting

| Scope | Limit | Window |
|-------|-------|--------|
| Per Telegram user | 30 requests | 1 minute |
| Webhook endpoint (global) | 1000 requests | 1 minute |

---

## 11. Health Check

**Endpoint:** `GET /health`

**Checks:**
- Redis connectivity (conversation context store)
- RabbitMQ connectivity (event publishing)
- identity-service reachability (HTTP ping)
- content-service reachability (HTTP ping)

---

## 12. Environment Variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `PORT` | No | `3000` | HTTP server port |
| `TELEGRAM_BOT_TOKEN` | Yes | — | Telegram Bot API token |
| `TELEGRAM_WEBHOOK_SECRET` | Yes | — | Secret for webhook validation |
| `TELEGRAM_WEBHOOK_URL` | Yes | — | Public URL for webhook registration |
| `REDIS_URL` | Yes | — | Redis connection string |
| `RABBITMQ_URL` | Yes | — | RabbitMQ connection string |
| `IDENTITY_SERVICE_URL` | Yes | — | e.g., `http://identity-service:3010` |
| `CONTENT_SERVICE_URL` | Yes | — | e.g., `http://content-service:3011` |
| `LEARNING_ENGINE_URL` | Yes | — | e.g., `http://learning-engine-service:3012` |
| `GEMINI_API_KEY` | Yes | — | Google Gemini API key (for AI explanations) |
| `AI_CACHE_TTL_SECONDS` | No | `604800` | AI explanation cache TTL (7 days) |
| `RATE_LIMIT_TTL` | No | `60` | Rate limit window in seconds |
| `RATE_LIMIT_MAX` | No | `30` | Max requests per window per user (bot) |
| `JWT_SECRET` | Yes | — | Secret for signing admin JWT tokens |
| `JWT_EXPIRATION` | No | `24h` | Admin token expiration duration |
| `ADMIN_USERNAME` | Yes | — | Admin login username |
| `ADMIN_PASSWORD_HASH` | Yes | — | Bcrypt hash of admin password |
| `CORS_ORIGIN` | Yes | — | Admin web origin (e.g., `http://localhost:8080`) |
| `ADMIN_RATE_LIMIT_MAX` | No | `100` | Max requests per window per IP (Admin API) |

---

## 13. Module Structure

```
bot-gateway/src/
├── main.ts                          # Bootstrap, global pipes, Helmet, CORS, shutdown hooks
├── app.module.ts                    # Root module
├── health/
│   ├── health.module.ts
│   └── health.controller.ts         # GET /health
├── telegram/
│   ├── telegram.module.ts           # Telegraf module config
│   ├── telegram.update.ts           # Command handlers, callback handlers, inline mode
│   ├── quiz.service.ts              # Quiz flow orchestration (Marathon, Blitz, Exam, Focus)
│   ├── duel.service.ts              # Duel flow orchestration
│   ├── user.service.ts              # HTTP client for identity-service
│   ├── content.service.ts           # HTTP client for content-service
│   ├── learning.service.ts          # HTTP client for learning-engine-service
│   ├── ai-explanation.service.ts    # LLM API + Redis cache
│   └── context.service.ts           # Redis conversation context management
├── admin/                           # Admin REST API (/api/v1/admin/*)
│   ├── admin.module.ts
│   ├── auth/
│   │   ├── auth.module.ts
│   │   ├── auth.controller.ts       # POST /auth/login, /auth/refresh
│   │   ├── auth.service.ts          # bcrypt credential check + JWT signing
│   │   ├── jwt.strategy.ts          # Passport JWT strategy
│   │   └── jwt-auth.guard.ts        # Guard applied to all admin routes
│   ├── certifications/
│   │   └── certifications.controller.ts  # Proxy to content-service
│   ├── categories/
│   │   └── categories.controller.ts      # Proxy to content-service
│   ├── questions/
│   │   └── questions.controller.ts        # Proxy to content-service
│   ├── users/
│   │   └── users.controller.ts           # Proxy to identity-service
│   ├── dashboard/
│   │   ├── dashboard.controller.ts       # GET /dashboard/stats
│   │   └── dashboard.service.ts          # Aggregates data from 3 services in parallel
│   ├── etl/
│   │   └── etl.controller.ts             # Proxy to content-service
│   └── leaderboard/
│       └── leaderboard.controller.ts     # Proxy to learning-engine-service
├── events/
│   ├── events.module.ts
│   ├── event-publisher.service.ts   # RabbitMQ event publishing
│   └── event-consumer.service.ts    # RabbitMQ event consumption (user.blocked, etc.)
└── common/
    ├── interceptors/
    │   ├── correlation-id.interceptor.ts
    │   └── circuit-breaker.interceptor.ts
    ├── guards/
    │   └── user-status.guard.ts     # Check user is not blocked
    └── filters/
        └── telegram-exception.filter.ts  # Catch errors → user-friendly Telegram messages
```
