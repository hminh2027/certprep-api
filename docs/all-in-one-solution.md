# System Design: AWS Certification Telegram Bot

## 1. Tổng quan dự án (Overview)

- **Mô tả:** Telegram Chatbot hỗ trợ ôn thi chứng chỉ IT (hỗ trợ nhiều chứng chỉ: AWS SAA-C03, AWS Developer, v.v.), tích hợp hệ thống lặp lại ngắt quãng (Spaced Repetition) và tính năng thách đấu nhóm (Duel). Đi kèm là một trang Admin Dashboard quản trị nội dung và người dùng (single admin).
- **Mục tiêu kỹ thuật:** Xây dựng hệ thống theo kiến trúc Event-Driven Microservices, chịu tải cao, xử lý đồng thời (concurrency) tốt, phục vụ mục đích chứng minh năng lực thiết kế hệ thống cấp độ Senior (phù hợp với mốc kinh nghiệm 3 năm thực chiến).

## 2. Tech Stack

- **Kiến trúc:** Microservices.
- **Backend:** NestJS (Node.js framework).
- **Frontend (Admin):** React + Vite (SPA).
- **Database & ORM:** PostgreSQL (standalone, self-hosted) + TypeORM.
- **Cache & Khóa phân tán (Lock):** Redis (standalone, self-hosted).
- **Message Queue:** AWS SQS & SNS.
- **AI/LLM:** Free-tier LLM (Google Gemini API free tier / Groq free tier) — ưu tiên giải pháp miễn phí.
- **Deployment:** Docker Compose (VPS Production) / Kubernetes (Local Learning), CI/CD với GitHub Actions.

## 3. Các tính năng cốt lõi (Core Features)

- **Marathon Mode (SRS):** Học hàng ngày, thuật toán SM-2 tự động nhắc lại câu hỏi sai/khó. User có thể tùy chỉnh số câu/ngày và khoảng cách ôn tập (interval). Nếu user không học nhiều ngày liên tiếp → **reset progress** (repetition_count = 0, interval = 1).
- **Blitz Mode:** Làm nhanh gói 10-15 câu hỏi ngẫu nhiên.
- **Group Duel (Multiplayer):** Thách đấu realtime trong Telegram Group — **không giới hạn số người tham gia**, khi câu hỏi gửi vào group thì tất cả member đều có thể trả lời. Ai trả lời **đúng và nhanh nhất** sẽ được điểm. Thời gian mỗi câu: mặc định 1 phút, tối đa 10 phút, có thể tùy chỉnh.
- **AI Explanation:** Tích hợp LLM miễn phí giải thích đáp án. **Có cache** (cùng 1 câu hỏi → serve cached explanation cho user khác). **Không hỗ trợ follow-up question** — mỗi lần chỉ giải thích 1 đáp án.
- **Data ETL:** Đồng bộ câu hỏi từ Google Sheets vào PostgreSQL.
- **Multi-Certification:** Hỗ trợ nhiều chứng chỉ (AWS SAA-C03, AWS Developer, Azure, v.v.), câu hỏi được phân loại theo chứng chỉ và domain/topic.
- **Admin Management:** Single admin duy nhất — quản lý câu hỏi, theo dõi thống kê, block/unblock user. Không có phân cấp role, không cần audit log.

## 4. Phân rã Microservices (Domain-Driven Design)

Hệ thống được chia thành **5 services** độc lập:

### Inbound Layer (Gateway)

- **`bot-gateway`**:
  - Telegram → bot-gateway (route: /webhook/\*) → Core Services
    - Nhận Webhook từ Telegram.
    - Phân tích cú pháp lệnh, kiểm tra quyền truy cập.
    - Duy trì ngữ cảnh hội thoại (Context) trong Redis.
  - Admin UI → bot-gateway (route: /api/v1/admin/\*) → Core Services
    - Cung cấp REST API cho React Vite Frontend.
    - Xử lý xác thực (Authentication) cho Admin qua JWT (single admin, không phân cấp role).

### Core Business Layer

- **`identity-service`**:
  - Quản lý hồ sơ người dùng (Telegram ID, Role, Status).
  - Xử lý logic Block/Unblock user.
- **`content-service`**:
  - Quản lý ngân hàng câu hỏi (CRUD), phân loại theo chứng chỉ (Certification) và domain (Category).
  - Chạy Worker đồng bộ dữ liệu từ Google Sheets (ETL).
  - Phát hiện và ngăn chặn câu hỏi trùng lặp (Hashing Deduplication).
- **`learning-engine-service`**:
  - Nơi chứa logic nghiệp vụ phức tạp nhất.
  - Tính toán điểm số, xếp hạng (Leaderboard).
  - Quyết định câu hỏi tiếp theo dựa trên thuật toán Spaced Repetition (SRS).
  - Xử lý logic phân định thắng thua cho tính năng Group Duel.

### Support Layer

- **`notification-service`**:
  - Lắng nghe Event Queue (vd: `DAILY_REMINDER_TIME`).
  - Gửi thông báo định kỳ qua Telegram hoặc Email (tương lai).

## 5. Data Model (Entity Relationship Diagram)

### 5.1 Entity Relationship Diagram

```mermaid
erDiagram
    USER ||--o{ USER_QUESTION_STATE : "has many"
    USER ||--o{ USER_SETTINGS : "has one"
    USER ||--o{ QUIZ_SESSION : "has many"
    USER ||--o{ DUEL_PARTICIPANT : "participates in"
    USER ||--o{ LEADERBOARD_ENTRY : "has entries"

    CERTIFICATION ||--o{ CATEGORY : "has many"
    CERTIFICATION ||--o{ QUESTION : "has many"

    QUESTION ||--o{ ANSWER : "has many"
    QUESTION ||--o{ USER_QUESTION_STATE : "tracked by"
    QUESTION ||--o{ QUIZ_SESSION_QUESTION : "included in"
    QUESTION }o--|| CATEGORY : "belongs to"

    QUIZ_SESSION ||--o{ QUIZ_SESSION_QUESTION : "contains"
    QUIZ_SESSION }o--o| DUEL : "optional duel"

    DUEL ||--o{ DUEL_PARTICIPANT : "has many"

    LEADERBOARD_ENTRY }o--|| LEADERBOARD : "belongs to"

    USER {
        uuid id PK
        bigint telegram_id UK "NOT NULL, Indexed"
        varchar username
        enum role "USER | ADMIN"
        enum status "ACTIVE | BLOCKED"
        timestamp created_at
        timestamp updated_at
    }

    USER_SETTINGS {
        uuid id PK
        uuid user_id FK "UNIQUE"
        int daily_question_limit "default 20, số câu tối đa/ngày"
        int custom_interval_days "Nullable, override SM-2 interval"
        uuid active_certification_id FK "Chứng chỉ đang ôn"
        timestamp updated_at
    }

    CERTIFICATION {
        uuid id PK
        varchar code UK "vd: AWS-SAA-C03, AWS-DVA-C02, AZ-900"
        varchar name "vd: AWS Solutions Architect Associate"
        varchar provider "vd: AWS, Azure, GCP"
        boolean is_active "default true"
        timestamp created_at
    }

    QUESTION {
        uuid id PK
        text content "NOT NULL"
        varchar content_hash UK "MD5, UNIQUE Index chống trùng lặp"
        uuid certification_id FK "Thuộc chứng chỉ nào"
        uuid category_id FK "Thuộc domain/topic nào"
        enum difficulty "EASY | MEDIUM | HARD"
        text explanation "Nullable, cached AI explanation"
        varchar source "MANUAL | GOOGLE_SHEETS"
        timestamp created_at
        timestamp updated_at
    }

    ANSWER {
        uuid id PK
        uuid question_id FK
        text content "NOT NULL"
        boolean is_correct "NOT NULL"
        int display_order
    }

    CATEGORY {
        uuid id PK
        uuid certification_id FK "Thuộc chứng chỉ nào"
        varchar name UK "vd: Networking, Security, Database"
        varchar slug UK
        text description
    }

    USER_QUESTION_STATE {
        uuid id PK
        uuid user_id FK
        uuid question_id FK
        int repetition_count "Số lần đã lặp lại"
        float easiness_factor "Hệ số dễ (SM-2), default 2.5"
        int interval_days "Số ngày tới lần review tiếp"
        date next_review_date "Indexed, dùng để query câu hỏi cần ôn"
        timestamp last_reviewed_at
    }

    QUIZ_SESSION {
        uuid id PK
        uuid user_id FK
        uuid certification_id FK "Ôn chứng chỉ nào"
        enum mode "MARATHON | BLITZ | DUEL"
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
        uuid selected_answer_id FK "Nullable"
        boolean is_correct "Nullable"
        int time_taken_ms "Thời gian trả lời (ms)"
        int question_order
        timestamp answered_at "Nullable"
    }

    DUEL {
        uuid id PK
        bigint telegram_group_id "NOT NULL, Indexed"
        uuid question_id FK "Câu hỏi hiện tại"
        uuid certification_id FK "Chứng chỉ đang duel"
        enum status "WAITING | IN_PROGRESS | FINISHED"
        int timeout_seconds "default 60, tối đa 600 (10 phút)"
        timestamp created_at
        timestamp finished_at
    }

    DUEL_PARTICIPANT {
        uuid id PK
        uuid duel_id FK
        uuid user_id FK
        int score "default 0"
        boolean is_correct "Nullable"
        int time_taken_ms "Thời gian trả lời (ms)"
        timestamp answered_at "Nullable"
    }

    LEADERBOARD {
        uuid id PK
        enum type "DAILY | WEEKLY | MONTHLY | ALL_TIME"
        uuid certification_id FK "Nullable, leaderboard theo cert"
        date period_start
        date period_end
        timestamp calculated_at
    }

    LEADERBOARD_ENTRY {
        uuid id PK
        uuid leaderboard_id FK
        uuid user_id FK
        int rank
        int total_score
        int total_correct
        int total_answered
    }
```

### 5.2 Service-Entity Ownership

Mỗi service chỉ sở hữu (write) các Entity thuộc domain của mình. Các service khác chỉ được đọc thông qua Event hoặc Sync Read (cùng database trong phase 1):

| Service                   | Owned Entities (Write)                                                                                    | Read-Only Access                                   |
| ------------------------- | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `identity-service`        | User, UserSettings                                                                                        | —                                                  |
| `content-service`         | Certification, Question, Answer, Category                                                                 | —                                                  |
| `learning-engine-service` | UserQuestionState, QuizSession, QuizSessionQuestion, Duel, DuelParticipant, Leaderboard, LeaderboardEntry | User (read), Question (read), Certification (read) |
| `notification-service`    | —                                                                                                         | User (read)                                        |
| `bot-gateway`             | — (stateless, context in Redis)                                                                           | All (read, via service calls)                      |

### 5.3 Indexing Strategy

| Entity/Table          | Index                                 | Mục đích                                    |
| --------------------- | ------------------------------------- | ------------------------------------------- |
| `user`                | UNIQUE on `telegram_id`               | Lookup nhanh theo Telegram ID               |
| `user_settings`       | UNIQUE on `user_id`                   | Mỗi user chỉ có 1 settings record           |
| `certification`       | UNIQUE on `code`                      | Lookup nhanh theo mã chứng chỉ              |
| `question`            | UNIQUE on `content_hash`              | Chống trùng lặp câu hỏi (ETL deduplication) |
| `question`            | on `certification_id`                 | Filter câu hỏi theo chứng chỉ               |
| `category`            | on `certification_id`                 | Filter domain theo chứng chỉ                |
| `user_question_state` | COMPOSITE on `(user_id, question_id)` | Đảm bảo mỗi user chỉ có 1 state/question    |
| `user_question_state` | on `next_review_date`                 | Query câu hỏi cần ôn tập hôm nay (SRS)      |
| `quiz_session`        | on `(user_id, status)`                | Tìm session đang mở của user                |
| `duel`                | on `(telegram_group_id, status)`      | Tìm duel đang diễn ra trong group           |
| `leaderboard_entry`   | on `(leaderboard_id, rank)`           | Query top-N nhanh                           |

## 6. Tổ chức Codebase (Microservices Structure)

Mỗi service là một repository/thư mục độc lập, tự quản lý dependencies và build pipeline riêng.

```text
aws-quiz-bot/
├── admin-web/                     # React Vite SPA (Frontend Admin)
│   ├── src/
│   ├── package.json
│   └── vite.config.ts
│
├── bot-gateway/                   # NestJS — Telegram Webhook + Admin REST API
│   ├── src/
│   ├── package.json
│   └── Dockerfile
│
├── identity-service/              # NestJS — Quản lý User & Auth
│   ├── src/
│   ├── package.json
│   └── Dockerfile
│
├── content-service/               # NestJS — Quản lý Question, Cert, ETL
│   ├── src/
│   ├── package.json
│   └── Dockerfile
│
├── learning-engine-service/       # NestJS — Quiz session, Duel, Leaderboard
│   ├── src/
│   ├── package.json
│   └── Dockerfile
│
├── notification-service/          # NestJS — Telegram message delivery
│   ├── src/
│   ├── package.json
│   └── Dockerfile
│
└── docker-compose.yml             # Chạy infrastructure: PostgreSQL, Redis, RabbitMQ
```

> **Shared types & events:** Các DTO và event payload dùng chung được publish lên npm private registry (hoặc dùng `npm link` khi dev local) dưới dạng package `@aws-quiz-bot/shared-dto` và `@aws-quiz-bot/shared-events`.

## 7. API Contract (Key Endpoints)

### 7.1 Bot Gateway (Telegram Webhook + Admin REST API)

Bot gateway xử lý cả callback từ Telegram và Admin REST API trong cùng một service.

**Telegram webhook endpoint:** `POST /webhook/telegram`

**Admin REST API base path:** `/api/v1/admin/` (JWT required)

### 7.2 Admin REST API (exposed từ `bot-gateway`)

| Method | Endpoint                                    | Mô tả                                           | Auth   |
| ------ | ------------------------------------------- | ----------------------------------------------- | ------ |
| POST   | `/auth/login`                               | Đăng nhập Admin (JWT)                           | Public |
| GET    | `/certifications`                           | Danh sách chứng chỉ                             | Admin  |
| POST   | `/certifications`                           | Tạo chứng chỉ mới                               | Admin  |
| GET    | `/questions?cert=AWS-SAA-C03`               | Danh sách câu hỏi (paginated, filter theo cert) | Admin  |
| POST   | `/questions`                                | Tạo câu hỏi mới                                 | Admin  |
| PUT    | `/questions/:id`                            | Cập nhật câu hỏi                                | Admin  |
| DELETE | `/questions/:id`                            | Xóa câu hỏi                                     | Admin  |
| GET    | `/users`                                    | Danh sách users (paginated)                     | Admin  |
| PATCH  | `/users/:id/status`                         | Block/Unblock user                              | Admin  |
| GET    | `/dashboard/stats`                          | Thống kê tổng quan                              | Admin  |
| POST   | `/etl/sync`                                 | Trigger manual ETL sync                         | Admin  |
| GET    | `/leaderboard?type=WEEKLY&cert=AWS-SAA-C03` | Xem bảng xếp hạng theo cert                     | Admin  |

### 7.3 Standard Response Format

```typescript
// Success
{
  "success": true,
  "data": T,
  "meta": {            // optional, cho paginated responses
    "page": number,
    "limit": number,
    "total": number
  }
}

// Error
{
  "success": false,
  "error": {
    "code": string,    // vd: "QUESTION_NOT_FOUND", "USER_BLOCKED"
    "message": string
  }
}
```

## 8. Inter-Service Communication (Event Catalog)

### 8.1 Event Flow Architecture

```mermaid
flowchart LR
    subgraph Gateway["Inbound Layer"]
        BG[bot-gateway]
    end

    subgraph Core["Core Business Layer"]
        IS[identity-service]
        CS[content-service]
        LE[learning-engine-service]
    end

    subgraph Support["Support Layer"]
        NS[notification-service]
    end

    subgraph Infra["Infrastructure"]
        MQ[RabbitMQ]
        Redis[(Redis standalone)]
        PG[(PostgreSQL)]
    end

    BG -->|sync REST / gRPC| IS
    BG -->|sync REST / gRPC| CS
    BG -->|sync REST / gRPC| LE
    BG -->|publish event| MQ

    MQ -->|consume| LE
    MQ -->|consume| NS
    LE -->|publish event| MQ

    IS --> PG
    CS --> PG
    LE --> PG
    LE --> Redis
    BG --> Redis
```

### 8.2 Event Catalog

| Event Name              | Publisher          | Consumer(s)                      | Payload (Key Fields)                                  | Mục đích                                |
| ----------------------- | ------------------ | -------------------------------- | ----------------------------------------------------- | --------------------------------------- | ------------ | ---------------------------------------- |
| `user.registered`       | `identity-service` | `notification-service`           | `{ userId, telegramId, username }`                    | Gửi welcome message                     |
| `user.blocked`          | `identity-service` | `bot-gateway`, `learning-engine` | `{ userId, reason }`                                  | Từ chối request từ user bị block        |
| `question.answered`     | `bot-gateway`      | `learning-engine-service`        | `{ userId, questionId, answerId, isCorrect, timeMs }` | Cập nhật SRS state & tính điểm          |
| `quiz.completed`        | `learning-engine`  | `notification-service`           | `{ userId, sessionId, score, mode }`                  | Gửi summary sau khi hoàn thành quiz     |
| `duel.started`          | `bot-gateway`      | `learning-engine-service`        | `{ duelId, groupId, questionId, participants[] }`     | Khởi tạo duel session                   |
| `duel.answer_submitted` | `bot-gateway`      | `learning-engine-service`        | `{ duelId, userId, answerId, timestamp }`             | Xử lý câu trả lời duel (race condition) |
| `duel.finished`         | `learning-engine`  | `notification-service`           | `{ duelId, winnerId, scores[] }`                      | Thông báo kết quả duel                  |
| `srs.review_due`        | `learning-engine`  | `notification-service`           | `{ userId, questionCount, categories[] }`             | Nhắc nhở ôn tập hàng ngày               |
| `etl.sync_completed`    | `content-service`  | `notification-service`           | `{ newQuestions, duplicatesSkipped, errors }`         | Báo cáo kết quả ETL cho admin           |
| `content.updated`       | `content-service`  | `learning-engine-service`        | `{ questionId, action: 'CREATED'                      | 'UPDATED'                               | 'DELETED' }` | Invalidate cache, cập nhật question pool |

### 8.3 Communication Patterns

| Pattern                 | Khi nào sử dụng                          | Ví dụ                                          |
| ----------------------- | ---------------------------------------- | ---------------------------------------------- |
| **Sync (REST/gRPC)**    | Cần response ngay lập tức                | Gateway → identity-service: check user status  |
| **Async (Event/Queue)** | Fire-and-forget, không cần response ngay | question.answered → learning-engine: tính điểm |
| **Redis Pub/Sub**       | Realtime notification trong cùng cluster | Duel countdown broadcast                       |

## 9. Điểm nhấn Kỹ thuật (Technical Highlights)

### 9.1 Xử lý Race Condition (Group Duel — Multiplayer không giới hạn)

Khi câu hỏi được gửi vào Telegram Group, **tất cả member đều có thể trả lời** (không cần join/matchmaking). Sử dụng lệnh `SETNX` (Set if Not Exists) của Redis làm Distributed Lock. Khi hàng chục (hoặc hàng trăm) người cùng chọn đáp án, chỉ luồng (thread) lấy được Lock đầu tiên mới được ghi nhận là **người trả lời đúng nhanh nhất** và nhận điểm.

Thời gian trả lời mỗi câu: **mặc định 60 giây**, có thể tùy chỉnh từ 10s đến 600s (10 phút). Sau khi hết thời gian, câu hỏi tự động đóng.

```typescript
// Pseudocode: Duel answer lock
const lockKey = `duel:${duelId}:q:${questionId}:lock`;
const acquired = await redis.set(lockKey, userId, "NX", "EX", 30);

if (acquired) {
  // Người đầu tiên trả lời đúng → ghi nhận winner
  await duelService.recordWinner(duelId, questionId, userId);
} else {
  // Lock đã bị chiếm → bỏ qua (không phải người đầu tiên)
}
```

### 9.2 Event-Driven Architecture

Tách rời (Decouple) logic tính điểm. Khi người dùng trả lời, Bot trả về kết quả Đúng/Sai ngay lập tức, đồng thời bắn Event vào Message Queue. `learning-engine-service` sẽ consume event này để cộng điểm ngầm, giúp giảm thiểu độ trễ phản hồi (latency).

### 9.4 ETL Pipeline & Deduplication

Không dùng Google Sheets làm Database trực tiếp. Dữ liệu được fetch định kỳ, đi qua lớp Transform để chuẩn hóa, tạo mã Hash (MD5 của nội dung câu hỏi) để đánh Index UNIQUE trong PostgreSQL nhằm chặn trùng lặp trước khi lưu.

### 9.5 Spaced Repetition Algorithm (SM-2)

> **Lý do chọn SM-2:** SM-2 là thuật toán SRS được kiểm chứng rộng rãi nhất (gốc từ SuperMemo, được Anki sử dụng). Dễ triển khai, dễ debug, performance tốt cho mục đích ôn thi certification. Các thuật toán mới hơn (SM-18, FSRS) phức tạp hơn nhưng lợi ích marginal — có thể nâng cấp sau.

Triển khai biến thể của thuật toán SuperMemo SM-2 để tối ưu quá trình ghi nhớ:

```
Sau mỗi lần trả lời:
  if (correct):
    repetition_count += 1
    interval_days = f(repetition_count, easiness_factor)
    easiness_factor = max(1.3, EF + 0.1 - (5-q)*(0.08+(5-q)*0.02))
  else:
    repetition_count = 0
    interval_days = 1

  next_review_date = today + interval_days
```

**User Settings:**

- `daily_question_limit`: Số câu hỏi tối đa mỗi ngày (default: 20, user tùy chỉnh).
- `custom_interval_days`: Cho phép user override interval nếu muốn ôn nhanh/chậm hơn.

**Reset Progress khi bỏ học:**
Nếu user không trả lời câu hỏi nào trong ≥ 3 ngày liên tiếp, hệ thống **reset SRS state** của các câu hỏi quá hạn:

```
if (today - last_reviewed_at > 3 days):
  repetition_count = 0
  interval_days = 1
  next_review_date = today
```

Query câu hỏi cần ôn tập: `WHERE next_review_date <= CURRENT_DATE AND user_id = ? LIMIT :daily_question_limit`

### 9.6 Leaderboard Calculation Strategy

Leaderboard được tính theo batch (cron job) thay vì realtime để tránh bottleneck:

- **Daily**: Chạy mỗi giờ.
- **Weekly/Monthly**: Chạy mỗi 6 giờ.
- **All-time**: Chạy mỗi ngày.

Kết quả lưu vào bảng `Leaderboard` + `LeaderboardEntry`, query top-N chỉ cần `ORDER BY rank LIMIT N`.

## 10. Error Handling & Resilience

### 10.1 Retry Strategy (Message Queue)

| Lần retry | Delay | Hành động                          |
| --------- | ----- | ---------------------------------- |
| 1         | 1s    | Retry tự động                      |
| 2         | 5s    | Retry tự động                      |
| 3         | 30s   | Retry tự động                      |
| 4+        | —     | Chuyển vào Dead Letter Queue (DLQ) |

### 10.2 Circuit Breaker (Sync Calls)

Áp dụng cho các cuộc gọi đồng bộ giữa Gateway và Core services:

- **Closed:** Hoạt động bình thường.
- **Open:** Sau 5 lỗi liên tiếp, ngừng gọi trong 30 giây, trả fallback response.
- **Half-Open:** Thử lại 1 request, nếu thành công thì quay về Closed.

### 10.3 Telegram Bot Error UX

```
Lỗi tạm thời  → "⏳ Hệ thống đang bận, vui lòng thử lại sau 30 giây."
User bị block → "🚫 Tài khoản đã bị khóa. Liên hệ admin."
Lỗi hệ thống  → "❌ Có lỗi xảy ra. Đội ngũ đã được thông báo."
```

## 11. Deployment & Infrastructure

### 11.1 Docker Compose Stack (Production v1)

```yaml
services:
  postgres: # Standalone PostgreSQL, Port 5432, volume: pg_data
  redis: # Standalone Redis, Port 6379, volume: redis_data
  rabbitmq: # Port 5672 (AMQP) + 15672 (Management UI)
  bot-gateway: # Depends: postgres, redis, rabbitmq
  admin-api: # Depends: postgres, redis, rabbitmq
  identity: # Depends: postgres, rabbitmq
  content: # Depends: postgres, rabbitmq
  learning: # Depends: postgres, redis, rabbitmq
  notification: # Depends: rabbitmq, redis
  admin-web: # Nginx serving React SPA, port 3000
```

### 11.3 Observability (Phase 2)

- **Logging:** Structured JSON logs (winston/pino) → ELK Stack hoặc Loki.
- **Metrics:** Prometheus + Grafana (request latency, queue depth, error rate).
- **Tracing:** OpenTelemetry → Jaeger (trace request flow across services).
- **Health Check:** Mỗi service expose `GET /health` endpoint.

### 11.4 Scalability

| Layer                | Strategy                                                                            |
| -------------------- | ----------------------------------------------------------------------------------- |
| **API Gateway**      | Horizontal scale behind Load Balancer                                               |
| **Bot Gateway**      | Stateless (context in Redis) → easy horizontal scale                                |
| **Core Services**    | Horizontal scale. Stateless design                                                  |
| **Database**         | Read replicas cho read-heavy services (leaderboard). Connection pooling (PgBouncer) |
| **Cache**            | Redis Cluster (khi scale) hoặc Redis Sentinel                                       |
| **Queue**            | SQS auto-scales. SNS fanout cho parallel processing                                 |
| **Duel (Real-time)** | Redis pub/sub cho event broadcasting. Sticky sessions nếu dùng WebSocket            |
