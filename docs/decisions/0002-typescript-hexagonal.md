# 0002 — TypeScript with a ports-and-adapters core

Status: accepted

## Context

The platform must integrate many tools (calendars, mail, files, enterprise software) and be extended by third parties, often with LLM-generated code.

## Decision

- Server in TypeScript on Node 22: official MCP SDK, mature iCal and Google libraries, widely known, LLMs write it well and the type checker catches their mistakes.
- Hexagonal architecture: the business core depends only on interfaces (ports); every integration is an adapter.
- SQLite through built-in `node:sqlite` for the MVP; no native build step.

## Consequences

- Integrations can be added without touching the core.
- Later, the connector contract should also be described in a language-neutral format (OpenAPI / JSON Schema) so third parties can write connectors in any language.
