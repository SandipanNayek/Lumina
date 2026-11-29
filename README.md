# Lumina — Distributed Multi-Agent AI Orchestration Platform

![Node.js](https://img.shields.io/badge/Node.js-22.x-339933?logo=node.js&logoColor=white)
![React](https://img.shields.io/badge/React-18+-61DAFB?logo=react&logoColor=black)
![LangGraph](https://img.shields.io/badge/Orchestration-LangGraph-1C3C3C)
![Redis](https://img.shields.io/badge/Cache%20%26%20Sessions-Redis-DC382D?logo=redis&logoColor=white)
![Qdrant](https://img.shields.io/badge/Vector%20DB-Qdrant-243B53)
![AWS ALB](https://img.shields.io/badge/Load%20Balancer-AWS%20ALB-FF9900?logo=amazonwebservices&logoColor=white)
![AWS S3](https://img.shields.io/badge/Storage-AWS%20S3-569A31?logo=amazon-s3&logoColor=white)
![Docker](https://img.shields.io/badge/Containerized-Docker-2496ED?logo=docker&logoColor=white)
![Vercel](https://img.shields.io/badge/Frontend-Vercel-000000?logo=vercel&logoColor=white)

Lumina is a distributed, microservices-based AI orchestration platform built with **LangGraph**, **Node.js**, **React**, **Redis**, **Qdrant**, and **Google Gemini**. Instead of routing every prompt through a single generic LLM call, Lumina dynamically classifies user intent and uploaded media (PDFs and images) across specialized agents—complete with distributed per-agent rate limiting, credit-based billing, vector-backed RAG, ephemeral S3 document generation, fault-tolerant model fallbacks, and **AWS Application Load Balancer (ALB)** backend traffic distribution.

### Live Deployment

| Component | Platform / Region | Endpoint |
| :--- | :--- | :--- |
| **Frontend Web App** | Vercel Edge Network | https://lumina-8918.vercel.app |
| **Backend API (Load Balanced)** | AWS ALB (`ap-southeast-2`) | http://lumina-lb-2091857758.ap-southeast-2.elb.amazonaws.com/ |

---

## Table of Contents

1. [System Architecture](#system-architecture)
2. [Production Deployment & Load Balancing (AWS ALB)](#production-deployment--load-balancing-aws-alb)
3. [Multi-Agent Capabilities](#multi-agent-capabilities)
4. [Engineering Highlights & Edge Cases Handled](#engineering-highlights--edge-cases-handled)
5. [Tech Stack](#tech-stack)
6. [Microservices & API Reference](#microservices--api-reference)
7. [Project Structure](#project-structure)
8. [Local Setup & Installation](#local-setup--installation)
9. [Design Trade-offs & Future Roadmap](#design-trade-offs--future-roadmap)

---

## System Architecture

Lumina decouples authentication, conversation persistence, billing, and AI execution into independent microservices behind a central API Gateway and an AWS Application Load Balancer.

```mermaid
flowchart LR
    Client["React + Redux Client<br/>(Voice, Markdown, Artifacts, Live Timers)"]
    Edge["Vercel Edge Proxy<br/>(/api/* First-Party Rewrites)"]
    ALB["AWS Application Load Balancer<br/>(ap-southeast-2 • HTTP :80)"]
    GW["API Gateway (:8000)<br/>Redis Session Auth • Streaming Proxy • Header Injection"]

    Auth["Auth Service (:8001)<br/>Firebase OAuth & Redis Sessions"]
    Chat["Chat Service (:8002)<br/>Conversations & History"]
    Billing["Billing Service (:8004)<br/>Razorpay • Credits & Quotas"]
    Agent["Agent Service (:8003)<br/>Multer • LangGraph Engine"]

    Router{"LangGraph Router<br/>(Intent + File Detection)"}
    Nodes["Specialized Agents<br/>Chat | Coding | Search | Vision<br/>PDF Gen | PPT Gen | PDF RAG | Image Analyzer"]

    Redis[("Redis<br/>Sessions • Rate Limits (TTL)<br/>Short-Term Memory")]
    Qdrant[("Qdrant<br/>PDF Vector Embeddings")]
    Mongo[("MongoDB<br/>Users, Chats, Ledger")]
    S3[("AWS S3<br/>24h Presigned Files")]
    LLM["Google Gemini API<br/>(Primary + Fallback)"]

    Client --> Edge --> ALB --> GW
    GW --> Auth
    GW --> Chat
    GW --> Billing
    GW -- "parseReqBody: false<br/>(Streaming Multipart)" --> Agent

    Agent --> Router --> Nodes
    Nodes --> Redis
    Nodes --> Qdrant
    Nodes --> S3
    Nodes --> LLM
    Nodes --> Billing
    Agent --> Chat
    Auth & GW --> Redis
    Auth & Chat & Billing --> Mongo
```

### Request Lifecycle
1. **Edge Rewrite & Load Distribution:** Browser requests hit `/api/*` on the Vercel domain, which proxies them server-to-server to the **AWS Application Load Balancer** (`http://lumina-lb-2091857758.ap-southeast-2.elb.amazonaws.com/`).
2. **Authentication & Identity Propagation:** The API Gateway validates the `HttpOnly` `"session"` cookie against Redis (`session-{sessionId}`) and injects a trusted `x-user-id` header into downstream microservice calls.
3. **Zero-Buffer File Streaming:** Requests to `/api/agent` bypass gateway body buffering (`parseReqBody: false`), streaming `multipart/form-data` directly to Multer in the Agent Service.
4. **Graph State & Conditional Routing:** `agent.controller.js` persists the user turn, initializes LangGraph `agentState` (`prompt`, `conversationId`, `agent`, `userId`, `file`), and invokes the router node.
5. **Quota & Rate Guardrails:** Each agent enforces per-user, per-agent Redis rate limits before making external LLM or embedding calls.
6. **Post-Execution Billing & Persistence:** Credits are deducted only after generation and S3 upload succeed; the assistant response, artifacts, and media links are saved to Redis memory and MongoDB.

---

## Production Deployment & Load Balancing (AWS ALB)

Lumina's backend is deployed on **AWS (`ap-southeast-2` — Sydney)** behind an internet-facing **Application Load Balancer (ALB)** to decouple public ingress from backend compute instances, enable zero-downtime horizontal scaling, and isolate internal microservice ports.

### Production Infrastructure Topology

```mermaid
flowchart TB
    User["End User Browser<br/>(Desktop / Mobile)"]

    subgraph Vercel["Vercel Edge"]
        FE["Static React SPA<br/>(Vite Build)"]
        Rewrite["vercel.json Rewrite<br/>/api/:path* → AWS ALB"]
    end

    subgraph AWS["AWS VPC (ap-southeast-2)"]
        ALB["AWS Application Load Balancer<br/>lumina-lb-2091857758.ap-southeast-2.elb.amazonaws.com<br/>Listener: HTTP :80 • Health Check: GET /"]

        subgraph TG["ALB Target Group (Healthy Backend Targets)"]
            subgraph Node1["EC2 / Container Host A"]
                GW1["API Gateway :8000"]
                SVC1["Auth :8001 | Chat :8002<br/>Agent :8003 | Billing :8004"]
            end
            subgraph Node2["EC2 / Container Host B (Scalable)"]
                GW2["API Gateway :8000"]
                SVC2["Auth :8001 | Chat :8002<br/>Agent :8003 | Billing :8004"]
            end
        end
    end

    subgraph Data["Managed State & AI Layer"]
        Redis[("Shared Redis<br/>Stateless Sessions & Rate Limits")]
        Mongo[("MongoDB Atlas")]
        Qdrant[("Qdrant Vector DB")]
        S3[("AWS S3 Bucket")]
    end

    User --> FE
    User --> Rewrite --> ALB
    ALB --> GW1
    ALB --> GW2
    GW1 --> SVC1
    GW2 --> SVC2
    SVC1 & SVC2 --> Redis & Mongo & Qdrant & S3
```

### How Backend Load Balancing & Deployment Work

1. **AWS ALB Ingress & Target Group Routing**
   - Public backend traffic enters exclusively through the ALB DNS (`http://lumina-lb-2091857758.ap-southeast-2.elb.amazonaws.com/`) on port `80`.
   - The ALB forwards incoming requests to registered backend targets running the **API Gateway** (`:8000`) inside the VPC Target Group using round-robin distribution.
   - Security Groups restrict direct public access to backend microservice ports (`8001`–`8004`), allowing traffic to the gateway only from the ALB security group and keeping inter-service traffic strictly on the internal container/VPC network.

2. **Automated Health Checks & Fault Isolation**
   - The ALB Target Group continuously probes the gateway health endpoint (`GET /` returning `200 OK` with `{"message": "hello from gateway"}`).
   - If a backend instance crashes, stalls, or restarts during deployment, the ALB marks it unhealthy, drains active connections, and routes all requests exclusively to healthy targets.
   - Verify the live ALB gateway endpoint directly:
     ```bash
     curl [http://lumina-lb-2091857758.ap-southeast-2.elb.amazonaws.com/](http://lumina-lb-2091857758.ap-southeast-2.elb.amazonaws.com/)
     ```

3. **Stateless Horizontal Scaling via Shared Redis**
   - Because authentication sessions (`session-{uuid}`), conversational short-term memory, and per-agent rate limits (`rate:{userId}:{agent}`) are externalized to a shared **Redis** instance, every backend host behind the ALB is completely stateless.
   - Any request from the same user can land on any target behind the ALB without requiring ALB sticky sessions or losing auth/rate-limit state.

4. **Reverse Proxy Header Trust & First-Party Cookie Bridging**
   - Express services enable `app.set("trust proxy", 1)` so `req.ip`, `X-Forwarded-For`, and `X-Forwarded-Proto` headers injected by the ALB and reverse proxies are respected when issuing `Secure` cookies and logging client requests.
   - To prevent modern browsers (Chrome, Safari, Edge, mobile browsers) from blocking cross-domain cookies between the frontend and backend origins, `frontend/vercel.json` proxies `/api/*` directly to the AWS ALB:
     ```json
     {
       "rewrites": [
         {
           "source": "/api/:path*",
           "destination": "[http://lumina-lb-2091857758.ap-southeast-2.elb.amazonaws.com/api/:path](http://lumina-lb-2091857758.ap-southeast-2.elb.amazonaws.com/api/:path)*"
         }
       ]
     }
     ```
   - With `axios` configured to use a relative `baseURL` (`""`) in production (`withCredentials: true`), the browser treats `session` as a **first-party cookie**, eliminating cross-origin `400 Unauthorized` session drops.

5. **Containerized Microservice Packaging**
   - Each service (`gateway`, `auth`, `chat`, `agent`, `billing`) is containerized with **Docker** and orchestrated with shared environment configuration, ensuring identical runtime behavior between local development and AWS targets.

---

## Multi-Agent Capabilities

| Agent Mode | Trigger / Input | Core Pipeline | Output Format |
| :--- | :--- | :--- | :--- |
| **Auto (Router)** | Default mode | Classifies prompt intent + inspects `state.file` MIME type to branch conditionally | Delegates to optimal node |
| **Chat** | Conversational prompts | Redis-backed conversation context + Gemini inference | Markdown response |
| **Coding** | Code / debugging prompts | Structured code generation + syntax-highlighted blocks | Markdown + Interactive Artifacts (Live Code & Preview) |
| **Web Search** | Real-time info queries | External search grounding + LLM synthesis | Cited Markdown answer |
| **PDF Generator** | Document creation prompts | Structured content generation → PDF buffer → S3 upload | 24h presigned download link |
| **PPT Generator** | Presentation prompts | Strict JSON slide schema → `pptx` buffer → S3 upload | 24h presigned `.pptx` link |
| **Vision** | Image generation prompts | Prompt-to-image pipeline + hosted media delivery | Lightbox-enabled image |
| **PDF RAG** | Uploaded `.pdf` file | `pdf-parse` → `RecursiveCharacterTextSplitter` (1000/300) → Qdrant embeddings → Top-5 similarity retrieval | Strictly context-grounded Q&A |
| **Image Analyzer** | Uploaded image (`png/jpg/webp`) | Base64 multimodal inspection + verbatim OCR + 5-part analysis expansion | Detailed Markdown / tables |

---

## Engineering Highlights & Edge Cases Handled

This section documents real production and distributed-systems edge cases encountered and resolved during development.

### 1. Gateway `413 Payload Too Large` & Multipart Boundary Corruption
- **Problem:** `express-http-proxy` buffers request bodies by default with a 1 MB `raw-body` limit, rejecting PDF/image uploads with `413` and risking multipart boundary corruption when global JSON parsers run ahead of the proxy.
- **Solution:** Configured `proxyWithHeader` to accept route-specific options and enabled `{ parseReqBody: false, limit: "20mb" }` on `/api/agent`. File streams now pipe directly to Multer on the Agent Service while preserving `proxyReqOptDecorator` for `x-user-id` injection.

### 2. LLM Demand Spikes (`503 Service Unavailable`) & Infinite UI Hangs
- **Problem:** LangChain's `ChatGoogleGenerativeAI` defaults to `maxRetries: 6` with exponential backoff. Under preview-model traffic spikes, requests silently hung for 45–60 seconds on `"Thinking..."` before failing.
- **Solution:** Set `maxRetries: 1` for fast failure and attached LangChain `.withFallbacks([fallbackModel])` in `config/llmmodel.js`, automatically failing over from `gemini-3-flash-preview` to a stable Flash model without stalling the user.

### 3. Multimodal Content-Block Schema Differences (`JSON.parse` Crashes)
- **Problem:** Newer Gemini 3 endpoints return `response.content` as an array of structured blocks (`[{ type: "text", text: "..." }]`) rather than a plain string, causing downstream `JSON.parse()` failures in structured agents like `pptAgent`.
- **Solution:** Normalized response extraction across the controller and structured agents to safely flatten both array-based content blocks and plain strings before stripping code fences and parsing JSON.

### 4. Distributed Per-Agent Rate Limiting with Live Client Countdown
- **Problem:** Expensive agents (`pdf`, `ppt`, `vision`, `search`, `coding`) have very different compute and API costs than standard `chat`. Static error strings also confuse users when reopening older conversations.
- **Solution:**
  - **Backend:** Implemented Redis `INCR` + `EXPIRE` + `TTL` keyed by `rate:{userId}:{agent}` with distinct per-minute thresholds and clamped `Math.max(1, ttl)` to avoid negative-TTL race conditions.
  - **Frontend:** Built a `RateLimitNotice` component in `MessageBubble.jsx` that computes the exact expiration timestamp from `message.createdAt`, ticks down live every second (`tabular-nums`), transitions to a ready state at `0s`, and stays accurate across page reloads.

### 5. Atomic Credit Deduction (Zero-Charge on Failure)
- **Problem:** Deducting user credits before file rendering or AWS S3 uploads meant users lost credits if PPT/PDF generation or network uploads failed mid-flight.
- **Solution:** Ordered execution strictly as `checkAgentLimit` → `LLM Inference` → `File Build & S3 Upload` → `deductCredits`, ensuring credits are only charged on verifiable delivery.

### 6. Zero-Text File Uploads & Vague Prompt Expansion
- **Problem:** Users frequently attach an image or PDF and press Enter without typing, or type single words like `"analyze"`—producing shallow 2-sentence captions and failing backend `!prompt` validation.
- **Solution:**
  - Updated controller validation to allow `prompt || file` and generate a descriptive `effectivePrompt` persisted to chat history and Redis memory.
  - Added regex-based generic-prompt expansion in `imageAnalyzer` and `pdfRag` that upgrades vague prompts into structured multi-section analysis rubrics (Overview, Breakdown, Verbatim OCR/Metrics, Technical Insights, Takeaways) while keeping specific user questions prioritized first.

### 7. Storage Hygiene & Ephemeral Asset Lifecycle
- **Problem:** Temporary Multer uploads can leak disk space on exceptions, and cloud-hosted generated files accumulate storage costs indefinitely.
- **Solution:**
  - Wrapped temporary file cleanup (`fs.unlink`) inside `finally` blocks in both `pdfRag` and `imageAnalyzer` so files are deleted whether inference succeeds or throws.
  - Enforced a 24-hour retention policy on S3/Cloudinary assets; the frontend detects expired timestamps or broken asset loads and swaps in an `ExpiredMediaCard` with a one-click **Regenerate** action referencing the prior user prompt.

### 8. Downstream Error Normalization (`Buffer` vs JSON Axios Errors)
- **Problem:** Calling `Buffer.from(error.response.data)` blindly in `catch` blocks crashed with `ERR_INVALID_ARG_TYPE` whenever billing or internal services returned standard JSON error objects instead of binary buffers.
- **Solution:** Guarded error parsing with `Buffer.isBuffer()` checks and prioritized custom rate-limit payloads (`error?.data?.message`) before falling back to Axios and generic error messages.

### 9. Cross-Origin Session Drops Behind Reverse Proxies & Load Balancers
- **Problem:** Deploying the frontend on Vercel and backend on separate cloud/ALB domains caused modern browsers to silently drop `SameSite=Strict` and third-party `session` cookies, triggering `400 unauthorized Access` errors on refresh.
- **Solution:** Added `app.set("trust proxy", 1)` on backend Express instances, configured environment-aware `secure` / `sameSite` cookie attributes, and introduced a Vercel `/api/*` rewrite layer pointing to the AWS ALB so authentication cookies remain strictly first-party across desktop and mobile browsers.

---

## Tech Stack

| Layer | Technologies |
| :--- | :--- |
| **Frontend** | React.js, Redux Toolkit, Tailwind CSS, `motion/react`, `react-markdown`, `remark-gfm`, `rehype-raw`, `react-syntax-highlighter`, Lucide React, Web Speech API |
| **Backend & Gateway** | Node.js (ESM), Express.js, `express-http-proxy`, Multer, Axios, Morgan, Cookie-Parser, Firebase Admin Auth, Razorpay |
| **AI & RAG** | LangGraph, LangChain, `@langchain/google-genai` (Gemini 3 Flash Preview + Fallbacks), `pdf-parse`, `@langchain/textsplitters`, Qdrant Vector DB |
| **Data, Cache & Storage** | MongoDB (Mongoose), Redis (Stateless Sessions, Rate Limiting & Memory), AWS S3 (Presigned URLs), Cloudinary |
| **Cloud & DevOps** | AWS Application Load Balancer (ALB), AWS EC2 / Target Groups, Docker, Docker Compose, Vercel (Edge Rewrites & Hosting) |

---

## Microservices & API Reference

All external requests enter via the AWS ALB (`http://lumina-lb-2091857758.ap-southeast-2.elb.amazonaws.com/`) and are routed by the API Gateway to internal services:

| Service | Default Port | Responsibility | Key Routes |
| :--- | :--- | :--- | :--- |
| **API Gateway** | `8000` | ALB target entry point, Redis session verification, CORS, `x-user-id` injection, streaming proxy | `GET /`, `/api/me`, `/api/auth/*`, `/api/chat/*`, `/api/agent/*`, `/api/billing/*` |
| **Auth Service** | `8001` | Firebase ID token verification, user provisioning, Redis-backed `HttpOnly` session cookies, credit updates | `POST /login`, `POST /logout`, `POST /update-payment`, `POST /deduct-credits` |
| **Chat Service** | `8002` | Conversation CRUD, message persistence, title updates | `GET /get-conversations`, `GET /create-conversation`, `POST /save-message`, `POST /update-conversation` |
| **Agent Service** | `8003` | Multer uploads, LangGraph execution, Qdrant RAG, S3 document generation | `POST /chat` (JSON or `multipart/form-data`) |
| **Billing Service** | `8004` | Razorpay order creation, payment signature verification, plan & credit management | `POST /create-order`, `POST /verify-payment` |

---

## Project Structure

```text
Lumina/
├── frontend/
│   ├── vercel.json                        # First-party /api/* rewrite proxy to AWS ALB
│   └── src/
│       ├── components/
│       │   ├── Nav.jsx                    # Responsive fixed mobile navbar & workspace toggle
│       │   ├── SideBar.jsx                # Collapsible sidebar, recents, billing & logout
│       │   ├── ChatArea.jsx               # Viewport-locked chat container
│       │   ├── ChatInput.jsx              # Agent selector, voice input, FormData upload
│       │   ├── MessageList.jsx            # Auto-scroll, prompt history linking, loader
│       │   ├── MessageBubble.jsx          # Markdown, syntax highlighting, lightbox, live rate-limit timer
│       │   ├── Artifact.jsx               # Live React/HTML sandbox preview & multi-file code viewer
│       │   ├── BillingDrawer.jsx          # Razorpay checkout & credit usage tracker
│       │   └── LoadingAnimation.jsx       # Responsive pulse & kinetic status indicator
│       ├── features/                      # API thunks (sendMessage, createConversation, updateConversation)
│       ├── utils/axios.js                 # Environment-aware Axios client (relative in prod, env in dev)
│       └── redux/                         # Redux Toolkit slices (messageSlice, conversationSlice, userSlice)
└── backend/
    ├── gateway/
    │   ├── index.js                       # Route mounting, health check & streaming proxy config
    │   ├── middleware/auth.middleware.js  # Redis session lookup & x-user-id extraction
    │   └── utils/proxyWithHeader.js       # x-user-id propagation + proxy option forwarding
    ├── shared/
    │   └── redis/redis.js                 # Shared Redis client
    └── services/
        ├── auth/
        ├── chat/
        ├── billing/
        └── agent/
            ├── controllers/agent.controller.js
            ├── graph/
            │   ├── state.js               # LangGraph Annotation state (including file & artifacts)
            │   └── graph.js               # Conditional edges & agent node registration
            ├── config/
            │   ├── llmmodel.js            # Primary + fallback Gemini factory (maxRetries: 1)
            │   ├── agentLimit.js          # Redis per-agent rate limiter
            │   ├── vectorDb.js            # Qdrant vector store & embeddings
            │   ├── memory.js              # Redis conversational memory
            │   └── multer.js              # Multipart upload handler
            ├── agents/
            │   ├── chat.agent.js
            │   ├── coding.agent.js
            │   ├── search.agent.js
            │   ├── vision.agent.js
            │   ├── pdf.agent.js
            │   ├── ppt.agent.js
            │   ├── pdfRag.agent.js
            │   └── imageAnalyzer.agent.js
            └── utils/                     # S3 upload/presign, PPT/PDF builders, credit deduction
```

---

## Local Setup & Installation

### Prerequisites
- Node.js `v20+` (tested on `v22.17.0`)
- Docker Desktop (for Redis and Qdrant)
- MongoDB URI, Google Gemini API Key, Firebase Admin credentials, and AWS S3 credentials

### 1. Clone the Repository
```bash
git clone [https://github.com/SandipanNayek/Lumina.git](https://github.com/SandipanNayek/Lumina.git)
cd Lumina
```

### 2. Start Redis & Qdrant via Docker
```bash
docker run -d --name lumina-redis -p 6379:6379 redis:7-alpine
docker run -d --name lumina-qdrant -p 6333:6333 qdrant/qdrant
```

### 3. Configure Environment Variables

**`backend/gateway/.env`**
```env
PORT=8000
FRONTEND_URL=http://localhost:5173
AUTH_SERVICE=http://localhost:8001
CHAT_SERVICE=http://localhost:8002
AGENT_SERVICE=http://localhost:8003
BILLING_SERVICE=http://localhost:8004
REDIS_URL=redis://localhost:6379
```

**`backend/services/agent/.env`**
```env
PORT=8003
CHAT_SERVICE=http://localhost:8002
BILLING_SERVICE=http://localhost:8004
GEMINI_API_KEY=your_gemini_api_key
GEMINI_MODEL=gemini-3-flash-preview
GEMINI_FALLBACK_MODEL=gemini-2.5-flash
QDRANT_URL=http://localhost:6333
REDIS_URL=redis://localhost:6379
AWS_REGION=ap-southeast-2
AWS_ACCESS_KEY_ID=your_access_key
AWS_SECRET_ACCESS_KEY=your_secret_key
AWS_S3_BUCKET=your_bucket_name
```

*(Configure `MONGO_URI`, `REDIS_URL`, `FRONTEND_URL`, and `PORT` similarly in `auth`, `chat`, and `billing` services.)*

### 4. Install Dependencies & Run Services
```bash
# Install & start Gateway
cd backend/gateway && npm install && npm run dev

# Install & start Agent Service (repeat for auth, chat, billing)
cd backend/services/agent && npm install && npm run dev

# Install & start Frontend
cd frontend && npm install && npm run dev
```

---

## Design Trade-offs & Future Roadmap

- **HTTPS Termination on AWS ALB (ACM + Custom Domain):** Currently the ALB serves HTTP (`:80`) behind Vercel's HTTPS edge proxy. Planned upgrade: attach an AWS Certificate Manager (ACM) TLS certificate and custom API domain to the ALB for end-to-end HTTPS with HTTP-to-HTTPS redirect rules.
- **Auto Scaling Groups (ASG) with Target Tracking:** The ALB Target Group is ready for multi-node scaling; next step is attaching an EC2 Auto Scaling Group / ECS Service Auto Scaling policy driven by CPU utilization and ALB `RequestCountPerTarget`.
- **Fixed-Window vs. Sliding-Window Rate Limiting:** Currently uses Redis `INCR` + `EXPIRE` for `O(1)` simplicity and minimal overhead. Planned upgrade: atomic Redis Lua script implementing a sliding window log to eliminate boundary burst spikes.
- **Collection Scoping for PDF RAG:** Each uploaded PDF currently creates an isolated timestamped Qdrant collection (`pdf-{timestamp}`) to prevent cross-document leakage. Planned upgrade: store a shared collection filtered by `metadata.conversationId` + `metadata.userId` with TTL cleanup so users can ask follow-up questions about a PDF across multiple turns without re-uploading.
- **Token Streaming (SSE):** Currently returns complete agent payloads over REST to simplify post-processing of artifacts and S3 links. Planned upgrade: Server-Sent Events (SSE) for real-time token streaming on `chat` and `coding` agents.
- **Asynchronous Job Queue:** Offload heavy PDF/PPT generation and batch RAG indexing to BullMQ workers for horizontal scaling under concurrent load.
