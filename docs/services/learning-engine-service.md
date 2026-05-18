# Learning Engine Service

## 1. Overview

| Property | Value |
|----------|-------|
| **Service Name** | `learning-engine-service` |
| **Port** | 3012 |
| **Type** | Core Business |
| **Database** | PostgreSQL — schema: `learning` |
| **Depends On** | PostgreSQL, Redis, RabbitMQ |

The Learning Engine Service is the **most complex service** in the system. It owns all learning-related business logic: the SM-2 spaced repetition algorithm, quiz session management (Marathon, Blitz, Mock Exam, Focus), duel winner determination with distributed locking, leaderboard computation via Redis Sorted Sets, daily streak tracking, and achievement unlocking.

---

## 2. Tech Stack

| Technology | Purpose |
|-----------|---------|
| NestJS | Application framework |
| TypeORM | ORM for PostgreSQL |
| `ioredis` | Leaderboard (Sorted Sets), duel locks (SETNX), readiness score cache |
| `amqplib` / `@nestjs/microservices` | Consume and publish events via RabbitMQ |
| `@nestjs/config` + Joi | Environment variable validation |
| `@nestjs/terminus` | Health check endpoint |
| `@nestjs/schedule` | Cron jobs (streak reset, SRS review due notifications) |
| `class-validator` + `class-transformer` | Request validation |
| `nestjs-pino` | Structured JSON logging |

---

## 3. Responsibilities

- **SRS Algorithm (SM-2):** Calculate next review date, easiness factor, interval for each user-question pair
- **Quiz Sessions:** Create and manage sessions for all modes (Marathon, Blitz, Mock Exam, Duel, Focus)
- **Duel Logic:** Process duel answers with Redis distributed lock, determine winners, track scores
- **Leaderboard:** Maintain real-time leaderboards using Redis Sorted Sets
- **Streaks:** Track daily study streaks, detect gaps, reset when needed
- **Achievements:** Check and unlock predefined achievements based on user activity
- **Exam Readiness:** Calculate per-domain mastery scores
- **Weak Area Analysis:** Identify user's weakest categories for focused practice
- Consume events from RabbitMQ (`question.answered`, `duel.started`, `duel.answer_submitted`, `content.updated`)
- Publish events to RabbitMQ (`quiz.completed`, `duel.finished`, `srs.review_due`, `achievement.unlocked`)

---

## 4. Database Schema (`learning`)

### 4.1 Entity: `UserQuestionState`

Tracks each user's SRS progress on each question.

```sql
CREATE TABLE learning.user_question_states (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id           UUID NOT NULL,
    question_id       UUID NOT NULL,
    repetition_count  INT NOT NULL DEFAULT 0,
    easiness_factor   REAL NOT NULL DEFAULT 2.5,
    interval_days     INT NOT NULL DEFAULT 1,
    next_review_date  DATE NOT NULL DEFAULT CURRENT_DATE,
    last_reviewed_at  TIMESTAMP,

    CONSTRAINT uq_uqs_user_question UNIQUE (user_id, question_id)
);

CREATE INDEX idx_uqs_next_review ON learning.user_question_states (user_id, next_review_date);
CREATE INDEX idx_uqs_user ON learning.user_question_states (user_id);
```

### 4.2 Entity: `QuizSession`

```sql
CREATE TABLE learning.quiz_sessions (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id           UUID NOT NULL,
    certification_id  UUID NOT NULL,
    mode              VARCHAR(20) NOT NULL,    -- MARATHON, BLITZ, MOCK_EXAM, DUEL, FOCUS
    status            VARCHAR(20) NOT NULL DEFAULT 'IN_PROGRESS', -- IN_PROGRESS, COMPLETED, ABANDONED
    total_questions   INT NOT NULL DEFAULT 0,
    correct_answers   INT NOT NULL DEFAULT 0,
    score             INT NOT NULL DEFAULT 0,
    started_at        TIMESTAMP NOT NULL DEFAULT NOW(),
    completed_at      TIMESTAMP,

    CONSTRAINT chk_session_mode CHECK (mode IN ('MARATHON', 'BLITZ', 'MOCK_EXAM', 'DUEL', 'FOCUS'))
);

CREATE INDEX idx_sessions_user_status ON learning.quiz_sessions (user_id, status);
CREATE INDEX idx_sessions_user_mode ON learning.quiz_sessions (user_id, mode);
```

### 4.3 Entity: `QuizSessionQuestion`

```sql
CREATE TABLE learning.quiz_session_questions (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id          UUID NOT NULL,
    question_id         UUID NOT NULL,
    selected_answer_id  UUID,
    is_correct          BOOLEAN,
    time_taken_ms       INT,
    question_order      INT NOT NULL,
    answered_at         TIMESTAMP,

    CONSTRAINT fk_qsq_session FOREIGN KEY (session_id)
        REFERENCES learning.quiz_sessions(id) ON DELETE CASCADE
);

CREATE INDEX idx_qsq_session ON learning.quiz_session_questions (session_id);
CREATE INDEX idx_qsq_question ON learning.quiz_session_questions (question_id);
```

### 4.4 Entity: `Duel`

```sql
CREATE TABLE learning.duels (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    telegram_group_id   BIGINT NOT NULL,
    certification_id    UUID NOT NULL,
    status              VARCHAR(20) NOT NULL DEFAULT 'WAITING', -- WAITING, IN_PROGRESS, FINISHED
    total_rounds        INT NOT NULL DEFAULT 5,
    current_round       INT NOT NULL DEFAULT 0,
    timeout_seconds     INT NOT NULL DEFAULT 60,
    created_at          TIMESTAMP NOT NULL DEFAULT NOW(),
    finished_at         TIMESTAMP,

    CONSTRAINT chk_timeout CHECK (timeout_seconds BETWEEN 10 AND 600)
);

CREATE INDEX idx_duels_group_status ON learning.duels (telegram_group_id, status);
```

### 4.5 Entity: `DuelParticipant`

```sql
CREATE TABLE learning.duel_participants (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    duel_id        UUID NOT NULL,
    user_id        UUID NOT NULL,
    score          INT NOT NULL DEFAULT 0,
    is_correct     BOOLEAN,
    time_taken_ms  INT,
    answered_at    TIMESTAMP,

    CONSTRAINT fk_dp_duel FOREIGN KEY (duel_id)
        REFERENCES learning.duels(id) ON DELETE CASCADE,
    CONSTRAINT uq_dp_duel_user UNIQUE (duel_id, user_id)
);

CREATE INDEX idx_dp_duel ON learning.duel_participants (duel_id);
```

### 4.6 Entity: `UserStreak`

```sql
CREATE TABLE learning.user_streaks (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id             UUID NOT NULL,
    current_streak      INT NOT NULL DEFAULT 0,
    longest_streak      INT NOT NULL DEFAULT 0,
    last_activity_date  DATE,

    CONSTRAINT uq_user_streaks_user UNIQUE (user_id)
);
```

### 4.7 Entity: `Achievement`

```sql
CREATE TABLE learning.achievements (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code            VARCHAR(50) NOT NULL,
    name            VARCHAR(255) NOT NULL,
    description     TEXT,
    icon_emoji      VARCHAR(10),
    criteria_type   VARCHAR(50) NOT NULL,  -- STREAK, QUESTIONS_ANSWERED, DUEL_WIN, MOCK_EXAM_PASSED
    criteria_value  INT NOT NULL,

    CONSTRAINT uq_achievements_code UNIQUE (code)
);
```

**Seed Data:**

| Code | Name | Criteria Type | Value | Emoji |
|------|------|--------------|-------|-------|
| `STREAK_7` | 7-Day Streak | STREAK | 7 | 🔥 |
| `STREAK_30` | 30-Day Streak | STREAK | 30 | 💪 |
| `STREAK_100` | 100-Day Streak | STREAK | 100 | 🏆 |
| `QUESTIONS_100` | Century | QUESTIONS_ANSWERED | 100 | 💯 |
| `QUESTIONS_500` | Scholar | QUESTIONS_ANSWERED | 500 | 📚 |
| `QUESTIONS_1000` | Master | QUESTIONS_ANSWERED | 1000 | 🎓 |
| `FIRST_DUEL_WIN` | Challenger | DUEL_WIN | 1 | ⚔️ |
| `MOCK_EXAM_PASSED` | Certified Ready | MOCK_EXAM_PASSED | 1 | ✅ |

### 4.8 Entity: `UserAchievement`

```sql
CREATE TABLE learning.user_achievements (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         UUID NOT NULL,
    achievement_id  UUID NOT NULL,
    unlocked_at     TIMESTAMP NOT NULL DEFAULT NOW(),

    CONSTRAINT fk_ua_achievement FOREIGN KEY (achievement_id)
        REFERENCES learning.achievements(id) ON DELETE CASCADE,
    CONSTRAINT uq_ua_user_achievement UNIQUE (user_id, achievement_id)
);

CREATE INDEX idx_ua_user ON learning.user_achievements (user_id);
```

### 4.9 Indexes Summary

| Table | Index | Purpose |
|-------|-------|---------|
| `user_question_states` | `uq_uqs_user_question` (UNIQUE) | One SRS state per user-question |
| `user_question_states` | `idx_uqs_next_review` | Query questions due for review |
| `quiz_sessions` | `idx_sessions_user_status` | Find active sessions |
| `quiz_sessions` | `idx_sessions_user_mode` | Stats by mode |
| `quiz_session_questions` | `idx_qsq_session` | Fetch questions in a session |
| `quiz_session_questions` | `idx_qsq_question` | Analytics per question |
| `duels` | `idx_duels_group_status` | Find active duel in a group |
| `duel_participants` | `uq_dp_duel_user` (UNIQUE) | One entry per user per duel |
| `user_streaks` | `uq_user_streaks_user` (UNIQUE) | One streak per user |
| `achievements` | `uq_achievements_code` (UNIQUE) | Lookup by code |
| `user_achievements` | `uq_ua_user_achievement` (UNIQUE) | Prevent duplicate unlocks |

---

## 5. SM-2 Algorithm Specification

### 5.1 Core Algorithm

After each answer, update `UserQuestionState`:

```typescript
function updateSRS(state: UserQuestionState, isCorrect: boolean, qualityScore: number): UserQuestionState {
  // qualityScore: 0-5 scale (derived from correctness + time taken)
  //   5 = correct, fast
  //   4 = correct, normal
  //   3 = correct, slow
  //   2 = incorrect, close (partial understanding)
  //   1 = incorrect
  //   0 = complete blank

  if (isCorrect && qualityScore >= 3) {
    state.repetitionCount += 1;

    if (state.repetitionCount === 1) {
      state.intervalDays = 1;
    } else if (state.repetitionCount === 2) {
      state.intervalDays = 6;
    } else {
      state.intervalDays = Math.round(state.intervalDays * state.easinessFactor);
    }

    state.easinessFactor = Math.max(
      1.3,
      state.easinessFactor + 0.1 - (5 - qualityScore) * (0.08 + (5 - qualityScore) * 0.02)
    );
  } else {
    // Incorrect → reset
    state.repetitionCount = 0;
    state.intervalDays = 1;
  }

  // Apply user's SRS multiplier (from UserSettings)
  const effectiveInterval = Math.round(state.intervalDays * userSettings.srsIntervalMultiplier);

  state.nextReviewDate = addDays(today, effectiveInterval);
  state.lastReviewedAt = now;

  return state;
}
```

### 5.2 Quality Score Derivation

| Condition | Quality Score |
|-----------|--------------|
| Correct, answered in < 10s | 5 |
| Correct, answered in 10–30s | 4 |
| Correct, answered in > 30s | 3 |
| Incorrect | 1 |

### 5.3 Inactivity Reset

Cron job runs daily at 00:00 UTC:

```sql
-- Reset all overdue SRS states where user has been inactive for 3+ days
UPDATE learning.user_question_states
SET repetition_count = 0,
    interval_days = 1,
    next_review_date = CURRENT_DATE
WHERE last_reviewed_at < NOW() - INTERVAL '3 days'
  AND next_review_date < CURRENT_DATE;
```

### 5.4 Question Selection for Marathon Mode

```sql
-- Get questions due for review (SRS queue)
SELECT q.* FROM content.questions q
JOIN learning.user_question_states uqs ON uqs.question_id = q.id
WHERE uqs.user_id = :userId
  AND uqs.next_review_date <= CURRENT_DATE
  AND q.certification_id = :certificationId
ORDER BY uqs.next_review_date ASC
LIMIT :dailyQuestionLimit;

-- If SRS queue is empty → introduce new questions (not yet in user_question_states)
SELECT q.* FROM content.questions q
WHERE q.certification_id = :certificationId
  AND q.id NOT IN (
    SELECT question_id FROM learning.user_question_states WHERE user_id = :userId
  )
ORDER BY RANDOM()
LIMIT :remainingCount;
```

---

## 6. Duel Logic

### 6.1 Race Condition Handling (Redis SETNX)

When multiple users answer a duel question simultaneously:

```typescript
async processDuelAnswer(duelId: string, questionId: string, userId: string, answerId: string): Promise<boolean> {
  const lockKey = `duel:${duelId}:q:${questionId}:lock`;

  // Only the first correct answer acquires the lock
  const isCorrect = await this.checkAnswer(questionId, answerId);

  if (isCorrect) {
    const acquired = await this.redis.set(lockKey, userId, 'NX', 'EX', 30);
    if (acquired) {
      // This user is the first correct answer → award point
      await this.awardDuelPoint(duelId, userId);
      return true;
    }
    // Lock already taken → not the first correct answer
    return false;
  }

  // Record incorrect answer (no lock needed)
  await this.recordDuelAnswer(duelId, userId, false);
  return false;
}
```

### 6.2 Duel Flow

```
1. bot-gateway publishes duel.started { duelId, groupId, certificationId, timeoutSeconds, totalRounds }
2. learning-engine creates Duel record (status: IN_PROGRESS, currentRound: 1)
3. For each round:
   a. Select random question for current round
   b. bot-gateway sends question to group
   c. Users answer → bot-gateway publishes duel.answer_submitted for each
   d. learning-engine processes answers (Redis lock for race condition)
   e. After timeout → advance to next round
4. After all rounds → publish duel.finished { duelId, winnerId, scores[] }
5. Set duel status = FINISHED
```

### 6.3 Duel Timeout

Each question has a Redis key with TTL = `timeout_seconds`. When the TTL expires (checked via cron or Redis keyspace notification), the round advances automatically.

---

## 7. Leaderboard (Redis Sorted Sets)

### 7.1 Key Schema

| Redis Key | Scope | Updated When |
|-----------|-------|-------------|
| `leaderboard:global:daily:{date}` | All certs, today | On every correct answer |
| `leaderboard:global:weekly:{weekStart}` | All certs, this week | On every correct answer |
| `leaderboard:global:monthly:{monthStart}` | All certs, this month | On every correct answer |
| `leaderboard:global:alltime` | All certs, lifetime | On every correct answer |
| `leaderboard:{certCode}:daily:{date}` | Per cert, today | On correct answer for that cert |
| `leaderboard:{certCode}:weekly:{weekStart}` | Per cert, this week | On correct answer for that cert |
| `leaderboard:{certCode}:monthly:{monthStart}` | Per cert, this month | On correct answer for that cert |
| `leaderboard:{certCode}:alltime` | Per cert, lifetime | On correct answer for that cert |

### 7.2 Operations

```typescript
// Add score for a user
await redis.zincrby(`leaderboard:global:daily:2026-03-25`, 1, userId);
await redis.zincrby(`leaderboard:AWS-SAA-C03:daily:2026-03-25`, 1, userId);

// Get top N
const top10 = await redis.zrevrangebyscore(key, '+inf', '-inf', 'WITHSCORES', 'LIMIT', 0, 10);

// Get user's rank (0-indexed)
const rank = await redis.zrevrank(key, userId);

// Get user's score
const score = await redis.zscore(key, userId);
```

### 7.3 TTL Strategy

| Scope | TTL |
|-------|-----|
| Daily | 48 hours (keep yesterday for comparison) |
| Weekly | 14 days |
| Monthly | 60 days |
| All-time | No TTL |

---

## 8. Streaks

### 8.1 Update Logic

Called after every `question.answered` event:

```typescript
async updateStreak(userId: string): Promise<void> {
  const streak = await this.userStreakRepo.findOne({ where: { userId } });
  const today = new Date().toISOString().split('T')[0]; // YYYY-MM-DD

  if (!streak) {
    // First activity ever
    await this.userStreakRepo.save({ userId, currentStreak: 1, longestStreak: 1, lastActivityDate: today });
    return;
  }

  if (streak.lastActivityDate === today) return; // Already counted today

  const yesterday = subDays(new Date(), 1).toISOString().split('T')[0];

  if (streak.lastActivityDate === yesterday) {
    // Consecutive day → increment
    streak.currentStreak += 1;
    streak.longestStreak = Math.max(streak.longestStreak, streak.currentStreak);
  } else {
    // Missed day(s) → reset
    streak.currentStreak = 1;
  }

  streak.lastActivityDate = today;
  await this.userStreakRepo.save(streak);

  // Check streak-based achievements
  await this.checkAchievements(userId, 'STREAK', streak.currentStreak);
}
```

---

## 9. Achievements

### 9.1 Check Logic

Called after relevant events (answer, duel win, mock exam complete, streak update):

```typescript
async checkAchievements(userId: string, criteriaType: string, currentValue: number): Promise<void> {
  const eligibleAchievements = await this.achievementRepo.find({
    where: { criteriaType, criteriaValue: LessThanOrEqual(currentValue) }
  });

  for (const achievement of eligibleAchievements) {
    const existing = await this.userAchievementRepo.findOne({
      where: { userId, achievementId: achievement.id }
    });

    if (!existing) {
      await this.userAchievementRepo.save({ userId, achievementId: achievement.id });
      await this.eventPublisher.publish('achievement.unlocked', {
        userId,
        achievementCode: achievement.code,
        achievementName: achievement.name,
        iconEmoji: achievement.iconEmoji,
      });
    }
  }
}
```

---

## 10. Exam Readiness Score

### 10.1 Calculation

```typescript
async calculateReadiness(userId: string, certificationId: string): Promise<ReadinessScore> {
  // Check Redis cache first
  const cached = await this.redis.get(`readiness:${userId}:${certificationId}`);
  if (cached) return JSON.parse(cached);

  const categories = await this.getCategories(certificationId);
  const domainScores = [];

  for (const category of categories) {
    const totalQuestions = await this.getTotalQuestionCount(certificationId, category.id);
    const masteredQuestions = await this.getMasteredCount(userId, category.id);
    // "Mastered" = repetitionCount >= 3 AND easinessFactor >= 2.0

    domainScores.push({
      categoryId: category.id,
      categoryName: category.name,
      mastery: totalQuestions > 0 ? masteredQuestions / totalQuestions : 0,
      total: totalQuestions,
      mastered: masteredQuestions,
    });
  }

  const overallReadiness = domainScores.reduce((sum, d) => sum + d.mastery, 0) / domainScores.length;

  const result = { overallReadiness, domains: domainScores };

  // Cache for 1 hour
  await this.redis.set(`readiness:${userId}:${certificationId}`, JSON.stringify(result), 'EX', 3600);

  return result;
}
```

---

## 11. Events Consumed

| Event | Routing Key | Handler | Action |
|-------|-------------|---------|--------|
| Question Answered | `question.answered` | `handleQuestionAnswered()` | Update SRS state, update leaderboard, update streak, check achievements |
| Duel Started | `duel.started` | `handleDuelStarted()` | Create Duel record, initialize rounds |
| Duel Answer Submitted | `duel.answer_submitted` | `handleDuelAnswer()` | Process with Redis lock, record result |
| Content Updated | `content.updated` | `handleContentUpdated()` | Invalidate cached readiness scores |

## 12. Events Published

| Event | Routing Key | Trigger | Payload |
|-------|-------------|---------|---------|
| Quiz Completed | `quiz.completed` | Session reaches last question or user submits | `{ userId, sessionId, score, mode, correctAnswers, totalQuestions, certificationCode }` |
| Duel Finished | `duel.finished` | All rounds completed or all participants answered | `{ duelId, groupId, winnerId, scores: [{ userId, score }] }` |
| SRS Review Due | `srs.review_due` | Daily cron job detects users with pending reviews | `{ userId, telegramId, questionCount, categories[] }` |
| Achievement Unlocked | `achievement.unlocked` | User meets achievement criteria | `{ userId, achievementCode, achievementName, iconEmoji }` |

---

## 13. Internal REST API

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/sessions` | Create a new quiz session |
| GET | `/sessions/:userId/active` | Get user's active (in-progress) session |
| PATCH | `/sessions/:id/complete` | Mark session as completed |
| GET | `/stats/:userId` | Get user's overall statistics |
| GET | `/leaderboard` | Query leaderboard (params: `type`, `certCode`, `limit`) |
| GET | `/readiness/:userId` | Get exam readiness score |
| GET | `/focus/:userId` | Get weakest 3 categories for focused practice |
| GET | `/streaks/:userId` | Get user's streak data |
| GET | `/achievements/:userId` | Get user's achievements (unlocked + locked) |

---

## 14. Cron Jobs

| Schedule | Job | Description |
|----------|-----|-------------|
| `0 0 * * *` (daily midnight UTC) | SRS Inactivity Reset | Reset overdue SRS states for inactive users (3+ days) |
| `0 * * * *` (every hour) | SRS Review Due Check | Find users with pending reviews, publish `srs.review_due` events |
| `0 0 * * *` (daily midnight UTC) | Leaderboard Cleanup | Remove expired daily/weekly leaderboard keys |

---

## 15. Health Check

**Endpoint:** `GET /health`

**Checks:**
- PostgreSQL connectivity
- Redis connectivity
- RabbitMQ connectivity

---

## 16. Environment Variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `PORT` | No | `3012` | HTTP server port |
| `DATABASE_URL` | Yes | — | PostgreSQL connection string |
| `DB_SCHEMA` | No | `learning` | PostgreSQL schema name |
| `REDIS_URL` | Yes | — | Redis connection string |
| `RABBITMQ_URL` | Yes | — | RabbitMQ connection string |
| `SRS_INACTIVITY_DAYS` | No | `3` | Days of inactivity before SRS reset |
| `DEFAULT_DUEL_TIMEOUT` | No | `60` | Default duel question timeout (seconds) |
| `DEFAULT_DUEL_ROUNDS` | No | `5` | Default number of duel rounds |

---

## 17. Module Structure

```
learning-engine-service/src/
├── main.ts
├── app.module.ts
├── database/
│   ├── database.module.ts              # TypeORM connection (learning schema)
│   └── migrations/
├── health/
│   ├── health.module.ts
│   └── health.controller.ts
├── srs/
│   ├── srs.module.ts
│   ├── srs.service.ts                  # SM-2 algorithm implementation
│   ├── srs-cron.service.ts             # Inactivity reset + review due checks
│   └── entities/
│       └── user-question-state.entity.ts
├── sessions/
│   ├── sessions.module.ts
│   ├── sessions.controller.ts          # REST API for session management
│   ├── sessions.service.ts             # Session creation, completion, stats
│   └── entities/
│       ├── quiz-session.entity.ts
│       └── quiz-session-question.entity.ts
├── duels/
│   ├── duels.module.ts
│   ├── duels.service.ts                # Duel logic, Redis lock, scoring
│   └── entities/
│       ├── duel.entity.ts
│       └── duel-participant.entity.ts
├── leaderboard/
│   ├── leaderboard.module.ts
│   ├── leaderboard.controller.ts       # REST API for leaderboard queries
│   ├── leaderboard.service.ts          # Redis Sorted Set operations
│   └── leaderboard-cron.service.ts     # Cleanup expired keys
├── streaks/
│   ├── streaks.module.ts
│   ├── streaks.service.ts              # Streak tracking logic
│   └── entities/
│       └── user-streak.entity.ts
├── achievements/
│   ├── achievements.module.ts
│   ├── achievements.controller.ts      # REST API for achievements
│   ├── achievements.service.ts         # Achievement check + unlock logic
│   └── entities/
│       ├── achievement.entity.ts
│       └── user-achievement.entity.ts
├── readiness/
│   ├── readiness.module.ts
│   ├── readiness.controller.ts
│   └── readiness.service.ts            # Exam readiness calculation + Redis cache
├── focus/
│   ├── focus.module.ts
│   ├── focus.controller.ts
│   └── focus.service.ts                # Weak area analysis
├── events/
│   ├── events.module.ts
│   ├── event-publisher.service.ts      # Publish to RabbitMQ
│   └── event-consumer.service.ts       # Consume from RabbitMQ (question.answered, duel.*, content.*)
└── common/
    ├── interceptors/
    │   └── correlation-id.interceptor.ts
    └── filters/
        └── http-exception.filter.ts
```
