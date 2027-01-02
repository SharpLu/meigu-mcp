# ChatGPT, Gemini, Grok (REST)

ChatGPT cannot use the MCP server itself for now: its custom MCP setup takes a URL or OAuth and has no field for a key,
and a key does not belong in a URL. A key is free with an account: https://meigu.io/en/ai/mcp/ .

Clients without MCP support can use the REST API directly — same data, same
quota.

## ChatGPT — Custom GPT Actions

1. Create a GPT → Configure → Actions, and describe the endpoints you need from
   the [REST endpoint list](../../llms.txt), with `https://api.meigu.io` as the server.
2. Authentication: none for demo mode (send `demo=true` with every request). With a
   key: **API Key**, header `Authorization`, value `Bearer ko_live_your_key_here`.
3. Ask: *"Who are the top institutional holders of MSFT?"*

## Function calling (OpenAI / Gemini / Grok APIs)

Point your tool implementation at the REST API:

```python
import requests

def meigu(path: str, **params) -> dict:
    return requests.get(
        f"https://api.meigu.io/api/v1/{path}",
        params=params,
        headers={"Authorization": "Bearer ko_live_your_key_here"},
        timeout=30,
    ).json()

meigu("institutions", search="berkshire")
```

Or use the official SDKs: [`ko-edgar` (Python)](../../python) ·
[`@ko-io/sdk` (TypeScript)](../../typescript/sdk). Set `KO_API_URL=https://api.meigu.io`:
the address built into the published packages is closed.

## Demo mode

Append `?demo=true` to any endpoint for keyless evaluation (rate-limited per IP):

```bash
curl "https://api.meigu.io/api/v1/institutions?search=berkshire&demo=true"
```

REST endpoint list: [llms.txt](../../llms.txt)

## Government contracts

Ask: "Show Boeing's federal contract obligations and recent actions."
The client can use `get_gov_contracts` with `ticker: "BA", include: "actions"`.
For the Army only, add `agency: "097", sub_agency: "2100"`.
`search_gov_contracts` supports `view: "actions"` or `view: "companies"`.
Choose one window form. The trailing 92 days are open; earlier history is not at present.
Amounts are exact decimal strings. Links cover companies listed today plus reviewed links.
