# Notification Service

## 1. Overview

| Property | Value |
|----------|-------|
| **Service Name** | `notification-service` |
| **Port** | 3020 |
| **Type** | Support |
| **Database** | None (stateless — reads user data from identity-service via REST) |
| **Depends On** | RabbitMQ, Redis, identity-service |

The Notification Service is an event-driven service that listens to domain events on RabbitMQ and delivers notifications to users via the Telegram Bot API. It also runs cron jobs for scheduled notifications (daily study reminders, daily challenge broadcasts). It does not own any database — it reads user information from identity-service when needed.

---

## 2. Tech Stack

| Technology | Purpose |
|-----------|---------|
| NestJS | Application framework |
| `amqplib` / `@nestjs/microservices` | Consume events from RabbitMQ |
| `telegraf` / Telegram Bot API (HTTP) | Send messages to users/groups via Telegram |
| `ioredis` | Daily challenge tracking, deduplication of sent notifications |
| `@nestjs/schedule` | Cron jobs (daily reminders, daily challenge) |
| `@nestjs/axios` | HTTP client for identity-service and content-service REST calls |
| `@nestjs/config` + Joi | Environment variable validation |
| `@nestjs/terminus` | Health check endpoint |
| `nestjs-pino` | Structured JSON logging |

---

## 3. Responsibilities

- Consume domain events from RabbitMQ and deliver Telegram notifications
- Schedule and send daily study reminders at per-user preferred times
- Select and broadcast a daily challenge question to all active users
- Send immediate notifications: welcome messages, quiz summaries, duel results, achievement unlocks
- Send admin notifications: ETL sync reports
- Handle message delivery failures with retry and DLQ
- Track daily challenge question history to prevent repeats

---

## 4. Events Consumed

| Event | Routing Key | Action | Notification Target |
|-------|-------------|--------|-------------------|
| User Registered | `user.registered` | Send welcome message with onboarding instructions | New user (private chat) |
| Quiz Completed | `quiz.completed` | Send session summary (score, accuracy, time) | User who completed the quiz |
| Duel Finished | `duel.finished` | Send duel results (winner, scores) | Telegram group where duel occurred |
| SRS Review Due | `srs.review_due` | Send study reminder with question count | User with pending reviews |
| ETL Sync Completed | `etl.sync_completed` | Send sync report (new questions, errors) | Admin only |
| Achievement Unlocked | `achievement.unlocked` | Send congratulation with badge emoji | User who unlocked |

---

## 5. Cron Jobs

### 5.1 Daily Study Reminders

**Schedule:** Runs every 15 minutes (`*/15 * * * *`)

```
1. Query identity-service: GET /users/active-with-reminders
2. For each user where reminder_enabled = true:
   a. Check if current UTC time matches user's reminder_time (±15 min window)
   b. Check Redis: has reminder already been sent today? Key: notify:reminder:{userId}:{date}
   c. If not sent yet:
      - Query learning-engine-service: GET /stats/:userId (questions due for review)
      - Send Telegram message with review count + streak info
      - Set Redis key: notify:reminder:{userId}:{date} (TTL: 24h) to prevent duplicate
```

### 5.2 Daily Challenge Broadcast

**Schedule:** Daily at 09:00 UTC (`0 9 * * *`)

```
1. Check Redis set: daily-challenge:history (IDs of questions used in last 30 days)
2. Query content-service: GET /questions/random?difficulty=HARD&count=1&excludeIds=[history]
3. Store selected question ID in Redis:
   - SET daily-challenge:{date} = {questionId} (TTL: 48h)
   - SADD daily-challenge:history {questionId}
4. Query identity-service: GET /users?status=ACTIVE (all active users)
5. Broadcast question to all users via Telegram (with inline answer buttons)
6. Rate-limit Telegram API calls: max 30 messages/second (Telegram rate limit)
```

### 5.3 Daily Challenge History Cleanup

**Schedule:** Weekly on Sunday at 00:00 UTC (`0 0 * * 0`)

```
1. SRANDMEMBER daily-challenge:history to check size
2. Keep only last 30 entries (trim older ones)
```

---

## 6. Message Templates

### 6.1 Welcome Message

```
🎉 Welcome to AWS Certification Assistant Bot!

I'll help you prepare for IT certification exams using spaced repetition learning.

Get started:
1. Use /settings to select your active certification
2. Use /quiz to start a Marathon (SRS) session
3. Use /blitz for a quick 10-question practice
4. Use /exam to simulate a full exam

Type /help for all available commands.
```

### 6.2 Quiz Completed Summary

```
📊 Quiz Session Complete!

Mode: {mode}
Certification: {certificationCode}
Score: {correctAnswers}/{totalQuestions} ({percentage}%)
Time: {duration}

{conditionalMessage}
// if percentage >= 80: "🌟 Great job! Keep it up!"
// if percentage >= 50: "📈 Good progress! Review your weak areas with /focus"
// if percentage < 50: "💪 Don't give up! Practice makes perfect. Try /focus for targeted review."

Your streak: 🔥 {currentStreak} days
```

### 6.3 Duel Finished

```
🏆 Duel Results!

{rankingList}
// 🥇 @user1 — 4 points
// 🥈 @user2 — 3 points
// 🥉 @user3 — 1 point

Total rounds: {totalRounds}
Questions answered correctly: {totalCorrect}/{totalQuestions}
```

### 6.4 Daily Study Reminder

```
📚 Time to study!

You have {questionCount} questions due for review in {certificationCode}.

Categories to review:
{categoryList}
// • Security (5 questions)
// • Networking (3 questions)

Your streak: 🔥 {currentStreak} days — don't break it!

Start now: /quiz
```

### 6.5 Achievement Unlocked

```
🎊 Achievement Unlocked!

{iconEmoji} {achievementName}

{description}

View all achievements: /achievements
```

### 6.6 Daily Challenge

```
🌟 Daily Challenge!

Today's question ({difficulty}):

{questionContent}

{answerButtons}
// Inline keyboard with answer options

⏰ Answer anytime today — your answer feeds into your SRS progress!
```

### 6.7 ETL Sync Report (Admin Only)

```
📋 ETL Sync Report

Status: {status}
New questions added: {newQuestions}
Duplicates skipped: {duplicatesSkipped}
Errors: {errorsCount}

{errorDetails if errorsCount > 0}
```

---

## 7. Telegram API Rate Limiting

Telegram imposes rate limits on bot message sending:
- **Private chats:** ~30 messages/second
- **Groups:** ~20 messages/minute per group

The notification service implements:
1. **Message queue with rate limiter:** Outgoing messages are queued and sent with configurable delay
2. **Batch sending for broadcasts:** Daily challenge and reminder broadcasts use a token bucket algorithm
3. **Retry on 429 (Too Many Requests):** Respect `retry_after` field from Telegram's error response

---

## 8. Redis Key Reference

| Key Pattern | Type | Purpose | TTL |
|-------------|------|---------|-----|
| `daily-challenge:{date}` | String | Today's daily challenge question ID | 48 hours |
| `daily-challenge:history` | Set | Question IDs used in last 30 days | No TTL (managed by cleanup cron) |
| `notify:reminder:{userId}:{date}` | String | Deduplication flag for daily reminders | 24 hours |
| `notify:rate-limit` | String (counter) | Telegram API rate limit counter | 1 second |

---

## 9. Dead Letter Queue Handling

When a notification fails after 3 retries (RabbitMQ DLQ):

1. Message is routed to `notification.events.dlq`
2. Error details are logged with correlation ID
3. Admin can inspect DLQ via RabbitMQ Management UI
4. Manual retry: admin re-queues messages from DLQ back to main queue

**Failure Categories:**
| Category | Action |
|----------|--------|
| Telegram API 400 (bad request, user blocked bot) | Log and discard — do not retry |
| Telegram API 429 (rate limit) | Retry with `retry_after` delay |
| Telegram API 5xx (server error) | Standard retry (1s, 5s, 30s → DLQ) |
| identity-service unreachable | Standard retry → DLQ |

---

## 10. Health Check

**Endpoint:** `GET /health`

**Checks:**
- RabbitMQ connectivity (main event queue)
- Redis connectivity
- Telegram Bot API reachability (getMe ping)
- identity-service reachability

---

## 11. Environment Variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `PORT` | No | `3020` | HTTP server port |
| `TELEGRAM_BOT_TOKEN` | Yes | — | Telegram Bot API token (same bot as bot-gateway) |
| `RABBITMQ_URL` | Yes | — | RabbitMQ connection string |
| `REDIS_URL` | Yes | — | Redis connection string |
| `IDENTITY_SERVICE_URL` | Yes | — | e.g., `http://identity-service:3010` |
| `CONTENT_SERVICE_URL` | Yes | — | e.g., `http://content-service:3011` |
| `LEARNING_ENGINE_URL` | Yes | — | e.g., `http://learning-engine-service:3012` |
| `TELEGRAM_RATE_LIMIT` | No | `30` | Max Telegram messages per second |
| `DAILY_CHALLENGE_HOUR_UTC` | No | `9` | Hour (UTC) to broadcast daily challenge |
| `REMINDER_CHECK_INTERVAL_MIN` | No | `15` | Minutes between reminder check cycles |

---

## 12. Module Structure

```
notification-service/src/
├── main.ts                            # Bootstrap, shutdown hooks
├── app.module.ts                      # Root module
├── health/
│   ├── health.module.ts
│   └── health.controller.ts           # GET /health
├── events/
│   ├── events.module.ts
│   └── event-consumer.service.ts      # RabbitMQ consumer for all events
├── telegram/
│   ├── telegram.module.ts
│   ├── telegram-sender.service.ts     # Telegram Bot API client with rate limiting
│   └── message-templates.service.ts   # Template rendering for each notification type
├── reminders/
│   ├── reminders.module.ts
│   └── reminders-cron.service.ts      # Daily reminder cron job
├── daily-challenge/
│   ├── daily-challenge.module.ts
│   └── daily-challenge-cron.service.ts # Daily challenge selection + broadcast
├── services/
│   ├── identity-client.service.ts     # HTTP client for identity-service
│   ├── content-client.service.ts      # HTTP client for content-service
│   └── learning-client.service.ts     # HTTP client for learning-engine-service
└── common/
    ├── interceptors/
    │   └── correlation-id.interceptor.ts
    └── filters/
        └── http-exception.filter.ts
```
