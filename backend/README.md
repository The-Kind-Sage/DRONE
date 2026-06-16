# Backend Admin (Minimal)

This folder contains a minimal Node (ESM) HTTP server that serves an admin login page and authenticates via a signed cookie.

## Run

1. Create `backend/.env` from `backend/.env.example`
2. Start the server:

```bash
cd backend
npm install
npm run start
```

Then open:

- Admin page: http://localhost:3001/admin

## Endpoints

- `GET /admin` - Admin login page (shows error message via `?error=...`)
- `POST /api/login` - JSON body `{ "username": "...", "password": "..." }`
- `POST /api/logout` - Clears session cookie
- `GET /api/status` - Returns `{ authenticated: boolean, reason: string|null }`
