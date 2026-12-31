# Contributing to Nexus

## Development Setup

```bash
git clone https://github.com/AlibayPatelHoussen/nexus.git
cd nexus
npm install
cp backend/.env.example backend/.env
# Fill in your .env values
npm run dev
```

## Branch Strategy

- `main` — production: the server deploys it once its CI is green
- anything else — one branch per change, merged into `main` by a pull request (squash)

## Commit Convention

```
feat: add manga reader zoom controls
fix: terminal reconnects on socket drop
chore: update dependencies
docs: add deployment guide
test: add auth integration tests
refactor: extract media scanner to service
```

## Code Style

- TypeScript strict mode on both sides
- ESLint (`npm run lint:fix --workspace=backend`, `--workspace=frontend`)
- No `any` without a comment explaining why
- All API routes need authentication middleware

## Testing

```bash
# Run all tests
npm test

# Backend only
npm test --workspace=backend

# Frontend only
npm test --workspace=frontend

# The page of the LG and Samsung televisions only
npm test --workspace=app-tv/web

# Watch mode
npm run test:watch --workspace=frontend
```

End to end, on the production build: `npm run e2e` (see `e2e/README.md`).

## Adding a New Page

1. Create `frontend/src/pages/yourpage/YourPage.tsx`
2. Add lazy import in `App.tsx`
3. Add route in `App.tsx`
4. Add nav item in `frontend/src/components/shell/nav.ts`
5. Add backend route in `backend/src/routes/`
6. Register route in `backend/src/index.ts`
