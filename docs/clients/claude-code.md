# Claude Code

Connect [meigu.io](https://meigu.io) to Claude Code in one command.

A key is free with an account: https://meigu.io/en/ai/mcp/ . Without it the tools are listed and every call
answers with that address.

```bash
claude mcp add meigu-data --transport http https://mcp.meigu.io/mcp \
  --header "Authorization: Bearer YOUR_KEY"
```

Added it before? Claude Code refuses a second server of the same name. Remove the old one first, under the
name it has (`claude mcp list` shows it), in the folder where you added it:

```bash
claude mcp remove meigu-data     # or: meigu, ko-sec-data
```

## Verify

```
> claude
> /mcp                      # meigu-data should show "connected"
> who are the biggest institutional holders of NVDA?
```

Claude will call `get_stock_holders` and cite the underlying 13F filings.

## Troubleshooting

- `disconnected` → check corporate proxy allows `https://mcp.meigu.io`.
- `403 Not open [PLAN_REQUIRED]` → earlier history and annual statements are not open at
  present. There is no plan to buy; the
  [access table](../../README.md#access) says what is open.
- API-key quota resets at 00:00 UTC.

## Government contracts

Ask: "Show Boeing's federal contract obligations and recent actions."
The client can use `get_gov_contracts` with `ticker: "BA", include: "actions"`.
For the Army only, add `agency: "097", sub_agency: "2100"`.
`search_gov_contracts` supports `view: "actions"` or `view: "companies"`.
Choose one window form. The trailing 92 days are open; earlier history is not at present.
Amounts are exact decimal strings. Links cover companies listed today plus reviewed links.
