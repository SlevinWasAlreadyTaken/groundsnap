# Connect Claude

Claude reaches GroundSnap as a custom connector (MCP). Claude registers itself, you approve it on a GroundSnap page, and you choose what it may read.

Needs: GroundSnap reachable over https (see [README.md](README.md#2-make-it-reachable-over-https-for-claude-phones-and-push)), because Claude connects from Anthropic's servers.

1. In Claude, open **Settings** → **Connectors**: <https://claude.ai/settings/connectors>
2. **Add custom connector**. Name: `GroundSnap`. URL: `<PUBLIC_URL>/mcp`, e.g. `https://home.example.net/mcp`. **Add**.
3. Click **Connect**. A GroundSnap page opens: *Claude wants to read your data*.
4. Untick what Claude should not read (calendar, media, mail, ops, widgets), enter your owner password, **Allow**.
5. Back in Claude, ask: *"What's my next meeting?"*

**Done when** Claude answers with the right meeting, and `next_event` appears under **Recent calls** on `/admin`.

On GroundSnap's `/admin`: Claude is listed under **Connected applications** (with **Revoke**), and every call it makes is in **Recent calls**.

What leaves your server: only what Claude asks for in a conversation, for the scopes you allowed.
