# Requirements Specification

## 1. Project Overview

**AWS Certification Assistant Bot** is a Telegram-based chatbot system that helps users prepare for IT certification exams (AWS SAA-C03, AWS DVA-C02, Azure AZ-900, etc.) through spaced repetition learning, timed practice, multiplayer duels, and AI-powered explanations. A companion Admin Dashboard (React SPA) provides content management and user oversight for a single administrator.

**Primary Goal:** Build an enterprise-grade event-driven microservices system that demonstrates senior-level system design skills—handling concurrency, distributed state, and real-time multiplayer scenarios.

---

## 2. Actors

| Actor | Interface | Description |
|-------|-----------|-------------|
| **End User** | Telegram Bot (private chat & group chat) | Studies for certification exams via bot commands |
| **Admin** | React SPA (Admin Dashboard) | Single administrator; manages content, users, and views analytics |
| **System** | Internal (cron jobs, event consumers) | Automated processes: daily reminders, streak checks, leaderboard updates, daily challenge broadcast |

---

## 3. Functional Requirements

### FR-01: User Registration & Profile

| ID | Requirement |
|----|-------------|
| FR-01.1 | When a user sends `/start`, the system auto-registers them using their Telegram ID, username, first name, and language code. |
| FR-01.2 | Each user has a status: `ACTIVE` or `BLOCKED`. Blocked users cannot interact with the bot. |
| FR-01.3 | Each user has a role: `USER` or `ADMIN`. Only one admin exists (configured via environment variable). |
| FR-01.4 | Users can view their profile and stats via `/stats` command. |

### FR-02: User Settings

| ID | Requirement |
|----|-------------|
| FR-02.1 | Users can select their active certification via `/settings` command. |
| FR-02.2 | Users can configure `daily_question_limit` (default: 20, range: 5–100). |
| FR-02.3 | Users can set an SRS interval multiplier (0.5x–2.0x) to speed up or slow down review spacing. |
| FR-02.4 | Users can set their preferred daily reminder time (default: 08:00 UTC). |
| FR-02.5 | Users can enable/disable daily study reminders (default: enabled). |

### FR-03: Multi-Certification Support

| ID | Requirement |
|----|-------------|
| FR-03.1 | The system supports multiple certifications (e.g., AWS-SAA-C03, AWS-DVA-C02, AZ-900). |
| FR-03.2 | Each certification has a unique code, display name, provider (AWS/Azure/GCP), and active/inactive status. |
| FR-03.3 | Each certification is divided into categories/domains (e.g., Security, Networking, Databases). |
| FR-03.4 | Questions are scoped to a specific certification and category. |
| FR-03.5 | Each certification defines exam parameters: question count, time limit, and passing score (used for Mock Exam mode). |

### FR-04: Marathon Mode (Spaced Repetition — SM-2)

| ID | Requirement |
|----|-------------|
| FR-04.1 | User starts a Marathon session via `/quiz` command. The system selects questions due for review (`next_review_date <= today`) for the user's active certification. |
| FR-04.2 | The SM-2 algorithm governs question scheduling: correct answers increase interval and repetition count; incorrect answers reset to interval = 1 day. |
| FR-04.3 | The `easiness_factor` adjusts per question based on answer quality: `EF' = max(1.3, EF + 0.1 - (5-q)*(0.08+(5-q)*0.02))`. |
| FR-04.4 | If a user has no activity for ≥ 3 consecutive days, all overdue questions are reset (`repetition_count = 0`, `interval = 1`, `next_review_date = today`). |
| FR-04.5 | The number of questions per session is capped by `daily_question_limit`. |
| FR-04.6 | If no questions are due for review, the system introduces new (unseen) questions from the active certification's pool. |

### FR-05: Blitz Mode

| ID | Requirement |
|----|-------------|
| FR-05.1 | User starts a Blitz session via `/blitz` command. |
| FR-05.2 | The system generates a random set of 10–15 questions from the user's active certification. |
| FR-05.3 | Questions are presented sequentially; user selects an answer via inline keyboard. |
| FR-05.4 | After each answer, immediate feedback (correct/incorrect) is shown. |
| FR-05.5 | At session end, a summary is displayed: total correct, total wrong, score percentage. |
| FR-05.6 | Blitz answers also feed into the SRS state (update `UserQuestionState`). |

### FR-06: Mock Exam Mode

| ID | Requirement |
|----|-------------|
| FR-06.1 | User starts a Mock Exam via `/exam` command. |
| FR-06.2 | The system generates a full exam simulation based on the certification's configured parameters (e.g., 65 questions / 130 minutes for SAA-C03). |
| FR-06.3 | An overall countdown timer is enforced. Users can revisit and change answers before time expires. |
| FR-06.4 | When the timer expires or the user submits, the exam is scored: percentage correct vs. passing score threshold. |
| FR-06.5 | A detailed results summary is shown: pass/fail, score breakdown per domain/category, time taken. |
| FR-06.6 | Mock exam answers also feed into SRS state. |

### FR-07: Group Duel (Multiplayer)

| ID | Requirement |
|----|-------------|
| FR-07.1 | Any user can start a duel in a Telegram group via `/duel` command. |
| FR-07.2 | When a duel starts, a question is sent to the group. **All group members** can answer — no join/matchmaking required. |
| FR-07.3 | The first user to answer **correctly** receives the point. Uses Redis distributed lock (`SETNX`) to prevent race conditions. |
| FR-07.4 | Each question has a configurable timeout (default: 60s, range: 10s–600s). After timeout, the question closes automatically. |
| FR-07.5 | After each question, the system shows: correct answer, who answered first, current scores. |
| FR-07.6 | Duel sessions consist of multiple rounds (configurable number of questions). |
| FR-07.7 | At duel end, a final leaderboard is shown for that duel session. |

### FR-08: AI Explanation

| ID | Requirement |
|----|-------------|
| FR-08.1 | After answering a question (in any mode), users can request an AI explanation via `/explain` or an inline button. |
| FR-08.2 | The system calls a free-tier LLM (Google Gemini / Groq) to generate an explanation of the correct answer. |
| FR-08.3 | Explanations are cached in Redis (TTL: 7 days). Subsequent requests for the same question serve the cached version. |
| FR-08.4 | No follow-up questions are supported — each request explains one specific question/answer. |

### FR-09: Leaderboard

| ID | Requirement |
|----|-------------|
| FR-09.1 | Users can view leaderboards via `/leaderboard` command. |
| FR-09.2 | Leaderboards are maintained in Redis Sorted Sets with scopes: daily, weekly, monthly, all-time. |
| FR-09.3 | Leaderboards can be filtered by certification. |
| FR-09.4 | Leaderboard scores are updated in real-time as users answer questions correctly. |
| FR-09.5 | Users can see their own rank and the top N users. |

### FR-10: Daily Streak & Achievements

| ID | Requirement |
|----|-------------|
| FR-10.1 | The system tracks consecutive study days per user (a "streak"). |
| FR-10.2 | A streak increments when the user answers at least 1 question on a calendar day. |
| FR-10.3 | A streak resets if the user misses a full calendar day. |
| FR-10.4 | The system tracks the user's longest streak ever achieved. |
| FR-10.5 | Predefined achievements exist with unlock criteria (e.g., "7-Day Streak", "30-Day Streak", "100 Questions Answered", "First Duel Win", "First Mock Exam Passed"). |
| FR-10.6 | When an achievement is unlocked, the user receives a Telegram notification with a congratulatory message. |
| FR-10.7 | Users can view their achievements via `/achievements` command. |

### FR-11: Exam Readiness Score

| ID | Requirement |
|----|-------------|
| FR-11.1 | Users can check their exam readiness via `/readiness` command. |
| FR-11.2 | The system calculates a per-domain mastery percentage based on SRS data (mastered questions / total questions per category). |
| FR-11.3 | An overall readiness score is computed as a weighted average across all domains. |
| FR-11.4 | The result is cached in Redis (TTL: 1 hour) and recalculated on demand. |

### FR-12: Weak Area Focus

| ID | Requirement |
|----|-------------|
| FR-12.1 | Users can start a focused practice session via `/focus` command. |
| FR-12.2 | The system identifies the user's 3 weakest categories (by accuracy percentage in `QuizSessionQuestion` data). |
| FR-12.3 | A quiz session is generated with questions exclusively from those weak categories. |

### FR-13: Daily Challenge

| ID | Requirement |
|----|-------------|
| FR-13.1 | The system selects one HARD difficulty question daily via cron job. |
| FR-13.2 | The selected question is broadcast to all ACTIVE users via Telegram. |
| FR-13.3 | Questions are not repeated within a 30-day window. |
| FR-13.4 | User answers to daily challenge questions feed into their SRS state normally. |

### FR-14: Telegram Inline Mode

| ID | Requirement |
|----|-------------|
| FR-14.1 | Users can type `@botname [cert-code]` in any Telegram chat (including other groups) to share a random question. |
| FR-14.2 | The shared question is read-only — no answer tracking or SRS updates. |
| FR-14.3 | This feature serves as organic user acquisition / word-of-mouth growth. |

### FR-15: Study Reminders (Telegram Notifications)

| ID | Requirement |
|----|-------------|
| FR-15.1 | The system sends daily study reminders to users via Telegram at their configured reminder time. |
| FR-15.2 | Reminders include: number of questions due for review, streak status. |
| FR-15.3 | Users who have disabled reminders (`reminder_enabled = false`) are skipped. |
| FR-15.4 | Additional event-driven notifications: welcome message on registration, quiz completion summary, duel result, achievement unlock, daily challenge broadcast, ETL sync report (admin only). |

### FR-16: Data ETL (Google Sheets Import)

| ID | Requirement |
|----|-------------|
| FR-16.1 | Admin can trigger a manual ETL sync via the Admin Dashboard. |
| FR-16.2 | The ETL pipeline fetches data from a configured Google Sheets URL. |
| FR-16.3 | Raw data is stored in S3 (LocalStack) as a backup/audit trail before processing. |
| FR-16.4 | Questions are deduplicated using MD5 hash of question content (`content_hash`). Duplicate questions are skipped. |
| FR-16.5 | After sync, a summary report is generated: new questions added, duplicates skipped, errors encountered. |
| FR-16.6 | The report is sent to the admin via Telegram notification. |

### FR-17: Admin Dashboard

| ID | Requirement |
|----|-------------|
| FR-17.1 | Single admin authenticates via JWT (credentials from environment variables). |
| FR-17.2 | Admin can perform CRUD operations on certifications and categories. |
| FR-17.3 | Admin can perform CRUD operations on questions (with pagination, filtering by certification/category/difficulty). |
| FR-17.4 | Admin can view the user list (paginated) and block/unblock users. |
| FR-17.5 | Admin can view a dashboard with aggregate statistics: total users, total questions, active sessions, questions answered today. |
| FR-17.6 | Admin can view leaderboards filtered by type and certification. |
| FR-17.7 | Admin can trigger ETL sync and view sync history. |

---

## 4. Non-Functional Requirements

### NFR-01: Performance

| ID | Requirement | Target |
|----|-------------|--------|
| NFR-01.1 | Bot command response time (simple commands: `/start`, `/stats`) | < 500ms |
| NFR-01.2 | Quiz question delivery (including DB query for next question) | < 800ms |
| NFR-01.3 | AI explanation generation (cache miss) | < 5s |
| NFR-01.4 | AI explanation delivery (cache hit) | < 500ms |
| NFR-01.5 | Duel answer processing (Redis lock acquisition + response) | < 200ms |
| NFR-01.6 | Admin API response time (CRUD operations) | < 1s |
| NFR-01.7 | Leaderboard query (Redis Sorted Set) | < 100ms |

### NFR-02: Scalability

| ID | Requirement |
|----|-------------|
| NFR-02.1 | All services are stateless (state in PostgreSQL/Redis) and horizontally scalable. |
| NFR-02.2 | Bot Gateway can handle concurrent conversations from multiple users without blocking. |
| NFR-02.3 | Duel mode must handle 50+ simultaneous answers to a single question without data loss. |
| NFR-02.4 | Message queue (RabbitMQ) decouples producers from consumers; consumers can be scaled independently. |

### NFR-03: Availability & Resilience

| ID | Requirement |
|----|-------------|
| NFR-03.1 | Circuit breaker on all sync inter-service calls: open after 5 consecutive failures, half-open after 30s. |
| NFR-03.2 | RabbitMQ retry strategy: 3 retries with exponential backoff (1s, 5s, 30s), then Dead Letter Queue (DLQ). |
| NFR-03.3 | Graceful shutdown: all services drain in-flight requests and close connections on SIGTERM. |
| NFR-03.4 | Health check endpoint (`GET /health`) on every service, checking DB, Redis, and RabbitMQ connectivity. |
| NFR-03.5 | Degraded mode: if learning-engine is down, bot still responds with cached data or a friendly error message. |

### NFR-04: Security

| ID | Requirement |
|----|-------------|
| NFR-04.1 | Admin API uses JWT authentication; tokens expire after 24 hours. |
| NFR-04.2 | Telegram webhook endpoint validates the `X-Telegram-Bot-Api-Secret-Token` header. |
| NFR-04.3 | Rate limiting on bot gateway: max 30 requests/minute per user (Telegram ID). |
| NFR-04.4 | Rate limiting on admin API: max 100 requests/minute per IP. |
| NFR-04.5 | All user input is validated using `class-validator` + NestJS `ValidationPipe`. |
| NFR-04.6 | Helmet middleware on both gateways for HTTP security headers. |
| NFR-04.7 | CORS configured on bot-gateway for Admin API routes (whitelist admin-web origin only). |
| NFR-04.8 | No secrets in code; all sensitive values from environment variables, validated at startup. |

### NFR-05: Observability

| ID | Requirement |
|----|-------------|
| NFR-05.1 | Structured JSON logging via `nestjs-pino` on all services. |
| NFR-05.2 | Every request/event carries a `x-correlation-id` header, propagated across all service calls and logged. |
| NFR-05.3 | Log levels: ERROR for failures, WARN for degraded states, INFO for business events, DEBUG for development. |
| NFR-05.4 | Health check endpoints report status of all dependencies (DB, Redis, RabbitMQ). |

### NFR-06: Data Integrity

| ID | Requirement |
|----|-------------|
| NFR-06.1 | Database schema changes are managed via TypeORM migrations (never `synchronize: true` in production). |
| NFR-06.2 | Question deduplication enforced at DB level via UNIQUE index on `content_hash`. |
| NFR-06.3 | Composite UNIQUE constraint on `(user_id, question_id)` in `UserQuestionState` to prevent duplicate SRS records. |
| NFR-06.4 | Foreign key constraints enforced on all entity relationships. |

### NFR-07: Developer Experience

| ID | Requirement |
|----|-------------|
| NFR-07.1 | All infrastructure runs locally via Docker Compose (PostgreSQL, Redis, RabbitMQ, LocalStack S3). |
| NFR-07.2 | Kubernetes manifests provided for local K8S deployment (Minikube/Kind). |
| NFR-07.3 | Environment variable validation at startup using `@nestjs/config` + Joi schema. |
| NFR-07.4 | Shared DTOs, event payloads, and common utilities in a monorepo `shared/` directory with TypeScript path aliases. |
| NFR-07.5 | Each service has an independent `package.json` and can be built/tested in isolation. |

---

## 5. Out of Scope

The following are explicitly **not** included in the current version:

- Email notifications (Telegram-only)
- Multi-admin / role-based access control (single admin)
- Audit logging
- CI/CD pipeline
- Payment / premium features
- Mobile app / web app for end users (Telegram only)
- WebSocket connections (Telegram polling/webhook only)
- Multi-language bot UI (English only for v1)
- Question image/media attachments (text-only questions for v1)

---

## 6. Telegram Bot Command Reference

| Command | Scope | Description |
|---------|-------|-------------|
| `/start` | Private | Register or re-activate user; show welcome message |
| `/quiz` | Private | Start a Marathon (SRS) quiz session |
| `/blitz` | Private | Start a Blitz (random 10–15 questions) session |
| `/exam` | Private | Start a Mock Exam simulation |
| `/duel` | Group | Start a multiplayer duel in a Telegram group |
| `/focus` | Private | Start a Weak Area Focus session (bottom 3 categories) |
| `/stats` | Private | View personal statistics and profile |
| `/leaderboard` | Private/Group | View leaderboard (daily/weekly/monthly/all-time) |
| `/readiness` | Private | View exam readiness score per domain |
| `/achievements` | Private | View unlocked and locked achievements |
| `/settings` | Private | Configure: active certification, daily limit, reminder time, SRS multiplier |
| `/explain` | Private | Request AI explanation for the last answered question |
| `@botname [cert]` | Inline (any chat) | Share a random question inline (read-only) |
