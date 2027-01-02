# Windsurf

Cascade → MCP → add server, or edit `~/.codeium/windsurf/mcp_config.json`:

```json
{
  "mcpServers": {
    "meigu-data": {
      "serverUrl": "https://mcp.meigu.io/mcp",
      "headers": { "Authorization": "Bearer ${env:MEIGU_API_KEY}" }
    }
  }
}
```

`MEIGU_API_KEY` is an environment variable holding your key. A key is free with an account: https://meigu.io/en/ai/mcp/ . Without it the tools are listed and every call
answers with that address.

## Verify

Refresh the MCP panel; `meigu-data` should list its tools. Ask Cascade:
*"Show insider buys at NVDA in the last 90 days."*

## Government contracts

Ask: "Show Boeing's federal contract obligations and recent actions."
The client can use `get_gov_contracts` with `ticker: "BA", include: "actions"`.
For the Army only, add `agency: "097", sub_agency: "2100"`.
`search_gov_contracts` supports `view: "actions"` or `view: "companies"`.
Choose one window form. The trailing 92 days are open; earlier history is not at present.
Amounts are exact decimal strings. Links cover companies listed today plus reviewed links.
