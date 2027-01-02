# Zed

Add to `settings.json` (`cmd-,` / `ctrl-,`):

```json
{
  "context_servers": {
    "meigu-data": {
      "source": "custom",
      "url": "https://mcp.meigu.io/mcp",
      "headers": { "Authorization": "Bearer YOUR_KEY" }
    }
  }
}
```

A key is free with an account: https://meigu.io/en/ai/mcp/ . Without it the tools are listed and every call
answers with that address.

## Verify

Open the Agent Panel; `meigu-data` appears under context servers. Ask:
*"Which institutions added AAPL last quarter?"*

## Government contracts

Ask: "Show Boeing's federal contract obligations and recent actions."
The client can use `get_gov_contracts` with `ticker: "BA", include: "actions"`.
For the Army only, add `agency: "097", sub_agency: "2100"`.
`search_gov_contracts` supports `view: "actions"` or `view: "companies"`.
Choose one window form. The trailing 92 days are open; earlier history is not at present.
Amounts are exact decimal strings. Links cover companies listed today plus reviewed links.
