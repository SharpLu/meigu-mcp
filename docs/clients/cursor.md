# Cursor

Add to `~/.cursor/mcp.json` (global) or `.cursor/mcp.json` in your project:

```json
{
  "mcpServers": {
    "meigu-data": {
      "url": "https://mcp.meigu.io/mcp"
    }
  }
}
```

If you already have an API key, keep it in the environment variable `MEIGU_API_KEY`:

```json
{
  "mcpServers": {
    "meigu-data": {
      "url": "https://mcp.meigu.io/mcp",
      "headers": { "Authorization": "Bearer ${env:MEIGU_API_KEY}" }
    }
  }
}
```

## Verify

Settings → MCP → `meigu-data` should show a green dot and the tool list.
In chat (Agent mode), ask: *"Pull Berkshire Hathaway's latest 13F holdings."*

## Government contracts

Ask: "Show Boeing's federal contract obligations and recent actions."
The client can use `get_gov_contracts` with `ticker: "BA", include: "actions"`.
For the Army only, add `agency: "097", sub_agency: "2100"`.
`search_gov_contracts` supports `view: "actions"` or `view: "companies"`.
Choose one window form. The trailing 92 days are open; earlier history is not at present.
Amounts are exact decimal strings. Links cover companies listed today plus reviewed links.
