"""One-off migration: old «Налоги.xlsx» workbook -> app backup JSON.

Usage: python import_xlsx.py <in.xlsx> <out.json> [expected.json]

The optional expected.json holds the values Excel cached for each sheet
(quarterly taxes, yearly income, accounts total) so the app's calculations
can be reconciled against the original workbook.
"""
import json
import re
import sys
import time

import openpyxl

MONTH_STEMS = [
    (1, r"январ"), (2, r"феврал"), (3, r"март"), (4, r"апрел"), (5, r"ма[йя]"),
    (6, r"июн"), (7, r"июл"), (8, r"август"), (9, r"сентябр"), (10, r"октябр"),
    (11, r"ноябр"), (12, r"декабр"),
]


def month_from_label(label):
    label = label.lower()
    for num, stem in MONTH_STEMS:
        if re.search(stem, label):
            return num
    return None


def num(v):
    return float(v) if isinstance(v, (int, float)) else 0.0


def split_sum(formula_value, cached_value):
    """'=135077+55950' -> [135077, 55950]; plain numbers -> [n]."""
    if formula_value is None:
        return []
    if isinstance(formula_value, (int, float)):
        return [float(formula_value)] if formula_value else []
    s = str(formula_value).strip().lstrip("=").replace(" ", "")
    if re.fullmatch(r"\d+(\.\d+)?(\+\d+(\.\d+)?)*", s):
        return [float(p) for p in s.split("+") if float(p)]
    return [num(cached_value)] if num(cached_value) else []


def currency_from_formula(p_formula):
    s = str(p_formula or "")
    if re.search(r"\*W(2|3)\b", s):
        return "USD"
    if re.search(r"\*W(6|7)\b", s):
        return "EUR"
    if re.search(r"\*W1[01]\b", s):
        return "PLN"
    return "UAH"


def main():
    src, out = sys.argv[1], sys.argv[2]
    expected_out = sys.argv[3] if len(sys.argv) > 3 else None
    wb_f = openpyxl.load_workbook(src)
    wb_v = openpyxl.load_workbook(src, data_only=True)

    years = {}
    expected = {"years": {}}
    for name in wb_f.sheetnames:
        if not re.fullmatch(r"\d{4}", name):
            continue
        year = int(name)
        f, v = wb_f[name], wb_v[name]
        new_layout = "Военный" in str(f["C1"].value or "")  # 2025+: C=1%, D=5%, E=$
        usd_col = "E" if new_layout else "D"

        months = []
        for m in range(12):
            r = m + 2
            amounts = split_sum(f[f"B{r}"].value, v[f"B{r}"].value)
            entries = [{"id": f"i{year}-{m + 1:02d}-{k + 1}", "amount": a} for k, a in enumerate(amounts)]
            usd = v[f"{usd_col}{r}"].value
            months.append({"entries": entries, "usd": float(usd) if isinstance(usd, (int, float)) else None})

        esv = [num(v[f"I{r}"].value) for r in range(2, 6)]
        all_paid = year < 2026
        paid_quarters = [all_paid or q < 2 for q in range(4)]
        years[name] = {
            "year": year,
            "enRate": 0.05,
            "milRate": 0.01 if new_layout else 0.0,
            "esv": esv,
            "months": months,
            "paid": {"en": paid_quarters[:], "esv": paid_quarters[:], "mil": paid_quarters[:]},
            "monthEnd": [None] * 12,
        }

        quarters = []
        for q in range(4):
            r = q + 2
            en = num(v[f"H{r}"].value)
            e = num(v[f"I{r}"].value)
            if new_layout:
                quarters.append({"en": en, "esv": e, "mil": num(v[f"J{r}"].value), "total": num(v[f"K{r}"].value)})
            else:
                quarters.append({"en": en, "esv": e, "mil": 0.0, "total": num(v[f"J{r}"].value)})
        total_row = (
            {"en": num(v["H6"].value), "esv": num(v["I6"].value), "mil": num(v["J6"].value), "total": num(v["K6"].value)}
            if new_layout else
            {"en": num(v["H6"].value), "esv": num(v["I6"].value), "mil": 0.0, "total": num(v["J6"].value)}
        )
        expected["years"][name] = {
            "quarters": quarters,
            "yearRow": total_row,
            "incomeQuarters": [num(v[f"B{r}"].value) for r in range(16, 20)],
            "incomeTotal": num(v["B20"].value),
        }

    # Month-end balances live in column Q as "label / value" pairs.  A sheet
    # may carry over the previous year's list (the 2026 sheet repeats 2025's
    # Feb-Jul), so the list is split into runs wherever the month number goes
    # back: the last run belongs to the sheet's year, earlier runs to the
    # years before it.
    for name in sorted(years):
        v = wb_v[name]
        runs = []
        prev_m = 13
        for r in range(1, v.max_row + 1):
            label = v[f"Q{r}"].value
            if not (isinstance(label, str) and "остаток" in label.lower()):
                continue
            val = v[f"Q{r + 1}"].value
            m = month_from_label(label)
            if not m or not isinstance(val, (int, float)):
                continue
            if m <= prev_m:
                runs.append([])
            runs[-1].append((m, float(val)))
            prev_m = m
        for back, run in enumerate(reversed(runs)):
            target = str(int(name) - back)
            if target in years:
                for m, val in run:
                    years[target]["monthEnd"][m - 1] = val

    # Accounts and cached Monobank rates come from the latest sheet.
    last = max(years)
    f, v = wb_f[last], wb_v[last]
    accounts = []
    for r in range(2, 29):
        nm = f[f"N{r}"].value
        if not isinstance(nm, str) or not nm.strip():
            continue
        p = f[f"P{r}"].value
        if p is None:
            continue
        accounts.append({
            "id": f"a{len(accounts) + 1}",
            "name": re.sub(r"\s+", " ", nm.strip()),
            "currency": currency_from_formula(p),
            "balance": num(v[f"O{r}"].value),
        })

    def w(cell):
        return num(v[cell].value)

    rates = {
        "usd": {"buy": w("W25"), "sell": w("W26")},
        "eur": {"buy": w("W40"), "sell": w("W41")},
        "pln": {"cross": w("W33")},
        "date": int(w("W27")),
        "fetchedAt": int(w("W27")) * 1000,
        "source": "excel",
    }
    expected["accounts"] = {"totalUAH": w("O30"), "usd": w("O31"), "eur": w("O32")}

    data = {
        "app": "nalogi",
        "version": 1,
        "exportedAt": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "years": years,
        "accounts": accounts,
        "rates": rates,
    }
    with open(out, "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=1)
    if expected_out:
        with open(expected_out, "w", encoding="utf-8") as fh:
            json.dump(expected, fh, ensure_ascii=False, indent=1)
    print("years:", ", ".join(sorted(years)), "| accounts:", len(accounts))


if __name__ == "__main__":
    main()
