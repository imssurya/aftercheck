// The board's page. Titles, notes and paths come from follow-up files, so they are only ever set as text, never as HTML.
const KEY = "aftercheck-token";
const REFRESH_MS = 30_000;
const RESULT_WORDS = { pass: "Passed", fail: "Failed", dropped: "Dropped" };

// The token arrives after the # and moves to this tab's storage, so it doesn't stay in the address or the history.
if (location.hash.length > 1) {
  sessionStorage.setItem(KEY, location.hash.slice(1));
  history.replaceState(null, "", "/");
}
const token = sessionStorage.getItem(KEY) ?? "";

const heading = document.getElementById("heading");
const list = document.getElementById("list");
const logo = document.getElementById("logo");
const messageLine = document.getElementById("message");

let board;
/** Which check is open, and which of its forms: { key, form }. */
let opened;
let messageTimer;

/** make("p", { class: "x" }, "text", child) */
function make(tag, attributes = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (name.startsWith("on")) element.addEventListener(name.slice(2), value);
    else if (value !== undefined && value !== false) element.setAttribute(name, value === true ? "" : value);
  }
  element.append(...children.filter((child) => child !== undefined));
  return element;
}

function say(text, isProblem = false) {
  clearTimeout(messageTimer);
  messageLine.textContent = text;
  messageLine.classList.toggle("problem", isProblem);
  messageTimer = setTimeout(() => { messageLine.textContent = ""; }, 7000);
}

async function call(path, body) {
  const response = await fetch(path, {
    method: body ? "POST" : "GET",
    headers: { "x-aftercheck-token": token, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const answer = await response.json();
  if (!response.ok) throw new Error(answer.error);
  return answer;
}

const keyOf = (item) => `${item.dir}\n${item.id}`;
const dayOf = (date) => new Date(`${date}T00:00:00Z`);
const format = (date, options) => dayOf(date).toLocaleDateString("en-GB", { timeZone: "UTC", ...options });
const daysUntil = (date) => Math.round((dayOf(date) - dayOf(board.today)) / 86_400_000);

function whenText(due) {
  const days = daysUntil(due);
  if (days < 0) return `${-days} ${days === -1 ? "day" : "days"} late`;
  if (days === 0) return "due today";
  return days === 1 ? "tomorrow" : `in ${days} days`;
}

/** Plays the logo's wink from the start. Reading the size makes the browser notice that the class was gone. */
function wink() {
  logo.classList.remove("wink");
  logo.getBoundingClientRect();
  logo.classList.add("wink");
}

async function act(body) {
  for (const button of list.querySelectorAll("button")) button.disabled = true;
  try {
    const answer = await call("/api/act", body);
    board = answer.board;
    opened = undefined;
    draw();
    heading.focus();
    say(answer.message);
    if (body.action === "done" && body.result !== "fail") wink();
  } catch (error) {
    for (const button of list.querySelectorAll("button")) button.disabled = false;
    say(error.message, true);
  }
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // The menu bar panel may not allow the clipboard API; copying a selection always works there.
    const area = make("textarea", { readonly: true });
    area.value = text;
    document.body.append(area);
    area.select();
    const copied = document.execCommand("copy");
    area.remove();
    if (!copied) throw new Error("Copying didn't work.");
  }
}

async function askAgent(item) {
  try {
    await copy(item.ask);
    say(`Copied. Paste it in a terminal: it opens ${board.agent} and runs this check.`);
  } catch (error) {
    say(error.message, true);
  }
}

function open(item, form) {
  const key = keyOf(item);
  const isSame = opened?.key === key && opened.form === form;
  opened = isSame ? undefined : { key, form };
  draw();
  const row = [...list.querySelectorAll(".check")].find((element) => element.dataset.key === key);
  const target = !isSame && form ? row?.querySelector(".form input, .form button") : row?.querySelector(form ? `[data-form="${form}"]` : ".title");
  (target ?? row?.querySelector(".title"))?.focus();
}

function noteField(label) {
  const input = make("input", { type: "text", maxlength: "2000" });
  return { input, field: make("label", {}, make("span", { class: "label" }, label), input) };
}

function formButtons(label, item, form) {
  return make("div", { class: "actions" },
    make("button", { class: "button main", type: "submit" }, label),
    make("button", { class: "button", type: "button", onclick: () => open(item, form) }, "Cancel"));
}

function doneForm(item) {
  const isMeasured = item.checks.includes("agent");
  const options = [["pass", "Passed"], ["fail", "Failed"], ["", isMeasured ? "Use the pass rule" : "No result"]];
  const choices = options.map(([value, label]) =>
    make("label", {}, make("input", { type: "radio", name: "result", value, checked: value === "" }), label));
  const { input, field } = noteField("What happened (optional)");
  const submit = (event) => {
    event.preventDefault();
    const result = new FormData(event.target).get("result") || undefined;
    act({ action: "done", dir: item.dir, id: item.id, result, note: input.value });
  };
  return make("form", { class: "form", onsubmit: submit },
    make("fieldset", {}, make("legend", {}, "How did it turn out?"), make("div", { class: "choices" }, ...choices)),
    field,
    formButtons(item.repeats ? "Save this round" : "Close it", item, "done"));
}

function laterForm(item) {
  const move = (until) => act({ action: "later", dir: item.dir, id: item.id, until });
  const tomorrow = new Date(dayOf(board.today).getTime() + 86_400_000).toISOString().slice(0, 10);
  // Filled in, because Safari shows today's date in an empty field.
  const date = make("input", { type: "date", "aria-label": "Another day", min: tomorrow, value: tomorrow });
  const quick = [["1d", "Tomorrow"], ["3d", "In 3 days"], ["7d", "In a week"]].map(([until, label]) =>
    make("button", { class: "button", type: "button", onclick: () => move(until) }, label));
  const submit = (event) => {
    event.preventDefault();
    if (date.value) move(date.value);
    else date.focus();
  };
  return make("form", { class: "form", onsubmit: submit },
    make("span", { class: "label" }, "Bring it back"),
    make("div", { class: "actions" }, ...quick),
    make("div", { class: "actions" }, date, make("button", { class: "button", type: "submit" }, "Move to this day")));
}

function dropForm(item) {
  const { input, field } = noteField(item.repeats ? "It won't repeat any more. Why? (optional)" : "Why doesn't it matter any more? (optional)");
  const submit = (event) => {
    event.preventDefault();
    act({ action: "drop", dir: item.dir, id: item.id, note: input.value });
  };
  return make("form", { class: "form", onsubmit: submit }, field, formButtons("Drop it", item, "drop"));
}

const FORMS = { done: doneForm, later: laterForm, drop: dropForm };

function details(item) {
  const rows = [["Expected", item.expect], ["If it passes", item.if_pass], ["If it fails", item.if_fail]].filter(([, text]) => text);
  return make("dl", { class: "details" }, ...rows.map(([name, text]) => make("div", {}, make("dt", {}, name), make("dd", {}, text))));
}

function check(item) {
  const isOpen = opened?.key === keyOf(item);
  const isDue = item.due <= board.today;
  const when = isDue && item.due < board.today ? make("strong", {}, whenText(item.due)) : whenText(item.due);
  const formButton = (form, label) =>
    make("button", { class: "button", type: "button", "data-form": form, "aria-expanded": String(isOpen && opened.form === form), onclick: () => open(item, form) }, label);
  const row = make("article", { class: "check", "data-key": keyOf(item) },
    make("button", { class: "title", type: "button", "aria-expanded": String(isOpen), onclick: () => open(item, isOpen ? opened.form : undefined) }, item.title),
    make("p", { class: "where" }, `${item.project}, `, when, item.repeats ? `, ${/^\d/.test(item.repeats) ? "round " : ""}${item.repeats}` : ""));
  if (isOpen) row.append(details(item));
  if (isDue || isOpen) {
    row.append(make("div", { class: "actions" },
      item.ask ? make("button", { class: "button main", type: "button", onclick: () => askAgent(item) }, `Ask ${board.agent}`) : undefined,
      formButton("done", "Done"), formButton("later", "Later"), formButton("drop", "Drop")));
  }
  if (isOpen && opened.form) row.append(FORMS[opened.form](item));
  return row;
}

function day(due, items) {
  return make("section", { class: due < board.today ? "day late" : "day" },
    make("time", { class: "date", datetime: due, "aria-label": format(due, { weekday: "long", day: "numeric", month: "long" }) },
      make("b", {}, format(due, { day: "numeric" })),
      make("span", {}, format(due, { month: "short", ...(due.slice(0, 4) === board.today.slice(0, 4) ? {} : { year: "numeric" }) }))),
    make("div", {}, ...items.map(check)));
}

function closedRow(item) {
  return make("div", { class: "closed" },
    make("span", { class: `stamp ${item.result ?? ""}` }, RESULT_WORDS[item.result] ?? "Done"),
    make("div", {},
      make("p", {}, item.title),
      make("p", { class: "where" }, `${item.project}, ${format(item.closed, { day: "numeric", month: "short" })}`),
      item.note ? make("p", { class: "note", title: item.note }, item.note) : undefined));
}

function headingText() {
  if (board.dueCount > 0) return `${board.dueCount} ${board.dueCount === 1 ? "check is" : "checks are"} due`;
  const next = board.open[0];
  return next ? `Nothing due. Next is ${format(next.due, { weekday: "long", day: "numeric", month: "long" })}` : "No checks waiting";
}

function draw() {
  heading.textContent = headingText();
  document.title = board.dueCount > 0 ? `${board.dueCount} due, aftercheck` : "aftercheck";
  const days = new Map();
  for (const item of board.open) days.set(item.due, [...(days.get(item.due) ?? []), item]);
  const drawDays = (isWanted) => [...days].filter(([due]) => isWanted(due)).map(([due, items]) => day(due, items));
  const parts = [
    ...drawDays((due) => due < board.today),
    make("div", { class: "today" }, `Today, ${format(board.today, { weekday: "short", day: "numeric", month: "short" })}`),
    ...drawDays((due) => due >= board.today),
  ];
  if (board.open.length === 0) {
    parts.push(make("p", { class: "empty" }, "When your agent says “check this in a few days”, aftercheck records it, and it comes up here on that day. Add one yourself with ", make("code", {}, "npx aftercheck add"), "."));
  }
  if (board.closed.length > 0) parts.push(make("h2", {}, "Lately closed"), ...board.closed.map(closedRow));
  if (board.invalid.length > 0) parts.push(make("p", { class: "trouble" }, `Couldn't read ${board.invalid.join(", ")}. Run “npx aftercheck validate” in that project to see why.`));
  list.replaceChildren(...parts);
}

/** Redraws, and puts the keyboard focus back on the same control. */
function redraw() {
  const active = document.activeElement;
  const key = active?.closest(".check")?.dataset.key;
  const label = active?.textContent;
  draw();
  if (key === undefined) return;
  const row = [...list.querySelectorAll(".check")].find((element) => element.dataset.key === key);
  [...(row?.querySelectorAll("button") ?? [])].find((button) => button.textContent === label)?.focus();
}

async function refresh() {
  // Don't redraw under someone who is filling in a form.
  if (opened?.form) return;
  try {
    const latest = await call("/api/board");
    if (opened?.form || JSON.stringify(latest) === JSON.stringify(board)) return;
    board = latest;
    redraw();
  } catch (error) {
    if (!board) heading.textContent = "The board isn't available";
    say(error instanceof TypeError ? "The board has stopped. Start it again with “npx aftercheck board”." : error.message, true);
  }
}

heading.tabIndex = -1;
// The menu bar app calls this when it opens the panel.
window.refreshBoard = refresh;
window.addEventListener("focus", refresh);
// A new address pasted into this tab brings a new token.
window.addEventListener("hashchange", () => location.reload());
setInterval(() => { if (!document.hidden) refresh(); }, REFRESH_MS);
refresh();
