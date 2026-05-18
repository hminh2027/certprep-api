# Content Service

## 1. Overview

| Property | Value |
|----------|-------|
| **Service Name** | `content-service` |
| **Port** | 3011 |
| **Type** | Core Business |
| **Database** | PostgreSQL — schema: `content` |
| **Depends On** | PostgreSQL, RabbitMQ, LocalStack S3 |

The Content Service owns the question bank — certifications, categories, questions, and answers. It provides CRUD operations for admin management and read APIs for the bot to fetch questions. It also runs the ETL pipeline to import questions from Google Sheets, with deduplication via content hashing.

---

## 2. Tech Stack

| Technology | Purpose |
|-----------|---------|
| NestJS | Application framework |
| TypeORM | ORM for PostgreSQL |
| `@aws-sdk/client-s3` | S3 client for LocalStack (ETL raw file storage) |
| `amqplib` / `@nestjs/microservices` | Publish events to RabbitMQ |
| `@nestjs/config` + Joi | Environment variable validation |
| `@nestjs/terminus` | Health check endpoint |
| `class-validator` + `class-transformer` | Request validation |
| `nestjs-pino` | Structured JSON logging |
| `crypto` (Node.js built-in) | SHA-256 hashing for question deduplication |

---

## 3. Responsibilities

- CRUD operations for Certifications, Categories, Questions, Answers
- Question deduplication via SHA-256 content hash (UNIQUE index)
- ETL pipeline: fetch from Google Sheets → store raw in S3 → transform → deduplicate → insert into PostgreSQL
- Serve questions to bot-gateway for quiz sessions (random, next-due, by category, exam set)
- Publish `content.updated` and `etl.sync_completed` events to RabbitMQ

---

## 4. Database Schema (`content`)

### 4.1 Entity: `Certification`

```sql
CREATE TABLE content.certifications (
    id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code                     VARCHAR(50) NOT NULL,
    name                     VARCHAR(255) NOT NULL,
    provider                 VARCHAR(50) NOT NULL,       -- AWS, Azure, GCP
    exam_question_count      INT NOT NULL DEFAULT 65,
    exam_time_limit_minutes  INT NOT NULL DEFAULT 130,
    exam_passing_score       REAL NOT NULL DEFAULT 0.72,
    is_active                BOOLEAN NOT NULL DEFAULT TRUE,
    created_at               TIMESTAMP NOT NULL DEFAULT NOW(),

    CONSTRAINT uq_certifications_code UNIQUE (code)
);
```

### 4.2 Entity: `Category`

```sql
CREATE TABLE content.categories (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    certification_id  UUID NOT NULL,
    name              VARCHAR(255) NOT NULL,
    slug              VARCHAR(255) NOT NULL,
    description       TEXT,

    CONSTRAINT fk_categories_certification FOREIGN KEY (certification_id)
        REFERENCES content.certifications(id) ON DELETE CASCADE,
    CONSTRAINT uq_categories_cert_slug UNIQUE (certification_id, slug)
);

CREATE INDEX idx_categories_certification ON content.categories (certification_id);
```

### 4.3 Entity: `Question`

```sql
CREATE TABLE content.questions (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    content           TEXT NOT NULL,
    content_hash      VARCHAR(64) NOT NULL,  -- SHA-256 hex
    certification_id  UUID NOT NULL,
    category_id       UUID,
    difficulty        VARCHAR(10) NOT NULL DEFAULT 'MEDIUM', -- EASY, MEDIUM, HARD
    source            VARCHAR(20) NOT NULL DEFAULT 'MANUAL', -- MANUAL, GOOGLE_SHEETS
    created_at        TIMESTAMP NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMP NOT NULL DEFAULT NOW(),

    CONSTRAINT uq_questions_content_hash UNIQUE (content_hash),
    CONSTRAINT fk_questions_certification FOREIGN KEY (certification_id)
        REFERENCES content.certifications(id) ON DELETE CASCADE,
    CONSTRAINT fk_questions_category FOREIGN KEY (category_id)
        REFERENCES content.categories(id) ON DELETE SET NULL
);

CREATE INDEX idx_questions_certification ON content.questions (certification_id);
CREATE INDEX idx_questions_category ON content.questions (category_id);
CREATE INDEX idx_questions_difficulty ON content.questions (certification_id, difficulty);
```

### 4.4 Entity: `Answer`

```sql
CREATE TABLE content.answers (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    question_id    UUID NOT NULL,
    content        TEXT NOT NULL,
    is_correct     BOOLEAN NOT NULL DEFAULT FALSE,
    display_order  INT NOT NULL DEFAULT 0,

    CONSTRAINT fk_answers_question FOREIGN KEY (question_id)
        REFERENCES content.questions(id) ON DELETE CASCADE
);

CREATE INDEX idx_answers_question ON content.answers (question_id);
```

### 4.5 Entity: `EtlSyncLog`

```sql
CREATE TABLE content.etl_sync_logs (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    status              VARCHAR(20) NOT NULL DEFAULT 'IN_PROGRESS', -- IN_PROGRESS, COMPLETED, FAILED
    source_url          TEXT NOT NULL,
    s3_raw_key          VARCHAR(500),          -- S3 object key for raw backup
    new_questions       INT NOT NULL DEFAULT 0,
    duplicates_skipped  INT NOT NULL DEFAULT 0,
    errors_count        INT NOT NULL DEFAULT 0,
    error_details       JSONB,
    started_at          TIMESTAMP NOT NULL DEFAULT NOW(),
    completed_at        TIMESTAMP
);
```

### 4.6 Indexes Summary

| Table | Index | Type | Purpose |
|-------|-------|------|---------|
| `certifications` | `uq_certifications_code` | UNIQUE | Lookup by cert code |
| `categories` | `uq_categories_cert_slug` | UNIQUE (composite) | Unique slug per certification |
| `categories` | `idx_categories_certification` | B-tree | Filter categories by cert |
| `questions` | `uq_questions_content_hash` | UNIQUE | Deduplication |
| `questions` | `idx_questions_certification` | B-tree | Filter by certification |
| `questions` | `idx_questions_category` | B-tree | Filter by category |
| `questions` | `idx_questions_difficulty` | B-tree (composite) | Filter by cert + difficulty |
| `answers` | `idx_answers_question` | B-tree | Fetch answers for a question |

---

## 5. Internal REST API

### 5.1 Certifications

| Method | Endpoint | Description | Request Body |
|--------|----------|-------------|-------------|
| GET | `/certifications` | List all certifications (optionally filter by `active=true`) | — |
| GET | `/certifications/:id` | Get certification by ID | — |
| POST | `/certifications` | Create certification | `{ code, name, provider, examQuestionCount?, examTimeLimitMinutes?, examPassingScore? }` |
| PUT | `/certifications/:id` | Update certification | Partial certification fields |
| DELETE | `/certifications/:id` | Soft-delete (set `is_active = false`) | — |

### 5.2 Categories

| Method | Endpoint | Description | Request Body |
|--------|----------|-------------|-------------|
| GET | `/certifications/:certId/categories` | List categories for a certification | — |
| POST | `/certifications/:certId/categories` | Create category | `{ name, slug, description? }` |
| PUT | `/categories/:id` | Update category | Partial category fields |
| DELETE | `/categories/:id` | Delete category | — |

### 5.3 Questions

| Method | Endpoint | Description | Query Params |
|--------|----------|-------------|-------------|
| GET | `/questions` | List questions (paginated) | `certificationId`, `categoryId`, `difficulty`, `source`, `page`, `limit` |
| GET | `/questions/:id` | Get question with all answers | — |
| POST | `/questions` | Create question with answers | Body: `{ content, certificationId, categoryId?, difficulty, answers[] }` |
| PUT | `/questions/:id` | Update question (and answers) | Body: updated question fields |
| DELETE | `/questions/:id` | Delete question and answers | — |

### 5.4 Question Retrieval (for bot-gateway)

| Method | Endpoint | Description | Query Params |
|--------|----------|-------------|-------------|
| GET | `/questions/random` | Get N random questions for a certification | `certificationId`, `count`, `excludeIds[]` |
| GET | `/questions/exam` | Get a full exam set (based on cert's `exam_question_count`) | `certificationId` |
| GET | `/questions/next` | Get next due question for a user's SRS session | `certificationId`, `userId` |
| GET | `/questions/by-categories` | Get questions from specific categories | `categoryIds[]`, `count` |
| GET | `/questions/count` | Get total question count for a certification | `certificationId` |

### 5.5 ETL

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/etl/sync` | Trigger manual ETL sync |
| GET | `/etl/history` | Get ETL sync history (paginated) |

---

## 6. ETL Pipeline

### 6.1 Flow

```
1. Admin triggers sync → POST /etl/sync { sourceUrl: "https://docs.google.com/spreadsheets/..." }
2. Create EtlSyncLog record (status: IN_PROGRESS)
3. Fetch CSV/JSON from Google Sheets public URL
4. Upload raw data to S3 bucket (quiz-etl-raw) as backup
   → Key: etl/{date}/{timestamp}-raw.json
5. Transform: parse rows into Question + Answer objects
6. Deduplicate: compute SHA-256 of question content
   → Skip if content_hash already exists in DB
7. Insert new questions (bulk insert with ON CONFLICT DO NOTHING)
8. Update EtlSyncLog (status: COMPLETED, counts)
9. Publish etl.sync_completed event
10. Publish content.updated events for each new question
```

### 6.2 Deduplication Strategy

```typescript
// SHA-256 of normalized question content
const hash = crypto
  .createHash('sha256')
  .update(question.content.trim().toLowerCase())
  .digest('hex');
```

- Deduplication is enforced at both application level (pre-check) and database level (UNIQUE constraint on `content_hash`).
- On UNIQUE violation during bulk insert → skip that row (not an error).

### 6.3 Google Sheets Expected Format

| Column | Description |
|--------|-------------|
| `question` | Question text |
| `option_a` | Answer option A |
| `option_b` | Answer option B |
| `option_c` | Answer option C |
| `option_d` | Answer option D |
| `correct_answer` | `A`, `B`, `C`, or `D` |
| `difficulty` | `EASY`, `MEDIUM`, or `HARD` |
| `category` | Category slug (must match existing category) |

---

## 7. Events Published

| Event | Routing Key | Trigger | Payload |
|-------|-------------|---------|---------|
| Content Updated | `content.updated` | Question created, updated, or deleted | `{ questionId, certificationId, action: 'CREATED' \| 'UPDATED' \| 'DELETED' }` |
| ETL Sync Completed | `etl.sync_completed` | ETL pipeline finishes | `{ syncLogId, newQuestions, duplicatesSkipped, errorsCount, errors[] }` |

---

## 8. Business Rules

1. **Question must have 2–6 answers**, at least one marked `is_correct = true`.
2. **Content hash** is computed on create/update. If the hash already exists for a different question, the operation is rejected with `409 Conflict`.
3. **Certification soft delete**: Setting `is_active = false` hides it from the bot but preserves data. Questions under it remain in DB.
4. **Category deletion**: Sets `category_id = NULL` on associated questions (ON DELETE SET NULL).

---

## 9. Health Check

**Endpoint:** `GET /health`

**Checks:**
- PostgreSQL connectivity
- RabbitMQ connectivity
- LocalStack S3 connectivity (bucket existence check)

---

## 10. Environment Variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `PORT` | No | `3011` | HTTP server port |
| `DATABASE_URL` | Yes | — | PostgreSQL connection string |
| `DB_SCHEMA` | No | `content` | PostgreSQL schema name |
| `RABBITMQ_URL` | Yes | — | RabbitMQ connection string |
| `AWS_ENDPOINT` | Yes | — | LocalStack endpoint (e.g., `http://localstack:4566`) |
| `AWS_REGION` | No | `us-east-1` | AWS region for S3 |
| `AWS_ACCESS_KEY_ID` | No | `test` | LocalStack access key |
| `AWS_SECRET_ACCESS_KEY` | No | `test` | LocalStack secret key |
| `S3_ETL_BUCKET` | No | `quiz-etl-raw` | S3 bucket for ETL raw backups |

---

## 11. Module Structure

```
content-service/src/
├── main.ts                          # Bootstrap, global pipes, shutdown hooks
├── app.module.ts                    # Root module
├── database/
│   ├── database.module.ts           # TypeORM connection (content schema)
│   ├── database.service.ts          # Transaction helper
│   └── migrations/                  # TypeORM migration files
├── health/
│   ├── health.module.ts
│   └── health.controller.ts         # GET /health
├── certifications/
│   ├── certifications.module.ts
│   ├── certifications.controller.ts
│   ├── certifications.service.ts
│   ├── entities/
│   │   └── certification.entity.ts
│   └── dto/
│       ├── create-certification.dto.ts
│       └── update-certification.dto.ts
├── categories/
│   ├── categories.module.ts
│   ├── categories.controller.ts
│   ├── categories.service.ts
│   ├── entities/
│   │   └── category.entity.ts
│   └── dto/
│       ├── create-category.dto.ts
│       └── update-category.dto.ts
├── questions/
│   ├── questions.module.ts
│   ├── questions.controller.ts
│   ├── questions.service.ts
│   ├── entities/
│   │   ├── question.entity.ts
│   │   └── answer.entity.ts
│   └── dto/
│       ├── create-question.dto.ts
│       ├── update-question.dto.ts
│       └── question-query.dto.ts
├── etl/
│   ├── etl.module.ts
│   ├── etl.controller.ts            # POST /etl/sync, GET /etl/history
│   ├── etl.service.ts               # Orchestrates the ETL pipeline
│   ├── etl-transform.service.ts     # Parses and transforms raw data
│   ├── s3.service.ts                # S3 upload/download via @aws-sdk/client-s3
│   └── entities/
│       └── etl-sync-log.entity.ts
├── events/
│   ├── events.module.ts
│   └── event-publisher.service.ts   # RabbitMQ event publishing
└── common/
    ├── interceptors/
    │   └── correlation-id.interceptor.ts
    └── filters/
        └── http-exception.filter.ts
```
