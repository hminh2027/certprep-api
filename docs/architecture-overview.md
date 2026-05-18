# Architecture Overview

## 1. System Architecture

The system follows an **Event-Driven Microservices** architecture with clear separation between inbound gateways, core business services, and support services.

```mermaid
flowchart TB
    subgraph Clients["Client Layer"]
        TG["Telegram (Users & Groups)"]
        ADMIN_UI["Admin SPA (React + Vite)"]
    end

    subgraph Inbound["Inbound Layer (Gateways)"]
        BG["bot-gateway\n:3000\n(Telegram + Admin REST API)"]
    end

    subgraph Core["Core Business Layer"]
        IS["identity-service\n:3010"]
        CS["content-service\n:3011"]
        LE["learning-engine-service\n:3012"]
    end

    subgraph Support["Support Layer"]
        NS["notification-service\n:3020"]
    end

    subgraph Infra["Infrastructure"]
        PG[("PostgreSQL :5432\n3 schemas")]
        REDIS[("Redis :6379")]
        RMQ["RabbitMQ\n:5672 / :15672"]
        S3["LocalStack S3\n:4566"]
    end

    TG -->|"Webhook POST"| BG
    ADMIN_UI -->|"REST /api/v1/admin/*"| BG

    BG -->|"REST (sync)"| IS
    BG -->|"REST (sync)"| CS
    BG -->|"REST (sync)"| LE
    BG -->|"Publish events"| RMQ
    BG -->|"Context & locks"| REDIS

    RMQ -->|"Consume events"| LE
    RMQ -->|"Consume events"| NS
    LE -->|"Publish events"| RMQ

    IS --> PG
    CS --> PG
    LE --> PG
    LE --> REDIS
    CS --> S3
    NS -->|"REST (sync)"| IS
    NS -->|"Telegram Bot API"| TG
```

---

## 2. Service Inventory

| Service                     | Port | Type            | Responsibility                                                                                                                                             | Database Schema | Stateful?                |
| --------------------------- | ---- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- | ------------------------ |
| **bot-gateway**             | 3000 | Inbound Gateway | Telegram webhook handler, command routing, conversation context; Admin REST API (`/api/v1/admin/*`), JWT authentication, request proxying to core services | — (Redis only)  | No (context in Redis)    |
| **identity-service**        | 3010 | Core Business   | User registration, profile management, settings, block/unblock                                                                                             | `identity`      | Yes (PostgreSQL)         |
| **content-service**         | 3011 | Core Business   | Question bank CRUD, certification/category management, ETL pipeline                                                                                        | `content`       | Yes (PostgreSQL + S3)    |
| **learning-engine-service** | 3012 | Core Business   | SRS algorithm, quiz sessions, duel logic, leaderboard, streaks, achievements                                                                               | `learning`      | Yes (PostgreSQL + Redis) |
| **notification-service**    | 3020 | Support         | Event-driven Telegram message delivery, daily reminders, daily challenge broadcast                                                                         | — (No own DB)   | No                       |

---

## 3. Tech Stack

| Layer                        | Technology                                              | Rationale                                                                                                                   |
| ---------------------------- | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| **Backend Framework**        | NestJS (Node.js)                                        | Opinionated, modular, built-in support for microservices patterns (guards, interceptors, pipes, modules). TypeScript-first. |
| **Frontend (Admin)**         | React 19 + Vite + TanStack Router                       | Fast build, modern React patterns, file-based routing.                                                                      |
| **UI Components**            | Radix UI + Tailwind CSS 4                               | Accessible primitives, utility-first styling.                                                                               |
| **Database**                 | PostgreSQL 16                                           | Reliable RDBMS, JSONB support, mature ecosystem.                                                                            |
| **ORM**                      | TypeORM                                                 | Decorator-based entity mapping, migration support, NestJS integration.                                                      |
| **Cache & Distributed Lock** | Redis 7                                                 | In-memory speed for session context, duel locks (SETNX), leaderboard (Sorted Sets), AI explanation cache.                   |
| **Message Queue**            | RabbitMQ 3.13                                           | Reliable async messaging, dead letter exchanges, management UI for debugging. Simpler than SQS/SNS for local development.   |
| **Object Storage**           | LocalStack S3 (free tier)                               | AWS S3 API-compatible. Used for ETL raw file backup. Portable to real AWS S3 later.                                         |
| **Telegram SDK**             | Telegraf (nestjs-telegraf)                              | Mature Telegram Bot framework for Node.js; supports commands, inline keyboards, inline mode, group events.                  |
| **AI/LLM**                   | Google Gemini API (free tier) / Groq (free tier)        | Free-tier LLM for answer explanations. Response cached in Redis to minimize API calls.                                      |
| **Containerization**         | Docker Compose (dev/prod) + Kubernetes (local learning) | Docker Compose for quick setup; K8S manifests for learning K8S patterns (service discovery, ConfigMaps, Secrets).           |

---

## 4. Infrastructure

### 4.1 Docker Compose Stack

```yaml
# docker-compose.yml services:
postgres: # PostgreSQL 16, port 5432, volume: pg_data
redis: # Redis 7, port 6379, password-protected, volume: redis_data
rabbitmq: # RabbitMQ 3.13 + Management UI, ports 5672/15672, volume: rabbitmq_data
localstack: # LocalStack (S3 only), port 4566
```

All services connect to the same Docker network. Each NestJS service runs in its own container with health check dependencies.

### 4.2 Database Strategy: Shared Instance, Separate Schemas

A single PostgreSQL instance hosts 3 schemas, each owned by one service:

```
PostgreSQL (aws_quiz_bot)
├── identity   → identity-service (User, UserSettings)
├── content    → content-service (Certification, Category, Question, Answer)
└── learning   → learning-engine-service (UserQuestionState, QuizSession, QuizSessionQuestion, Duel, DuelParticipant, UserStreak, Achievement, UserAchievement)
```

**Rules:**

- Each service **writes only to its own schema**.
- Cross-schema reads are allowed in Phase 1 (shared DB) but should go through REST APIs when services are split to separate DB instances later.
- Schema creation is managed via an init SQL script (`scripts/init.sql`).

### 4.3 LocalStack S3

Used exclusively for the ETL pipeline:

- **Bucket:** `quiz-etl-raw` — stores raw Google Sheets exports before processing.
- **Configuration:** `AWS_ENDPOINT=http://localstack:4566`, `AWS_REGION=us-east-1`, `AWS_ACCESS_KEY_ID=test`, `AWS_SECRET_ACCESS_KEY=test`.

### 4.4 Kubernetes (Local Learning)

K8S manifests are provided for local deployment via Minikube or Kind:

- Each service → Deployment + Service (ClusterIP)
- Infrastructure → StatefulSets (PostgreSQL, Redis, RabbitMQ)
- ConfigMaps for shared environment variables
- Secrets for credentials (DB passwords, JWT secret, Telegram bot token)
- Service discovery via K8S DNS: `http://identity-service.default.svc.cluster.local:3010`

> K8S deployment is optional and for learning purposes. Docker Compose is the primary development and production target.

---

## 5. Inter-Service Communication

### 5.1 Communication Patterns

| Pattern                 | Transport                        | When to Use                                               | Example                                                                             |
| ----------------------- | -------------------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| **Synchronous REST**    | HTTP (NestJS HttpModule + Axios) | Need an immediate response to continue processing         | bot-gateway → identity-service: check user status before processing command         |
| **Asynchronous Events** | RabbitMQ (Topic Exchange)        | Fire-and-forget; producer doesn't need to wait for result | bot-gateway → `question.answered` event → learning-engine-service: update SRS state |
| **Redis Pub/Sub**       | Redis channels                   | Real-time broadcast within the cluster                    | Duel countdown timer broadcast                                                      |

### 5.2 RabbitMQ Topology

```
Exchange: quiz.events (type: topic, durable: true)
├── Routing Key: user.*           → Queue: identity.events    → consumer: (future use)
├── Routing Key: user.*           → Queue: gateway.events      → consumer: bot-gateway (user.blocked, user.unblocked)
├── Routing Key: question.*       → Queue: learning.events     → consumer: learning-engine-service
├── Routing Key: quiz.*           → Queue: learning.events     → consumer: learning-engine-service
├── Routing Key: duel.*           → Queue: learning.events     → consumer: learning-engine-service
├── Routing Key: content.*        → Queue: learning.events     → consumer: learning-engine-service
├── Routing Key: quiz.*           → Queue: notification.events → consumer: notification-service
├── Routing Key: duel.*           → Queue: notification.events → consumer: notification-service
├── Routing Key: srs.*            → Queue: notification.events → consumer: notification-service
├── Routing Key: user.registered  → Queue: notification.events → consumer: notification-service
├── Routing Key: etl.*            → Queue: notification.events → consumer: notification-service
└── Routing Key: achievement.*    → Queue: notification.events → consumer: notification-service

Dead Letter Exchange: quiz.events.dlx (type: topic)
└── Queue: quiz.events.dlq → for manual inspection / retry
```

### 5.3 Event Catalog

| Event                 | Routing Key             | Publisher               | Consumer(s)             | Key Payload Fields                                                                      |
| --------------------- | ----------------------- | ----------------------- | ----------------------- | --------------------------------------------------------------------------------------- |
| User Registered       | `user.registered`       | identity-service        | notification-service    | `{ userId, telegramId, username }`                                                      |
| User Blocked          | `user.blocked`          | identity-service        | bot-gateway             | `{ userId, telegramId, reason }`                                                        |
| User Unblocked        | `user.unblocked`        | identity-service        | bot-gateway             | `{ userId, telegramId }`                                                                |
| Question Answered     | `question.answered`     | bot-gateway             | learning-engine-service | `{ userId, questionId, answerId, isCorrect, timeMs, sessionId, mode }`                  |
| Quiz Completed        | `quiz.completed`        | learning-engine-service | notification-service    | `{ userId, sessionId, score, mode, correctAnswers, totalQuestions, certificationCode }` |
| Duel Started          | `duel.started`          | bot-gateway             | learning-engine-service | `{ duelId, groupId, certificationId, timeoutSeconds }`                                  |
| Duel Answer Submitted | `duel.answer_submitted` | bot-gateway             | learning-engine-service | `{ duelId, userId, answerId, timestamp }`                                               |
| Duel Finished         | `duel.finished`         | learning-engine-service | notification-service    | `{ duelId, groupId, winnerId, scores[] }`                                               |
| SRS Review Due        | `srs.review_due`        | learning-engine-service | notification-service    | `{ userId, telegramId, questionCount, categories[] }`                                   |
| ETL Sync Completed    | `etl.sync_completed`    | content-service         | notification-service    | `{ syncLogId, newQuestions, duplicatesSkipped, errorsCount, errors[] }`                 |
| Content Updated       | `content.updated`       | content-service         | learning-engine-service | `{ questionId, action: 'CREATED' \| 'UPDATED' \| 'DELETED' }`                           |
| Achievement Unlocked  | `achievement.unlocked`  | learning-engine-service | notification-service    | `{ userId, achievementCode, achievementName, iconEmoji }`                               |

### 5.4 Sync REST Call Map

| Caller               | Target                  | Endpoint                          | Purpose                                                   |
| -------------------- | ----------------------- | --------------------------------- | --------------------------------------------------------- |
| bot-gateway          | identity-service        | `GET /users/telegram/:telegramId` | Lookup user by Telegram ID                                |
| bot-gateway          | identity-service        | `POST /users`                     | Register new user                                         |
| bot-gateway          | content-service         | `GET /questions/next`             | Get next question for quiz                                |
| bot-gateway          | content-service         | `GET /questions/:id`              | Get question details                                      |
| bot-gateway          | content-service         | `GET /certifications`             | List available certifications                             |
| bot-gateway          | learning-engine-service | `GET /sessions/:userId/active`    | Check for active session                                  |
| bot-gateway          | learning-engine-service | `POST /sessions`                  | Create new quiz session                                   |
| bot-gateway          | learning-engine-service | `GET /leaderboard`                | Get leaderboard data                                      |
| bot-gateway          | learning-engine-service | `GET /readiness/:userId`          | Get exam readiness score                                  |
| bot-gateway          | learning-engine-service | `GET /streaks/:userId`            | Get user streak data                                      |
| bot-gateway          | learning-engine-service | `GET /achievements/:userId`       | Get user achievements                                     |
| bot-gateway (admin)  | identity-service        | `*`                               | Proxy all user management requests                        |
| bot-gateway (admin)  | content-service         | `*`                               | Proxy all content management requests                     |
| bot-gateway (admin)  | learning-engine-service | `*`                               | Proxy leaderboard/stats requests                          |
| notification-service | identity-service        | `GET /users?status=ACTIVE`        | Get users for broadcast (daily reminder, daily challenge) |

---

## 6. Cross-Cutting Concerns

### 6.1 Correlation ID

Every inbound request (Telegram webhook or Admin API call) generates a UUID `x-correlation-id` if not present. This ID is:

- Propagated in all inter-service REST call headers
- Included in all RabbitMQ message properties (`correlationId`)
- Injected into every log entry via `nestjs-pino`

Implementation: NestJS middleware (gateways) + Axios interceptor (service-to-service) + RabbitMQ message properties.

### 6.2 Error Handling & Resilience

**Circuit Breaker (Sync Calls):**

- Library: Custom NestJS interceptor or `opossum`
- Threshold: 5 consecutive failures → OPEN (reject immediately for 30s)
- Half-open: 1 test request after cooldown; success → CLOSED, failure → OPEN

**Retry Strategy (RabbitMQ):**

| Attempt | Delay | Action                           |
| ------- | ----- | -------------------------------- |
| 1       | 1s    | Auto-retry                       |
| 2       | 5s    | Auto-retry                       |
| 3       | 30s   | Auto-retry                       |
| 4+      | —     | Route to Dead Letter Queue (DLQ) |

Implementation: RabbitMQ `x-death` headers + per-message TTL + DLX binding.

**Telegram Error UX:**

| Scenario          | User Message                                           |
| ----------------- | ------------------------------------------------------ |
| Temporary failure | "⏳ System is busy, please try again in 30 seconds."   |
| User blocked      | "🚫 Your account has been suspended. Contact admin."   |
| System error      | "❌ Something went wrong. The team has been notified." |

### 6.3 Configuration Management

All services use `@nestjs/config` with Joi schema validation:

```typescript
// Example: validated at startup, fails fast on missing/invalid config
ConfigModule.forRoot({
  validationSchema: Joi.object({
    NODE_ENV: Joi.string()
      .valid('development', 'production', 'test')
      .default('development'),
    PORT: Joi.number().default(3000),
    DATABASE_URL: Joi.string().required(),
    REDIS_URL: Joi.string().required(),
    RABBITMQ_URL: Joi.string().required(),
    // ... service-specific vars
  }),
});
```

### 6.4 Request Validation

Global `ValidationPipe` on all services:

```typescript
app.useGlobalPipes(
  new ValidationPipe({
    whitelist: true, // Strip unknown properties
    forbidNonWhitelisted: true, // Throw on unknown properties
    transform: true, // Auto-transform payloads to DTO instances
  }),
);
```

DTOs use `class-validator` decorators for compile-time + runtime validation.

### 6.5 Health Checks

Every service exposes `GET /health` via `@nestjs/terminus`:

```typescript
// Reports status of all dependencies
{
  "status": "ok",
  "info": {
    "database": { "status": "up" },
    "redis": { "status": "up" },
    "rabbitmq": { "status": "up" }
  }
}
```

Each service checks only its own dependencies (e.g., notification-service checks only RabbitMQ + Redis, not PostgreSQL).

### 6.6 Structured Logging

All services use `nestjs-pino` for structured JSON logging:

```json
{
  "level": "info",
  "time": "2026-03-25T10:30:00.000Z",
  "correlationId": "550e8400-e29b-41d4-a716-446655440000",
  "service": "bot-gateway",
  "msg": "Telegram command received",
  "command": "/quiz",
  "telegramId": 123456789
}
```

Log levels: `ERROR` → failures, `WARN` → degraded states, `INFO` → business events, `DEBUG` → development detail.

### 6.7 Security Middleware

Both gateways apply:

- **Helmet** — HTTP security headers (X-Frame-Options, X-Content-Type-Options, etc.)
- **CORS** — bot-gateway whitelists admin-web origin for `/api/v1/admin/*` routes; restricts Telegram webhook IPs for `/webhook/*` routes
- **Rate Limiting** — `@nestjs/throttler` with per-user (Telegram ID) or per-IP limits

### 6.8 Graceful Shutdown

All services implement:

```typescript
app.enableShutdownHooks(); // Listen for SIGTERM/SIGINT
```

- Drain in-flight HTTP requests
- Close RabbitMQ channels and connections
- Close PostgreSQL connection pool
- Close Redis connections

### 6.9 Shared Code Strategy

```
shared/
├── dto/                  # Request/response DTOs shared across services
│   ├── user.dto.ts
│   ├── question.dto.ts
│   └── ...
├── events/               # RabbitMQ event payload interfaces
│   ├── user.events.ts
│   ├── question.events.ts
│   ├── quiz.events.ts
│   ├── duel.events.ts
│   └── ...
├── constants/            # Shared constants (queue names, routing keys, etc.)
│   ├── queues.ts
│   └── routing-keys.ts
├── interceptors/         # Correlation ID interceptor, logging interceptor
├── filters/              # Global exception filter
└── interfaces/           # Common interfaces (pagination, standard response)
```

Referenced via TypeScript path aliases in each service's `tsconfig.json`:

```json
{
  "compilerOptions": {
    "paths": {
      "@shared/*": ["../shared/*"]
    }
  }
}
```

---

## 7. Data Model Overview

### 7.1 Entity-Service Ownership

| Schema     | Service Owner (Write)   | Entities                                                                                                                             |
| ---------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `identity` | identity-service        | `User`, `UserSettings`                                                                                                               |
| `content`  | content-service         | `Certification`, `Category`, `Question`, `Answer`, `EtlSyncLog`                                                                      |
| `learning` | learning-engine-service | `UserQuestionState`, `QuizSession`, `QuizSessionQuestion`, `Duel`, `DuelParticipant`, `UserStreak`, `Achievement`, `UserAchievement` |

### 7.2 Redis Data Structures

| Key Pattern                         | Type             | Service                       | Purpose                                              | TTL              |
| ----------------------------------- | ---------------- | ----------------------------- | ---------------------------------------------------- | ---------------- |
| `user:ctx:{telegramId}`             | Hash             | bot-gateway                   | Conversation context (current state, active session) | 1 hour           |
| `duel:{duelId}:q:{questionId}:lock` | String (SETNX)   | bot-gateway / learning-engine | Distributed lock for duel answer race condition      | 30s              |
| `duel:{duelId}:answers`             | Hash             | learning-engine               | Track all answers for a duel question                | 10 min           |
| `leaderboard:{certCode}:{period}`   | Sorted Set       | learning-engine               | Real-time leaderboard (ZADD/ZRANGEBYSCORE)           | Varies by period |
| `ai:explain:{questionId}`           | String           | bot-gateway                   | Cached AI explanation                                | 7 days           |
| `readiness:{userId}:{certCode}`     | Hash             | learning-engine               | Cached exam readiness score                          | 1 hour           |
| `daily-challenge:{date}`            | String           | notification-service          | Today's daily challenge question ID                  | 48 hours         |
| `daily-challenge:history`           | Set              | notification-service          | Question IDs used in last 30 days (prevents repeats) | 30 days          |
| `rate:{telegramId}`                 | String (INCR)    | bot-gateway                   | Per-user rate limiting counter                       | 1 minute         |
| `notify:reminder:{userId}:{date}`   | String           | notification-service          | Deduplication flag for daily reminders               | 24 hours         |
| `notify:rate-limit`                 | String (counter) | notification-service          | Telegram API rate limit counter                      | 1 second         |
| `streak:{userId}`                   | Hash             | learning-engine               | Current streak, longest streak, last activity date   | No TTL           |

### 7.3 Entity Relationship Diagram

```mermaid
erDiagram
    USER ||--o{ USER_QUESTION_STATE : "has many"
    USER ||--|| USER_SETTINGS : "has one"
    USER ||--o{ QUIZ_SESSION : "has many"
    USER ||--o{ DUEL_PARTICIPANT : "participates in"
    USER ||--|| USER_STREAK : "has one"
    USER ||--o{ USER_ACHIEVEMENT : "has many"

    CERTIFICATION ||--o{ CATEGORY : "has many"
    CERTIFICATION ||--o{ QUESTION : "has many"

    QUESTION ||--o{ ANSWER : "has many"
    QUESTION ||--o{ USER_QUESTION_STATE : "tracked by"
    QUESTION ||--o{ QUIZ_SESSION_QUESTION : "included in"
    QUESTION }o--|| CATEGORY : "belongs to"

    QUIZ_SESSION ||--o{ QUIZ_SESSION_QUESTION : "contains"
    QUIZ_SESSION }o--o| DUEL : "optional duel"

    DUEL ||--o{ DUEL_PARTICIPANT : "has many"

    ACHIEVEMENT ||--o{ USER_ACHIEVEMENT : "awarded as"

    ETL_SYNC_LOG {
        uuid id PK
        varchar status "IN_PROGRESS | COMPLETED | FAILED"
        text source_url
        varchar s3_raw_key
        int new_questions
        int duplicates_skipped
        int errors_count
        jsonb error_details
        timestamp started_at
        timestamp completed_at
    }

    USER {
        uuid id PK
        bigint telegram_id UK
        varchar username
        varchar first_name
        varchar language_code
        enum role "USER | ADMIN"
        enum status "ACTIVE | BLOCKED"
        timestamp created_at
        timestamp updated_at
    }

    USER_SETTINGS {
        uuid id PK
        uuid user_id FK_UK
        int daily_question_limit "default 20"
        float srs_interval_multiplier "default 1.0, range 0.5-2.0"
        uuid active_certification_id FK
        time reminder_time "default 08:00"
        boolean reminder_enabled "default true"
        timestamp updated_at
    }

    CERTIFICATION {
        uuid id PK
        varchar code UK "e.g. AWS-SAA-C03"
        varchar name
        varchar provider "AWS | Azure | GCP"
        int exam_question_count "e.g. 65"
        int exam_time_limit_minutes "e.g. 130"
        float exam_passing_score "e.g. 0.72"
        boolean is_active "default true"
        timestamp created_at
    }

    CATEGORY {
        uuid id PK
        uuid certification_id FK
        varchar name UK
        varchar slug UK
        text description
    }

    QUESTION {
        uuid id PK
        text content
        varchar content_hash UK "SHA-256"
        uuid certification_id FK
        uuid category_id FK
        enum difficulty "EASY | MEDIUM | HARD"
        varchar source "MANUAL | GOOGLE_SHEETS"
        timestamp created_at
        timestamp updated_at
    }

    ANSWER {
        uuid id PK
        uuid question_id FK
        text content
        boolean is_correct
        int display_order
    }

    USER_QUESTION_STATE {
        uuid id PK
        uuid user_id FK
        uuid question_id FK
        int repetition_count "default 0"
        float easiness_factor "default 2.5"
        int interval_days "default 1"
        date next_review_date
        timestamp last_reviewed_at
    }

    QUIZ_SESSION {
        uuid id PK
        uuid user_id FK
        uuid certification_id FK
        enum mode "MARATHON | BLITZ | MOCK_EXAM | DUEL | FOCUS"
        enum status "IN_PROGRESS | COMPLETED | ABANDONED"
        int total_questions
        int correct_answers
        int score
        timestamp started_at
        timestamp completed_at
    }

    QUIZ_SESSION_QUESTION {
        uuid id PK
        uuid session_id FK
        uuid question_id FK
        uuid selected_answer_id FK
        boolean is_correct
        int time_taken_ms
        int question_order
        timestamp answered_at
    }

    DUEL {
        uuid id PK
        bigint telegram_group_id
        uuid certification_id FK
        enum status "WAITING | IN_PROGRESS | FINISHED"
        int total_rounds "default 5"
        int current_round "default 0"
        int timeout_seconds "default 60"
        timestamp created_at
        timestamp finished_at
    }

    DUEL_PARTICIPANT {
        uuid id PK
        uuid duel_id FK
        uuid user_id FK
        int score "default 0"
        boolean is_correct
        int time_taken_ms
        timestamp answered_at
    }

    USER_STREAK {
        uuid id PK
        uuid user_id FK_UK
        int current_streak "default 0"
        int longest_streak "default 0"
        date last_activity_date
    }

    ACHIEVEMENT {
        uuid id PK
        varchar code UK
        varchar name
        text description
        varchar icon_emoji
        varchar criteria_type "STREAK | QUESTIONS_ANSWERED | DUEL_WIN | MOCK_EXAM_PASSED"
        int criteria_value
    }

    USER_ACHIEVEMENT {
        uuid id PK
        uuid user_id FK
        uuid achievement_id FK
        timestamp unlocked_at
    }
```

---

## 8. Deployment Topology

### 8.1 Docker Compose (Development & Production v1)

```
┌─────────────────────────────────────────────────────────────┐
│                    Docker Compose Network                      │
│                                                               │
│  ┌──────────┐  ┌──────────┐  ┌──────────┐  ┌──────────┐    │
│  │ postgres │  │  redis   │  │ rabbitmq │  │localstack│    │
│  │  :5432   │  │  :6379   │  │:5672/:15672│ │  :4566   │    │
│  └──────────┘  └──────────┘  └──────────┘  └──────────┘    │
│                                                               │
│  ┌───────────────────────────────────────────────┐           │
│  │ bot-gateway :3000                              │           │
│  │ (Telegram webhook + Admin REST API :3000/api)  │           │
│  └───────────────────────────────────────────────┘           │
│                                                               │
│  ┌────────────────┐ ┌────────────────┐ ┌────────────────┐   │
│  │identity-service│ │content-service │ │learning-engine │   │
│  │     :3010      │ │     :3011      │ │     :3012      │   │
│  └────────────────┘ └────────────────┘ └────────────────┘   │
│                                                               │
│  ┌─────────────────────┐  ┌──────────┐                      │
│  │notification-service │  │admin-web │                      │
│  │       :3020         │  │  :8080   │                      │
│  └─────────────────────┘  └──────────┘                      │
└─────────────────────────────────────────────────────────────┘
```

### 8.2 Kubernetes (Local Learning)

```
Namespace: quiz-bot
├── Deployments
│   ├── bot-gateway (replicas: 2)
│   ├── identity-service (replicas: 1)
│   ├── content-service (replicas: 1)
│   ├── learning-engine-service (replicas: 2)
│   ├── notification-service (replicas: 1)
│   └── admin-web (replicas: 1)
├── StatefulSets
│   ├── postgres (replicas: 1)
│   ├── redis (replicas: 1)
│   └── rabbitmq (replicas: 1)
├── Services (ClusterIP)
│   └── One per deployment/statefulset
├── Ingress
│   ├── /webhook/* → bot-gateway
│   ├── /api/v1/admin/* → bot-gateway
│   └── /admin/* → admin-web
├── ConfigMaps
│   └── shared-config (non-sensitive env vars)
└── Secrets
    └── quiz-bot-secrets (DB passwords, JWT secret, bot token)
```
