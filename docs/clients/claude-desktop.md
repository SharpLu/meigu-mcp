# Claude Desktop

Connects over remote HTTP; there is nothing to install.

A key is free with an account: https://meigu.io/en/ai/mcp/ . Without it the tools are listed and every call
answers with that address.

Settings → Connectors → Add → Add custom connector, URL `https://mcp.meigu.io/mcp`, sign-in method
"API key", sent as `Authorization: Bearer`. The same connector then works on claude.ai. A connector's
settings cannot be edited afterwards: to change the key, or to give one to a connector you added before
without it, remove it and add it again.

## Verify

Open a new chat, and look for the tools icon
(🔨). Ask: *"What did Congress members trade last month?"*

## Notes

- The free Claude plan allows one custom connector.

## Government contracts

Ask: "Show Boeing's federal contract obligations and recent actions."
The client can use `get_gov_contracts` with `ticker: "BA", include: "actions"`.
For the Army only, add `agency: "097", sub_agency: "2100"`.
`search_gov_contracts` supports `view: "actions"` or `view: "companies"`.
Choose one window form. The trailing 92 days are open; earlier history is not at present.
Amounts are exact decimal strings. Links cover companies listed today plus reviewed links.
