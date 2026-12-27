// Step 1: read the file, check it, show basic details.

const MAX_BYTES = 5 * 1024 * 1024; // 5 MB limit
const DEFAULT_FILE = "data/filings.json";

const fileInput = document.getElementById("fileInput");
const statusBox = document.getElementById("status");
const overview = document.getElementById("overview");

// Counts load attempts, so a slow older load cannot overwrite a newer one.
let latestLoad = 0;

function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Turns text into checked data, or throws an error with a clear message.
function parseFilings(text) {
  if (text.trim() === "") {
    throw new Error("The file is empty. Choose a file with filing data.");
  }

  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("This is not valid JSON. Check for missing commas or brackets.");
  }

  if (!isObject(data) || !Array.isArray(data.filings)) {
    throw new Error('The file needs a "filings" list.');
  }

  // A usable record must be an object with an id and a form.
  const filings = data.filings.filter(
    (record) => isObject(record) && record.id && record.form
  );

  if (filings.length === 0) {
    throw new Error("No usable filings found. Each one needs an id and a form.");
  }

  return {
    company: data.company || "Company name not in this data",
    note: data.note || "",
    filings: filings,
    skipped: data.filings.length - filings.length
  };
}

let toastTimer;
function showToast(message) {
  const toast = document.getElementById("toast");
  toast.textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.textContent = ""), 3000);
}

function showStatus(message, isError = false) {
  statusBox.textContent = message;
  statusBox.classList.toggle("error", isError);
}

// ---------- Analysis: clean the data and note problems ----------
const TO_LAKHS = { rupees: 1 / 100000, lakhs: 1, crores: 100 };

// Returns YYYY-MM-DD, or null if the date cannot be read.
function cleanDate(text) {
  const value = String(text).replace(/^(\d{2})\/(\d{2})\/(\d{4})$/, "$3-$2-$1");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(value);
  return !isNaN(date) && date.toISOString().startsWith(value) ? value : null;
}

// For display only. The stored JSON value is never changed.
const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
function formatDate(text) {
  const iso = cleanDate(text);
  if (!iso) return String(text ?? "not given");
  const [year, month, day] = iso.split("-").map(Number);
  return `${day} ${MONTHS[month - 1]} ${year}`;
}

// Missing or non-number values stay null. They never become zero.
function toLakhs(value, unit) {
  return Number.isFinite(value) && Object.hasOwn(TO_LAKHS, unit) ? value * TO_LAKHS[unit] : null;
}

const yearLabel = (start) => `${start}-${String((start + 1) % 100).padStart(2, "0")}`;

function analyse(filings) {
  const issues = [];
  const add = (type, title, detail, ids = "") => issues.push({ type, title, detail, ids });
  const idList = (list) => [...new Set(list.map((r) => r.id))].join(", ");

  // 1. Dates and exact duplicates
  const seen = new Set();
  const records = [];
  const duplicates = [], oddDates = [], badDates = [];
  for (const raw of filings) {
    const date = cleanDate(raw.filed);
    if (!date) badDates.push(raw);
    else if (date !== raw.filed) oddDates.push(raw);
    const copy = { ...raw, filed: date || raw.filed };
    const key = JSON.stringify(Object.keys(copy).sort().map((k) => [k, copy[k]]));
    if (seen.has(key)) duplicates.push(raw);
    else { seen.add(key); records.push(copy); }
  }
  if (duplicates.length) add("Confirmed", "Duplicate record counted once", `${idList(duplicates)} appears more than once with identical values.`, idList(duplicates));
  if (oddDates.length) add("Handled", "Different date format", oddDates.map((r) => `${r.id} writes its date as "${r.filed}", read as ${formatDate(r.filed)}.`).join(" "), idList(oddDates));
  if (badDates.length) add("Needs verification", "Missing or unreadable date", `IDs: ${idList(badDates)}.`, idList(badDates));

  // 2. One set of accounts per year: the latest filed wins
  const byYear = new Map();
  const accounts = records.filter((r) => r.form === "Accounts");
  const badAccounts = [];
  for (const r of accounts) {
    if (!/^(19|20)\d{2}-\d{2}$/.test(r.financial_year)) { badAccounts.push(r); continue; }
    const start = Number(r.financial_year.slice(0, 4));
    if (!byYear.has(start)) byYear.set(start, []);
    byYear.get(start).push(r);
  }

  const starts = [...byYear.keys()].sort((a, b) => a - b);
  const years = [], revised = [], missing = [], jumps = [], incomplete = [];
  let trusted = null; // last revenue that did not look out of line
  for (let y = starts[0]; y <= starts[starts.length - 1]; y++) {
    const list = byYear.get(y);
    if (!list) { missing.push(yearLabel(y)); years.push({ year: yearLabel(y), gap: true }); continue; }
    list.sort((a, b) => String(a.filed).localeCompare(String(b.filed)));
    const r = list[list.length - 1];
    if (list.length > 1) revised.push(`${yearLabel(y)}: ${idList(list)} (using ${r.id})`);
    const item = { year: yearLabel(y), id: r.id, reported: `revenue ${r.revenue ?? "not given"}, profit ${r.profit ?? "not given"} (${r.unit || "no unit"})`, revised: list.length > 1, revenue: toLakhs(r.revenue, r.unit), profit: toLakhs(r.profit, r.unit) };
    if (item.revenue === null || item.profit === null) incomplete.push(r);
    if (item.revenue > 0) {
      const ratio = trusted ? item.revenue / trusted : 1;
      if (ratio >= 10 || ratio <= 0.1) { item.flag = true; jumps.push(`${item.year} (${r.id}, unit given as ${r.unit})`); }
      else trusted = item.revenue;
    }
    years.push(item);
  }

  if (jumps.length) add("Needs verification", "Revenue changes by 10 times or more", `${jumps.join("; ")}. The unit may be wrong. Revenue and profit are both shown as filed.`, jumps.join("; ").match(/\(([^,]+),/g).map((m) => m.slice(1, -1)).join(", "));

  // 3. A repayment filed before the matching loan registration
  const loanKey = (r) => `${r.lender}|${r.amount_inr}`;
  const registered = new Map();
  for (const r of records.filter((r) => r.form === "Loan registered")) {
    const first = registered.get(loanKey(r));
    if (!first || r.filed < first.filed) registered.set(loanKey(r), r);
  }
  for (const r of records.filter((r) => r.form === "Loan repaid")) {
    const loan = registered.get(loanKey(r));
    if (loan && r.filed < loan.filed) add("Needs verification", "Loan repaid before it was registered", `Repayment ${r.id} was filed ${formatDate(r.filed)}. Registration ${loan.id} was filed later, on ${formatDate(loan.filed)}.`, `${r.id}, ${loan.id}`);
  }

  const returns = new Set(records.filter((r) => r.form === "Annual return").map((r) => r.financial_year));
  const noReturn = years.filter((y) => !returns.has(y.year)).map((y) => y.year);
  if (noReturn.length) add("Missing information", "Annual returns not in this data", `No annual return filing is present in the supplied dataset for FY ${noReturn.join(", ")}.`);
  if (missing.length) add("Missing information", "No accounts for some years", `Accounts for FY ${missing.join(", ")} are not present in the supplied dataset.`);
  if (badAccounts.length) add("Needs verification", "Accounts with no usable year", `IDs: ${idList(badAccounts)}.`, idList(badAccounts));
  if (incomplete.length) add("Needs verification", "Revenue, profit or unit is unusable", `IDs: ${idList(incomplete)}.`, idList(incomplete));
  if (revised.length) add("Handled", "More than one set of accounts", revised.join("; ") + ". The latest filing is used.", idList(accounts.filter((a) => accounts.some((b) => b !== a && b.financial_year === a.financial_year))));
  const units = [...new Set(accounts.map((r) => r.unit))];
  if (units.length > 1) add("Handled", "Different money units", `Amounts are filed in ${units.join(", ")}.`, idList(accounts));

  return { records, years, issues };
}

// ---------- Display ----------
const byId = (id) => document.getElementById(id);

// textContent treats file text as plain text, never as HTML.
function el(tag, text = "", className = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}

function money(lakhs) {
  if (lakhs === null || lakhs === undefined) return "No data";
  const size = Math.abs(lakhs);
  const [n, unit] = size >= 100 ? [size / 100, "crore"] : [size, "lakh"];
  return `${lakhs < 0 ? "−" : ""}₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })} ${unit}`;
}

function metric(title, value, caption, tone = "") {
  const node = el("div", "", "metric");
  node.append(el("span", title), el("strong", value, tone), el("small", caption));
  return node;
}

// Financial year (April to March) in which a record was filed.
function filedYear(date) {
  const [year, month] = date.split("-").map(Number);
  return yearLabel(month >= 4 ? year : year - 1);
}

function eventText(r) {
  if (r.form === "Director joined" || r.form === "Director left") return `${r.form}: ${r.name || "name not given"}`;
  if (r.form === "Share allotment") return Number.isFinite(r.raised_inr) ? `Shares allotted, ${money(r.raised_inr / 100000)} raised` : "Shares allotted";
  if (r.form.startsWith("Loan")) return Number.isFinite(r.amount_inr) ? `${r.form}: ${money(r.amount_inr / 100000)}` : r.form;
  return r.form;
}

// Same comparison rule as before: consecutive, unflagged years only.
function changeNote(y, previous, firstYear) {
  if (y.flag) return "⚠ Unit needs checking. Not compared.";
  if (y.revenue === null) return "Revenue not available";
  if (previous && !previous.gap && previous.year === firstYear) return `No % shown: ${firstYear} was likely a part year`;
  if (!previous) return "No earlier year to compare";
  if (previous.gap) return `Not compared: ${previous.year} accounts missing`;
  if (previous.flag) return `Not compared: ${previous.year} under review`;
  if (!(previous.revenue > 0)) return "No comparable revenue";
  const change = ((y.revenue - previous.revenue) / previous.revenue) * 100;
  return `${change < 0 ? "▼" : "▲"} ${Math.abs(change).toFixed(1)}% vs ${previous.year}`;
}

function figure(label, value, note, tone = "") {
  const box = el("div", "", "figure");
  box.append(el("span", label), el("strong", value, tone), el("small", note, note.startsWith("⚠") ? "warning" : ""));
  return box;
}

function showStory(records, years, filings) {
  const start = records.find((r) => r.form === "Incorporation" && cleanDate(r.filed));
  const firstYear = start ? filedYear(start.filed) : null;
  const all = new Map(years.map((y) => [y.year, { ...y, events: [] }]));
  for (const r of records) {
    if (r.form === "Accounts" || r.form === "Annual return" || typeof r.form !== "string" || !cleanDate(r.filed)) continue;
    const label = filedYear(r.filed);
    if (!all.has(label)) all.set(label, { year: label, gap: true, events: [] });
    all.get(label).events.push(r);
  }

  const rows = [...all.values()].sort((a, b) => a.year.localeCompare(b.year)).map((y) => {
    const node = el("li", "", `year${y.gap ? " gap" : ""}${y.flag ? " flag" : ""}`);
    const previous = all.get(yearLabel(Number(y.year.slice(0, 4)) - 1));
    const top = el("div", "", "figures");
    if (y.gap) top.append(figure("Accounts", "Missing", "No accounts for this year in the data. This is not zero."));
    else top.append(
      figure("Revenue", money(y.revenue), changeNote(y, previous, firstYear)),
      figure(y.profit < 0 ? "Loss" : "Profit", money(y.profit), y.flag ? `⚠ Unit needs checking. Filing ${y.id}` : `Filing ${y.id}`, y.flag ? "warn" : y.profit === null ? "" : y.profit < 0 ? "bad" : "good"));
    const tags = el("div", "", "events");
    if (y.flag) tags.append(el("span", "Unit under review", "amber"));
    if (y.revised) tags.append(el("span", "Revised filing used"));
    y.events.sort((a, b) => a.filed.localeCompare(b.filed));
    tags.append(...y.events.map((r) => el("span", `${eventText(r)} (filed ${formatDate(r.filed)})`)));
    const numbers = new Set(y.events.map((r) => loanRefs.get(String(r.id))).filter(Boolean));
    tags.append(...[...numbers].map(findingLink));
    const body = el("div");
    body.append(top, tags, originals(y, filings));
    node.append(el("h3", y.year), body);
    return node;
  });

  const list = byId("years");
  list.replaceChildren(...rows);
  const order = byId("order");
  order.textContent = "Show newest first";
  let newest = false;
  order.onclick = () => {
    newest = !newest;
    list.append(...[...list.children].reverse());
    order.textContent = newest ? "Show oldest first" : "Show newest first";
  };
}

// Severity, why it matters, what the app did.
const META = {
  "Duplicate record counted once": ["Medium", "Counting a filing twice can distort totals.", "Counted once. Both copies stay visible under the year."],
  "Different date format": ["Low", "Mixed formats can sort or read wrongly.", "Read successfully as day/month/year and converted for processing. The original is kept. If both day and month were 12 or less, check the source."],
  "Revenue changes by 10 times or more": ["High", "Trends and comparisons may be badly wrong.", "Shown as reported, flagged, and not used for comparisons."],
  "Loan repaid before it was registered": ["High", "The loan history cannot be relied on as it stands.", "Both filings shown. No loan status is assumed."],
  "Annual returns not in this data": ["Medium", "Shareholder history is incomplete. This does not prove the company failed to file.", "Reported as not in this data."],
  "No accounts for some years": ["High", "Performance for that period is unknown.", "Shown as missing, never as zero."],
  "More than one set of accounts": ["Medium", "The versions give different figures.", "Latest filing used. Earlier one kept for reference."],
  "Different money units": ["Low", "Raw numbers cannot be compared.", "Converted to one unit. Filed values stay visible."]
};
const TYPES = ["Confirmed", "Needs verification", "Handled", "Missing information"];
const countOf = (issues, type) => issues.filter((i) => i.type === type).length;

const LABELS = { "Confirmed": "Data error in the file", "Needs verification": "Needs verification", "Handled": "Handled by the app", "Missing information": "Missing information" };

function exhibit(points) {
  const row = el("ol", "", "exhibit");
  row.append(...points.map(([when, what, odd]) => {
    const item = el("li", "", odd ? "odd" : "");
    item.append(el("small", when), el("b", what));
    return item;
  }));
  return row;
}

// Small evidence strips, built from the records themselves.
function evidence(issue, records, years) {
  if (issue.title === "Loan repaid before it was registered") {
    const ids = issue.ids.split(", ");
    const found = records.filter((r) => ids.includes(String(r.id))).sort((a, b) => a.filed.localeCompare(b.filed));
    return exhibit(found.map((r) => [`Filed ${formatDate(r.filed)}`, `${r.form} (${r.id})`, r.form === "Loan repaid"]));
  }
  if (issue.title === "Revenue changes by 10 times or more") {
    const near = years.filter((y, i) => y.flag || years[i - 1]?.flag || years[i + 1]?.flag);
    return exhibit(near.map((y) => [y.year, y.gap ? "No data" : money(y.revenue), y.flag]));
  }
  return "";
}

const loanRefs = new Map(); // filing id -> finding number

function findingLink(number) {
  const link = el("a", `See finding ${number}`, "ref");
  link.href = `#finding-${number}`;
  link.onclick = () => byId("filters").children[0].click(); // show it even if filtered out
  return link;
}

function showIssues(issues, records, years) {
  loanRefs.clear();
  const rank = { High: 0, Medium: 1, Low: 2 };
  const info = (i) => META[i.title] || ["High", "The record may be unreadable or incomplete.", "Not guessed or filled in."];
  const sorted = [...issues].sort((a, b) => rank[info(a)[0]] - rank[info(b)[0]]);
  byId("issues").replaceChildren(...sorted.map((issue, index) => {
    const [severity, why, handled] = info(issue);
    const item = el("li", "", severity), head = el("div", "", "tagline"), ids = el("div", "", "ids");
    item.dataset.type = issue.type;
    item.id = `finding-${String(index + 1).padStart(2, "0")}`;
    if (issue.title === "Loan repaid before it was registered") {
      for (const id of issue.ids.split(", ")) loanRefs.set(id, String(index + 1).padStart(2, "0"));
    }
    head.append(el("span", `Finding ${String(index + 1).padStart(2, "0")}`), el("span", LABELS[issue.type], "class"), el("span", `${severity} severity`, "sev"));
    if (issue.ids) ids.append(el("small", "Filing IDs"), ...issue.ids.split(", ").map((id) => el("code", id)));
    else {
      const kind = issue.title === "Annual returns not in this data" ? "annual return" : "account";
      ids.append(el("span", `Filing reference: no ${kind} filing found in the supplied dataset for the period listed`));
    }
    const facts = el("dl");
    facts.append(el("dt", "What was found"), el("dd", issue.detail), el("dt", "Why it matters"), el("dd", why), el("dt", "How it was handled"), el("dd", handled));
    item.append(head, el("h3", issue.title === "No accounts for some years" ? `Missing accounts: FY ${years.filter((y) => y.gap).map((y) => y.year).join(", ")}` : issue.title), ids, facts, evidence(issue, records, years));
    return item;
  }));

  const buttons = ["All", ...TYPES].map((type) => {
    const count = type === "All" ? issues.length : countOf(issues, type);
    const button = el("button", `${LABELS[type] || type} (${count})`, "chip");
    button.type = "button";
    button.setAttribute("aria-pressed", String(type === "All"));
    button.onclick = () => {
      buttons.forEach((other) => other.setAttribute("aria-pressed", String(other === button)));
      for (const item of byId("issues").children) item.hidden = type !== "All" && item.dataset.type !== type;
    };
    return button;
  });
  byId("filters").replaceChildren(...buttons);
}

function showTrust(issues) {
  const list = el("ul");
  list.append(...TYPES.map((type) => {
    const row = el("li");
    row.append(el("span", LABELS[type]), el("b", String(countOf(issues, type))));
    return row;
  }));
  const link = el("a", "Open the investigation");
  link.href = "#quality";
  byId("trust").replaceChildren(el("h3", issues.length ? "Check before you rely on this" : "No checks were triggered"), list, link);
}

// ---------- Charts ----------
let charts = [], chartYears = [];
const phone = window.matchMedia("(max-width: 600px)");
phone.addEventListener("change", () => chartYears.length && showCharts(chartYears));
const short = (v) => money(v).replace(" crore", " Cr").replace(" lakh", " L");

// Writes each value beside its bar, and "No data" in empty slots.
const barLabels = {
  id: "barLabels",
  afterDatasetsDraw(chart) {
    const { ctx } = chart, flat = chart.options.indexAxis === "y";
    const scale = chart.scales[flat ? "x" : "y"], zero = scale.getPixelForValue(0);
    ctx.save();
    ctx.font = `600 ${flat ? 13 : 14}px Inter, sans-serif`;
    ctx.textBaseline = "middle";
    chart.getDatasetMeta(0).data.forEach((bar, i) => {
      const value = chart.data.datasets[0].data[i], down = value < 0;
      const text = value === null ? "No data" : short(value);
      ctx.fillStyle = value === null ? "#5B6472" : "#1C2330";
      ctx.textAlign = flat ? "left" : "center";
      const end = value === null ? zero : flat ? bar.x : bar.y;
      if (flat) ctx.fillText(text, (down ? zero : end) + 6, bar.y);
      else ctx.fillText(text, bar.x, end + (down ? 12 : -12));
    });
    ctx.restore();
  }
};

function showCharts(years) {
  chartYears = years;
  charts.forEach((chart) => chart.destroy());
  charts = [];
  byId("chartNote").textContent = typeof Chart === "undefined"
    ? "Charts could not load. The same figures are in the year-by-year story."
    : "Amber outline: unit under review. “No data” is not zero.";
  if (typeof Chart === "undefined") return;
  const flat = phone.matches;
  const labels = years.map((y) => y.flag ? [y.year, "⚠ Check unit"] : y.year);
  for (const [canvas, key] of [["revenueChart", "revenue"], ["profitChart", "profit"]]) {
    const valueAxis = { grace: "18%", grid: { color: "#EEE9DF" }, border: { display: false }, ticks: { font: { size: 13 } }, title: { display: true, text: "₹ lakh", font: { size: 14 } } };
    const nameAxis = { grid: { display: false }, ticks: { font: { size: flat ? 13 : 15, weight: 600 } } };
    charts.push(new Chart(byId(canvas), {
      type: "bar",
      data: { labels, datasets: [{ data: years.map((y) => y[key] ?? null), minBarLength: 6, borderRadius: 5, maxBarThickness: 56,
        backgroundColor: years.map((y) => y.flag ? "#FFF4D6" : key === "revenue" ? "#2457A6" : y.profit < 0 ? "#C4554D" : "#4E8F73"),
        borderColor: "#B57A0A", borderWidth: years.map((y) => y.flag ? 2 : 0) }] },
      plugins: [barLabels],
      options: { indexAxis: flat ? "y" : "x", maintainAspectRatio: false, animation: false, layout: { padding: { right: flat ? 24 : 0 } },
        plugins: { legend: { display: false }, tooltip: { titleFont: { size: 14 }, bodyFont: { size: 14 }, padding: 12, callbacks: { label: (c) => `${money(c.raw)}, filing ${years[c.dataIndex].id}${years[c.dataIndex].flag ? " (unit under review)" : ""}` } } },
        scales: flat ? { x: valueAxis, y: nameAxis } : { x: nameAxis, y: valueAxis } }
    }));
  }
}

// ---------- Original filings for one year ----------
const LABELS_BY_KEY = { capital_inr: "Capital", amount_inr: "Amount", raised_inr: "Amount raised", financial_year: "Financial year" };
const rupees = (n) => `${n < 0 ? "−" : ""}₹${Math.abs(n).toLocaleString("en-IN")}`;

// Only known money fields get a rupee sign. IDs, years and counts do not.
function readable(key, value, record) {
  if (value === null || value === "") return "Not given";
  if (Array.isArray(value)) return value.map((v) => readable("", v, record)).join(", ");
  if (typeof value === "object") return Object.entries(value).map(([k, v]) => `${k}: ${readable("", v, record)}`).join(", ");
  if (typeof value !== "number") return String(value);
  if (key.endsWith("_inr")) return rupees(value);
  if (key === "revenue" || key === "profit") {
    if (record.unit === "rupees") return rupees(value);
    const unit = { lakhs: "lakh", crores: "crore" }[record.unit];
    if (unit) return `${value < 0 ? "−" : ""}₹${Math.abs(value).toLocaleString("en-IN")} ${unit}`;
  }
  return key === "shares" || key === "shareholders" ? value.toLocaleString("en-IN") : String(value);
}

function originals(y, filings) {
  const box = el("details", "", "source"), seen = new Set();
  const rows = filings.filter((r) => {
    if ((r.form === "Accounts" || r.form === "Annual return") && r.financial_year) return r.financial_year === y.year;
    const date = cleanDate(r.filed);
    return date && filedYear(date) === y.year;
  });
  if (!rows.length) return "";
  box.append(el("summary", `Original filings (${rows.length})`));
  for (const r of rows) {
    const key = JSON.stringify(Object.entries({ ...r, filed: cleanDate(r.filed) || r.filed }).sort());
    const note = seen.has(key) ? "Duplicate, not counted. " : r.form === "Accounts" && r.id !== y.id ? `Earlier version, ${y.id} is used. ` : "";
    seen.add(key);
    const record = el("div", "", "record"), facts = el("dl");
    record.append(el("b", `${r.id}: ${r.form}`), el("small", note));
    for (const [k, v] of Object.entries(r)) {
      if (k === "id" || k === "form") continue;
      if (k === "filed") {
        const written = v === cleanDate(v) ? "" : ` (written in the file as ${v})`;
        facts.append(el("dt", "Filed"), el("dd", formatDate(v) + written));
        continue;
      }
      const label = LABELS_BY_KEY[k] || k.charAt(0).toUpperCase() + k.slice(1).replaceAll("_", " ");
      facts.append(el("dt", label), el("dd", readable(k, v, r)));
    }
    record.append(facts);
    box.append(record);
  }
  return box;
}

function showOverview(result) {
  const { records, years, issues } = analyse(result.filings);
  const filed = years.filter((y) => !y.gap);
  const latest = filed[filed.length - 1] || {};
  const { revenue = null, profit = null } = latest;
  const caption = latest.year ? `${latest.year}, filing ${latest.id}${latest.flag ? " (verify)" : ""}` : "No accounts found";
  const margin = revenue > 0 && profit !== null ? (profit / revenue) * 100 : null;
  const toVerify = issues.filter((i) => i.type === "Needs verification").length;

  byId("companyName").textContent = result.company;
  byId("dataNote").textContent = result.note;
  const start = records.find((r) => r.form === "Incorporation");
  byId("meta").textContent = start ? `Incorporation filed ${formatDate(start.filed)}` : "Incorporation filing not in this data";

  const usable = filed.filter((y) => y.revenue !== null && !y.flag);
  const first = usable[0], last = usable[usable.length - 1];
  const losses = filed.filter((y) => y.profit < 0).map((y) => y.year);
  let intro = first ? `Reported revenue was ${money(first.revenue)} in ${first.year}` : "No usable revenue figures were found";
  if (first && first !== last) intro += ` and ${money(last.revenue)} in ${last.year}`;
  intro += losses.length ? `. Losses were reported in ${losses.join(" and ")}.` : ".";
  byId("story-intro").textContent = intro.replace(/(\d{4})-(\d{2})/g, "$1\u2011$2"); // keep years on one line

  byId("summary").replaceChildren(
    metric("Latest revenue", money(revenue), caption),
    metric(profit < 0 ? "Latest loss" : "Latest profit", money(profit), caption, profit === null ? "" : profit < 0 ? "bad" : "good"),
    metric("Profit margin", margin === null ? "No data" : `${margin.toFixed(1)}%`, "Profit as a share of revenue", margin < 0 ? "bad" : ""),
    metric("Data issues", String(issues.length), `${toVerify} need verification`, issues.length ? "warn" : "")
  );

  const cards = byId("summary").children;
  [["revenue", 0], ["profit", 1]].forEach(([key, n]) => {
    const spark = el("div", "", "spark"), max = Math.max(...filed.map((y) => Math.abs(y[key] ?? 0)), 1);
    spark.setAttribute("aria-hidden", "true");
    spark.append(...years.map((y) => {
      const bar = el("i", "", y.gap ? "none" : y.flag ? "odd" : y[key] < 0 ? "neg" : "");
      bar.style.height = y.gap ? "100%" : `${Math.max((Math.abs(y[key] ?? 0) / max) * 100, 6)}%`;
      return bar;
    }));
    cards[n].append(spark);
  });
  const meter = el("meter"), split = el("div", "", "split");
  meter.max = 100; meter.value = Math.max(margin ?? 0, 0);
  meter.setAttribute("aria-label", "Profit margin");
  cards[2].append(meter);
  split.setAttribute("aria-hidden", "true");
  split.append(...TYPES.map((type) => { const part = el("i"); part.style.flexGrow = countOf(issues, type); return part; }));
  cards[3].append(split);

  showTrust(issues);
  showIssues(issues, records, years); // first, so the story knows finding numbers
  showStory(records, years, result.filings);
  overview.hidden = false; // charts need a visible box
  showCharts(years);

  let summary = `${result.filings.length} filing records read. Files are processed in your browser.`;
  if (result.skipped > 0) summary += ` ${result.skipped} skipped because id or form was missing.`;
  byId("recordSummary").textContent = summary;
  overview.hidden = false;
}

// Both the sample data and uploads go through this one function.
async function load(getText, sourceName) {
  const thisLoad = ++latestLoad;
  overview.hidden = true; // never leave old results beside a new error
  showStatus(`Loading ${sourceName}…`);

  try {
    const result = parseFilings(await getText());
    if (thisLoad !== latestLoad) return;
    showOverview(result);
    showStatus("");
    if (sourceName !== "sample data") showToast(`${sourceName} loaded`);
  } catch (error) {
    if (thisLoad !== latestLoad) return;
    showStatus(error.message, true);
  }
}

fileInput.addEventListener("change", () => {
  const file = fileInput.files[0];
  if (!file) return;

  load(async () => {
    if (file.size > MAX_BYTES) {
      throw new Error("This file is over 5 MB. Choose a smaller file.");
    }
    return file.text();
  }, file.name);

  fileInput.value = ""; // lets the same file be chosen again
});

load(async () => {
  try {
    const response = await fetch(DEFAULT_FILE);
    if (!response.ok) throw new Error();
    return await response.text();
  } catch {
    throw new Error("Sample data could not load. Run the project with Live Server, or upload a file.");
  }
}, "sample data");

// Highlights the section you are reading in the navigation.
if (typeof IntersectionObserver !== "undefined") {
  const links = [...document.querySelectorAll("nav a")];
  const spy = new IntersectionObserver((entries) => entries.filter((e) => e.isIntersecting).forEach((e) =>
    links.forEach((a) => a.toggleAttribute("aria-current", a.hash === `#${e.target.id}`))), { rootMargin: "-30% 0px -60% 0px" });
  links.forEach((a) => spy.observe(document.querySelector(a.hash)));
}
