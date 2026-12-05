# Agent rules

## No sensitive data in commits (this repo is public)

Before every commit and push, check the diff and any new files for sensitive data. Never commit:

- Tokens, API keys, passwords, private keys, session cookies or OAuth secrets
  (patterns like `ghp_`, `github_pat_`, `sk-`, `AKIA`, `-----BEGIN ... PRIVATE KEY`)
- `.env` files, `credentials.json`, keychains, certificates (`.p12`, `.pem`, `.key`)
- The app's saved state (`state.json`), TradingView session data, or anything from
  `~/Library/Application Support/candle-watch`
- Personal data: emails, phone numbers, account numbers, real watchlists or portfolios
- Build output (`dist/`) and `node_modules/`

A quick check before pushing:

```sh
git diff origin/main --stat
git diff origin/main | grep -nE 'ghp_|github_pat_|gho_|sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|PRIVATE KEY|password\s*[:=]|secret\s*[:=]'
```

If anything sensitive was committed, do not push. If it was already pushed, treat it as leaked:
revoke or rotate it first, then remove it from history.

Test data uses plain made-up values (for example the "Smoke list" watchlist in `e2e/smoke.js`).
