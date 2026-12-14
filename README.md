# ContextGate

*ContextGate: a self-hosted privacy platform. Your data stays on your server; ContextGate controls the flow and the consent, so AI agents and widgets only get the context you allow.*


One server you run yourself that gathers your own data (calendars, mail, activity, files) and exposes it to the apps, widgets and AI assistants you choose, through scoped, revocable, audited connections. Your data, your keys, your off switch.

- Specification: [docs/spec.md](docs/spec.md)
- Architecture (ports and adapters): [docs/architecture.md](docs/architecture.md)
- Decisions: [docs/decisions/](docs/decisions/)

## Status

MVP in progress: single-user **calendar hub**. Proton and Gmail calendars merged read-only, exposed as MCP tools for Claude and as a widget data feed.

## Run it

```sh
cp .env.example .env                            # fill in DEV_TOKEN and calendar feed URLs
cp config/sources.example.json config/sources.json
docker compose up --build                       # or: npm install && npm run dev
```

```sh
curl -H "Authorization: Bearer $DEV_TOKEN" localhost:8080/widgets/agenda-today/data
```

> The dev token is a placeholder until OAuth 2.1 lands. Don't expose the server to the internet before then.

## Develop

```sh
npm install
npm test
npm run typecheck
```
