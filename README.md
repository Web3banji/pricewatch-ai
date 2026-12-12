# PriceWatch AI

### Your market. Your thresholds. Your alerts.

PriceWatch AI is a cryptocurrency price monitoring application that helps users track market prices and receive automatic email notifications when their chosen price thresholds are crossed.

Instead of constantly checking cryptocurrency prices, users define their preferred price conditions and let PriceWatch AI monitor the market for them.

Built with Node.js, CoinGecko, Resend, and **1Claw for secure API credential management**.

---

## The Problem

Cryptocurrency markets move constantly. Monitoring prices manually can be inconvenient, especially when users are watching multiple assets or waiting for a particular entry or exit price.

PriceWatch AI solves this by allowing users to:

- Monitor multiple cryptocurrencies.
- Set custom price alerts.
- Automatically detect price threshold crossings.
- Receive email notifications.
- Review triggered alerts and notification history.

## Features

- **Live Crypto Prices:** Monitor Bitcoin, Ethereum, Solana, BNB, XRP, and Dogecoin.
- **Custom Price Alerts:** Set above or below price conditions.
- **Automated Monitoring:** Periodically checks market prices against configured thresholds.
- **Email Notifications:** Receive alerts through Resend when conditions are met.
- **Alert History:** Keep track of triggered events and their notification status.
- **Duplicate Protection:** Prevent repeated notifications for the same triggered alert.
- **Persistent Storage:** Preserve alerts and notification history across application restarts.
- **Responsive Dashboard:** Manage markets, alerts, and notification history through a simple web interface.

## Supported Cryptocurrencies

| Cryptocurrency | Symbol | CoinGecko ID |
|---|---|---|
| Bitcoin | BTC | `bitcoin` |
| Ethereum | ETH | `ethereum` |
| Solana | SOL | `solana` |
| BNB | BNB | `binancecoin` |
| XRP | XRP | `ripple` |
| Dogecoin | DOGE | `dogecoin` |

---

## How It Works

1. A user creates a cryptocurrency price alert.
2. PriceWatch AI periodically retrieves market prices from CoinGecko.
3. The monitoring engine evaluates prices against the user's configured thresholds.
4. When a threshold crossing is detected, a trigger event is recorded.
5. The notification worker processes the event and sends an email through Resend.
6. The notification status is updated and displayed in the dashboard.

### Example

Suppose a user creates this alert:

- Asset: Bitcoin
- Condition: Below
- Target price: $80,000
- Notification: Email

PriceWatch AI monitors Bitcoin's price. If the previously observed price is above $80,000 and the next observed price is $80,000 or lower, the alert is triggered and an email notification is queued.

The first successful price observation establishes a baseline rather than immediately triggering an alert.

---

## Where 1Claw Comes In

**1Claw powers secure API credential management in PriceWatch AI.**

The application depends on external services that require API credentials:

- CoinGecko for cryptocurrency market data.
- Resend for email notifications.

Rather than hardcoding these credentials into the source code or storing them in application configuration files, PriceWatch AI retrieves them securely through the 1Claw CLI.

### Secret management architecture

The following credentials are managed through 1Claw:

| Service | 1Claw Secret Identifier |
|---|---|
| CoinGecko | `pricewatch/coingecko-api-key` |
| Resend | `pricewatch/resend-api-key` |

### Runtime credential retrieval

When PriceWatch AI needs to access an external service:

1. The application calls its centralized 1Claw credential service.
2. The credential service invokes the 1Claw CLI.
3. 1Claw retrieves the requested secret from the configured vault.
4. The application receives the credential for the required API request.
5. The credential is not written to application storage or logs.

This keeps sensitive API credentials separate from the application codebase.

**Why 1Claw?**

1Claw makes it possible for applications to retrieve sensitive credentials when needed without embedding API keys directly in their source code.

In PriceWatch AI, the same integration supports two independent external services, demonstrating how secure secret management can fit into a practical application.

---

## Architecture

```mermaid
flowchart TD
    U[User] --> D[PriceWatch Dashboard]
    D --> API[Express API]

    API --> AS[Alert Store]
    API --> CG[CoinGecko Service]

    CG --> OC[1Claw Credential Service]
    ES[Email Service] --> OC

    OC --> V[1Claw Vault]

    CG --> C[CoinGecko API]

    AS --> M[Alert Monitor]
    M --> CG
    M --> AS

    AS --> NW[Notification Worker]
    NW --> ES
    ES --> R[Resend API]
    R --> E[User Email]

    AS --> H[Alert & Notification History]
    H --> D
```

### Technology Stack

| Technology | Purpose |
|---|---|
| Node.js 24 | Runtime |
| Express 5 | Backend API and static server |
| 1Claw CLI | Secure API credential retrieval |
| CoinGecko API | Cryptocurrency market data |
| Resend | Email notifications |
| HTML, CSS, JavaScript | Web dashboard |
| JSON storage | Persistent alerts and events |
| Node.js Test Runner | Automated testing |

---

## Project Structure

```text
pricewatch-ai/
│
├── public/
│   ├── index.html
│   ├── css/
│   │   └── styles.css
│   └── js/
│       └── app.js
│
├── src/
│   ├── config/
│   │   └── config.js
│   │
│   ├── routes/
│   │   ├── health.js
│   │   ├── prices.js
│   │   └── alerts.js
│   │
│   ├── services/
│   │   ├── oneClawService.js
│   │   ├── coinGeckoService.js
│   │   ├── emailService.js
│   │   ├── alertStore.js
│   │   ├── alertMonitorService.js
│   │   └── notificationWorker.js
│   │
│   ├── utils/
│   │   └── jsonStorage.js
│   │
│   └── server.js
│
├── data/
│   └── .gitkeep
│
├── tests/
│   ├── jsonStorage.test.js
│   ├── server.test.js
│   ├── oneClawService.test.js
│   ├── coinGeckoService.test.js
│   ├── alertStore.test.js
│   ├── alertMonitorService.test.js
│   ├── alertRoutes.test.js
│   ├── emailService.test.js
│   └── notificationWorker.test.js
│
├── .gitignore
├── package.json
├── package-lock.json
└── README.md
```

---

## Getting Started

### Prerequisites

- Node.js 24 or later.
- npm.
- An authenticated 1Claw CLI installation.
- A CoinGecko API key.
- A Resend account and verified sender address.

### 1. Clone the repository

```bash
git clone https://github.com/Web3banji/pricewatch-ai.git
cd pricewatch-ai
```

### 2. Install dependencies

```bash
npm install
```

### 3. Configure 1Claw

Ensure the 1Claw CLI is installed and authenticated.

```bash
1claw login
```

The application expects the following secrets to exist in your configured 1Claw vault:

```text
pricewatch/coingecko-api-key
pricewatch/resend-api-key
```

If they do not exist, add them securely through 1Claw.

The application retrieves these credentials at runtime. Do not place the actual API key values in source files or `.env` files.

### 4. Configure the email sender

Set the server-side sender address to an email address verified with Resend.

Example in PowerShell:

```powershell
$env:RESEND_FROM="PriceWatch AI <alerts@yourdomain.com>"
```

Replace the example with your own verified sender address.

### 5. Start the application

Development:

```bash
npm run dev
```

Production-style local startup:

```bash
npm start
```

Open:

```text
http://localhost:3000
```

The application must remain running for scheduled price monitoring and email notifications to work.

---

## API Endpoints

### Health

| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/health` | Application health status |

### Cryptocurrency Prices

| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/prices` | Retrieve supported cryptocurrency prices |
| GET | `/api/prices/:coinId` | Retrieve a specific cryptocurrency price |

Example:

```text
GET /api/prices?ids=bitcoin,ethereum
```

### Alerts

| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/alerts` | List all alerts |
| POST | `/api/alerts` | Create an alert |
| GET | `/api/alerts/:id` | Retrieve an alert |
| PATCH | `/api/alerts/:id` | Update an alert |
| DELETE | `/api/alerts/:id` | Delete an alert |
| GET | `/api/alerts/events` | Retrieve trigger and notification history |

Example alert request:

```json
{
  "coinId": "bitcoin",
  "direction": "below",
  "targetPrice": 80000,
  "email": "user@example.com"
}
```

---

## Notification Lifecycle

PriceWatch AI uses a persistent notification lifecycle to track delivery.

| Status | Meaning |
|---|---|
| `pending` | Waiting for delivery |
| `processing` | Currently being processed |
| `sent` | Resend confirmed successful submission |
| `failed` | Delivery failed permanently or exhausted retries |

The notification worker supports bounded retries, exponential backoff, stale-processing recovery, and duplicate-processing protection.

An event is only marked `sent` after a successful Resend response.

---

## Testing

Run the complete automated test suite:

```bash
npm test
```

The current implementation has **93 passing automated tests**, covering:

- JSON storage.
- 1Claw credential retrieval.
- CoinGecko integration.
- Price caching and request deduplication.
- Alert creation and management.
- Threshold-crossing logic.
- Persistent trigger history.
- Email delivery behavior.
- Notification retries and recovery.
- API routes and server behavior.

External services are mocked in automated tests. Passing tests should not be interpreted as proof of live API access or actual email delivery.

---

## Security Considerations

- API credentials are retrieved through 1Claw.
- Secret values are not hardcoded into source files.
- Credentials are not intentionally persisted in application JSON storage.
- Sensitive values are excluded from logs and API responses.
- Email HTML content is escaped.
- Child processes are executed without shell interpolation.
- Runtime JSON data and environment files are excluded through `.gitignore`.

**Deployment warning:** This MVP does not implement user authentication or authorization. It is intended for local or private use. Do not expose its alert-management API or dashboard to the public internet without adding appropriate access controls.

The monitoring and notification workers also run inside the application process. Stopping the process stops monitoring and delivery until it is restarted.

---

## Current Verification Status

| Component | Status |
|---|---|
| Backend implementation | Complete |
| 1Claw integration | Implemented; live access requires valid CLI authentication |
| CoinGecko integration | Implemented; live verification pending credential access |
| Alert engine | Complete |
| Resend integration | Implemented; live delivery requires configuration |
| Web dashboard | Complete |
| Controlled end-to-end test | Passed |
| Automated tests | 93 passed |
| Live email delivery | Not yet verified |
| Public deployment | Not performed |

The controlled end-to-end test verified the complete alert-to-notification workflow using injected market prices and a mocked email provider. It did not represent a real market crossing or actual email delivery.

---

## Future Improvements

Potential future development includes:

- Multi-user authentication and account isolation.
- Additional cryptocurrencies and market providers.
- More flexible alert conditions.
- Telegram and other notification channels.
- Advanced price charts and historical data.
- Hosted background workers and deployment.
- User-specific notification preferences.

---

## Built With 1Claw

PriceWatch AI demonstrates how secure credential management can support a real application that integrates multiple external services.

Instead of embedding API keys in application code, it uses 1Claw to retrieve credentials when required by its CoinGecko and Resend integrations.

**Your market. Your thresholds. Your alerts.**
