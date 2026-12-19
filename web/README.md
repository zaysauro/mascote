# Mascote — Web

Next.js (App Router) + TypeScript + Tailwind CSS v4. Consumes `docs/API_CONTRACT.md`.

```bash
npm install
MASCOTE_API_URL=http://localhost:8000 npm run dev   # http://localhost:3000
npm run build && npm start                      # production
```

- `/api/*` is proxied to `MASCOTE_API_URL` (default `http://localhost:8000`) via `next.config.ts`
  rewrites, so the httpOnly `mascote_session` cookie stays same-origin.
- Branding (colors, names, logo, theme) comes from the tenant at runtime (`lib/branding.ts`).
- Structure: `app/login`, `app/(app)/*` (protected shell + modules), `components/` (UI kit),
  `lib/api.ts` (typed client), `lib/modules.ts` (sidebar + permission gating).
