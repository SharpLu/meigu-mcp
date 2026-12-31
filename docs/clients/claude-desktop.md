# Claude Desktop

Connects over remote HTTP; there is nothing to install.

Settings → Developer → Edit Config, then add:

```json
{
  "mcpServers": {
    "meigu-data": {
      "type": "http",
      "url": "https://mcp.meigu.io/mcp"
    }
  }
}
```

If you already have an API key, add the server as a custom connector instead, so that the
key travels in a header: Settings → Connectors → Add → Add custom connector, URL
`https://mcp.meigu.io/mcp`, API key sign-in, sent as `Authorization: Bearer`. Do not put the
key in the URL.

If the entry is ignored, update Claude Desktop: older versions do not support remote
HTTP servers.

## Verify

Restart Claude Desktop, open a new chat, and look for the tools icon
(🔨). Ask: *"What did Congress members trade last month?"*

## Notes

- No account is needed for demo mode; existing `ko_live_...` keys keep working.
- Config file locations: macOS
  `~/Library/Application Support/Claude/claude_desktop_config.json`, Windows
  `%APPDATA%\Claude\claude_desktop_config.json`.

## Government contracts

Ask: "Show Boeing's federal contract obligations and recent actions."
The client can use `get_gov_contracts` with `ticker: "BA", include: "actions"`.
For the Army only, add `agency: "097", sub_agency: "2100"`.
`search_gov_contracts` supports `view: "actions"` or `view: "companies"`.
Choose one window form. The trailing 92 days are open; earlier history is not at present.
Amounts are exact decimal strings. Links cover companies listed today plus reviewed links.
