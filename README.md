# Company Story

A browser-based dashboard that turns a company's filing data (JSON) into a clear business story, and shows how far the figures can be trusted.

**Live demo:** https://sindhu0012.github.io/company-story/

> The sample company, Tarangini Packaging Private Limited, and all its figures are made up.

## What the page does

- Shows the latest revenue, profit, profit margin and number of data findings.
- Charts revenue and profit by financial year. Missing years stay empty, not zero.
- Tells the company's history year by year, with events and the original filings.
- Reports data quality findings: what was found, why it matters and how it was handled.
- Accepts your own JSON file (up to 5 MB) and gives clear messages for empty or invalid files.

Files are read in your browser and are not uploaded to any server.

## Run it locally

```bash
git clone https://github.com/sindhu0012/company-story.git
cd company-story
python -m http.server 8000
```

Then open http://localhost:8000. You can also use the **Live Server** extension in VS Code.

Do not open `index.html` by double-clicking: the browser will block the sample data from loading. An internet connection is needed for Chart.js and the fonts.

## Data findings in the sample

| # | Finding | Filing IDs | Category |
|---|---|---|---|
| 1 | 2023-24 revenue (₹8.91 lakh) is out of line with nearby years; the unit may be wrong | S1239 | Needs verification |
| 2 | Loan repayment was filed before the loan registration | S1190, S1102 | Needs verification |
| 3 | No accounts for FY 2020-21 | None in the data | Missing information |
| 4 | The same accounts record appears twice | S1081 | Data error in the file |
| 5 | No annual returns for 2018-19 to 2021-22, 2023-24 and 2024-25 | None for these years | Missing information |
| 6 | Two sets of accounts for 2021-22; the revised one differs | S1166, S1171 | Handled by the app |
| 7 | One date is written as 29/10/2019, unlike the others | S1081 | Handled by the app |
| 8 | Amounts are filed in rupees, lakhs and crores | S1014, S1042, S1081, S1129, S1166, S1171, S1204, S1239, S1266 | Handled by the app |

## Key decisions

- **Doubtful values are flagged, not corrected.** 2023-24 is shown as reported and left out of revenue comparisons.
- **The latest filed accounts are used** for each year. S1171 replaces S1166, which stays visible.
- **Duplicates are counted once**, and both copies stay visible.
- **Missing is not zero.**
- **No assumptions about the loan.** Both filings are shown without deciding its status.
- **Missing from the data is not proof of non-filing.**
- **No 2017-18 growth percentage**, because 2016-17 was likely a part year.
- **The source JSON is never changed.** Formatting applies only to what is displayed.

## How it works

1. **Load:** read the sample file or an upload.
2. **Validate:** check for empty text, valid JSON, a `filings` list, and an `id` and `form` on each record.
3. **Analyse:** clean dates, remove exact duplicates, convert units, pick one set of accounts per year and record findings.
4. **Display:** build the cards, charts, story and findings.

| File | Purpose |
|---|---|
| `index.html` | Page structure |
| `style.css` | Design and responsive layout |
| `script.js` | Loading, validation, analysis and display |
| `data/filings.json` | Sample data |

Built with HTML, CSS, JavaScript and [Chart.js](https://www.chartjs.org/). No backend or database.

## Testing

Checked by hand on a laptop and a phone: sample loading, file upload, a broken file, the phone layout and the figures against the JSON.

## Known limitations

- The 10-times revenue rule is simple. If the first year is wrong, later correct years get flagged. It does not check profit.
- Only identical records count as duplicates. A repeated ID with different values is treated as a revision.
- Loans are matched by lender and amount only.
- Dates such as `05/06/2019` are read as day/month/year.
- Financial years are assumed to run April to March.
- The app does not verify filings and is not legal or financial advice.

## Next improvements

- Compare each year with both neighbours to find unit errors, including in profit.
- Flag repeated IDs with conflicting values.
- Add automated tests for the data rules.
- Process large files in a Web Worker so the page does not freeze.

## Use of AI

I used Claude (an AI assistant) to help plan, write and test this project.
