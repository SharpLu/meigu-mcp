"""A one-screen macro dashboard: yield curve, Fed rates, stress index.

The macro endpoints are not open at present: until they are, this prints a
notice instead of crashing.

    python cookbook/10_macro_dashboard.py
"""

from ko_edgar import KoClient, PlanRequiredError


def main() -> None:
    ko = KoClient()

    try:
        yields = ko.macro.treasury_yields(days=5)
    except PlanRequiredError:
        print("The macro endpoints are not open at present.")
        print("The other examples in this cookbook need no key.")
        return

    print("=== Treasury yield curve (latest) ===\n")
    latest = yields.rows[0] if yields.rows else {}
    for tenor in ("1m", "3m", "6m", "1y", "2y", "5y", "10y", "30y"):
        key = f"yield_{tenor}" if f"yield_{tenor}" in latest else tenor
        if key in latest:
            print(f"  {tenor:>3}: {latest[key]}%")

    print("\n=== Fed policy rates (last year) ===\n")
    for row in ko.macro.fed_rates(days=365).rows[:5]:
        print(f"  {row.get('date', '?')}: {row.get('rate') or row.get('value')}")

    print("\n=== OFR Financial Stress Index ===\n")
    for row in ko.macro.financial_stress(days=30).rows[:5]:
        print(f"  {row.get('date', '?')}: {row.get('value')}")


if __name__ == "__main__":
    main()
