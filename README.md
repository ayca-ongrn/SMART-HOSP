# SMART-HOSP
Prototype web application for SMART-HOSP outpatient triage, 30-district İzmir departure estimates, and live queue management using Node.js, Express, and tiered AI fallback.
# SMART-HOSP Prototype

Responsive web prototype for outpatient symptom triage, İzmir district-based departure estimates, and live polyclinic queue management. Developed as an individual academic project by **Ayça Öngören** (İzmir Demokrasi Üniversitesi, Management Information Systems).

## Key Features
- **Role-based demo login (`S-01`):** Synthetic patient (`hasta1`–`hasta3`) and physician (`doktor1`–`doktor4`) accounts.
- **Tiered AI symptom triage (`S-02`):** Advisory clinic routing with Gemini → Groq → local `ruleTriage` fallback and mandatory 112 disclaimer, plus manual department override.
- **İzmir departure advisory:** Static 30-district travel matrix (`TRAVEL`) with rush-hour adjustment.
- **Live queue & physician console (`S-03`, `S-04`):** Server-authoritative state synchronized via 3-second HTTP polling (`waiting`, `called`, `done`, `noshow`, `cancelled`), two-stage alerts, and no-show/cancellation actions.

## Tech Stack
- **Backend:** Node.js, Express, `dotenv`
- **State:** Volatile in-memory state (no external database or separate seed script required for the prototype)
- **Frontend:** HTML/CSS/JavaScript screens (`S-01`–`S-04`)

## Local Setup
1. Install **Node.js LTS**.
2. Install dependencies:
   ```bash
   npm install

  ** INSTALL STEPS**

1)Create .env from .env.example if you want to supply API keys (optional; the app still runs with ruleTriage fallback):

Kod snippet'i
PORT=3000
GEMINI_API_KEY=
GROQ_API_KEY=

2)Start the server:
Bash
node server.js

3) Open http://localhost:3000 in your browser. Restarting node server.js resets the in-memory state.
