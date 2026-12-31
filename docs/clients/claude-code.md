# Claude Code

Connect [meigu.io](https://meigu.io) to Claude Code in one command.

## Demo mode (no key)

```bash
claude mcp add meigu-data --transport http https://mcp.meigu.io/mcp
```

No account is needed. Demo mode is rate-limited per IP and covers core SEC tools.

## With an API key

Existing `ko_live_...` keys keep working:

```bash
claude mcp add meigu-data --transport http https://mcp.meigu.io/mcp \
  --header "Authorization: Bearer YOUR_KEY"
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
- `403 Not open [PLAN_REQUIRED]` → the 4 macro tools, `sec_get_filing_document` and
  earlier history are not open at present. There is no plan to buy; the
  [access table](../../README.md#access) says what is open.
- API-key quota resets at 00:00 UTC.

## Government contracts

Ask: "Show Boeing's federal contract obligations and recent actions."
The client can use `get_gov_contracts` with `ticker: "BA", include: "actions"`.
For the Army only, add `agency: "097", sub_agency: "2100"`.
`search_gov_contracts` supports `view: "actions"` or `view: "companies"`.
Choose one window form. The trailing 92 days are open; earlier history is not at present.
Amounts are exact decimal strings. Links cover companies listed today plus reviewed links.
