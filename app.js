const state = { version: 2, months: {}, weeks: {}, days: {} };

const els = {};
let activeView = "day";
let selectedDate = toDateKey(new Date());
let selectedMonth = selectedDate.slice(0, 7);
let focusedEditor = null;
let uploadTarget = null;
let saveTimer = null;
let reminderTimer = null;

const meals = [
  ["breakfast", "早餐", 360],
  ["lunch", "午餐", 650],
  ["dinner", "晚餐", 580],
  ["snack", "加餐", 180],
];

const expenseCategories = ["饮食", "购物", "其他"];
const weekdaySlots = [
  ["08:00", "09:40"],
  ["10:00", "11:40"],
  ["13:30", "15:10"],
  ["15:30", "17:10"],
  ["18:20", "19:50"],
  ["20:30", "21:30"],
  ["21:30", "22:30"],
];
const weekendSlots = [
  ["08:00", "10:00"],
  ["10:00", "12:00"],
  ["12:00", "14:00"],
  ["14:00", "16:00"],
  ["16:00", "18:00"],
  ["18:00", "20:00"],
  ["20:00", "22:00"],
  ["22:00", "23:00"],
];

const DB_NAME = "daily-planner-pwa";
const DB_STORE = "state";
const STATE_KEY = "planner-state";

function $(id) {
  return document.getElementById(id);
}

function toDateKey(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function parseDate(key) {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(year, month - 1, day);
}

function monthKey(dateKey = selectedDate) {
  return dateKey.slice(0, 7);
}

function getWeekStart(dateKey) {
  const date = parseDate(dateKey);
  const day = date.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  date.setDate(date.getDate() + diff);
  return date;
}

function weekKey(dateKey = selectedDate) {
  return toDateKey(getWeekStart(dateKey));
}

function uid() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function money(value) {
  return `¥${Number(value || 0).toFixed(2)}`;
}

function escapeHtml(value) {
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function emptyState() {
  return { version: 3, months: {}, weeks: {}, days: {} };
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function ensureMonth(key = selectedMonth) {
  state.months[key] ||= {
    important: [],
    habits: [],
    budgets: [],
    entries: [],
  };
  state.months[key].important ||= [];
  state.months[key].habits ||= [];
  state.months[key].budgets ||= [];
  state.months[key].entries ||= [];
  return state.months[key];
}

function ensureWeek(key = weekKey()) {
  state.weeks[key] ||= {
    important: [],
    tasks: [],
    noteHtml: "",
  };
  state.weeks[key].important ||= [];
  state.weeks[key].tasks ||= [];
  state.weeks[key].noteHtml ||= "";
  return state.weeks[key];
}

function ensureDay(key = selectedDate) {
  state.days[key] ||= {
    timeline: {},
    meals: {},
    expenses: [],
    done: [],
    noteHtml: "",
  };
  const day = state.days[key];
  if (Array.isArray(day.timeline)) {
    const migrated = {};
    day.timeline.forEach((item) => {
      const slotId = slotIdFromTime(item.time);
      migrated[slotId] ||= [];
      migrated[slotId].push({ id: item.id || uid(), text: item.text || "", done: false });
    });
    day.timeline = migrated;
  }
  day.timeline ||= {};
  day.meals ||= {};
  meals.forEach(([mealKey]) => {
    if (typeof day.meals[mealKey] === "string") {
      day.meals[mealKey] = { text: day.meals[mealKey], calories: "", photo: "" };
    }
    day.meals[mealKey] ||= { text: "", calories: "", photo: "" };
  });
  day.expenses ||= [];
  day.done ||= [];
  day.noteHtml ||= "";
  return state.days[key];
}

function openPlannerDb() {
  return new Promise((resolve, reject) => {
    if (!("indexedDB" in window)) {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(DB_STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function readLocalState() {
  try {
    const db = await openPlannerDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORE, "readonly");
      const request = tx.objectStore(DB_STORE).get(STATE_KEY);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    });
  } catch {
    const raw = localStorage.getItem(STATE_KEY);
    return raw ? JSON.parse(raw) : null;
  }
}

async function writeLocalState(value) {
  try {
    const db = await openPlannerDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORE, "readwrite");
      tx.objectStore(DB_STORE).put(value, STATE_KEY);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    localStorage.setItem(STATE_KEY, JSON.stringify(value));
  }
}

async function loadState() {
  const data = (await readLocalState()) || emptyState();
  Object.assign(state, data);
  state.version = 3;
}

async function saveState(show = false) {
  syncEditors();
  state.updatedAt = new Date().toISOString();
  await writeLocalState(state);
  if (show) toast("已保存");
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => saveState().catch(() => toast("保存失败")), 500);
}

function toast(message) {
  els.toast.textContent = message;
  els.toast.classList.add("show");
  setTimeout(() => els.toast.classList.remove("show"), 1600);
}

function syncEditors() {
  ensureDay().noteHtml = els.dayNote.innerHTML;
  ensureWeek().noteHtml = els.weekNote.innerHTML;
}

function slotId(start, end) {
  return `${start}-${end}`.replaceAll(":", "");
}

function slotIdFromTime(time = "08:00") {
  const slots = getSlotsForDate(selectedDate);
  const found = slots.find(([start, end]) => time >= start && time <= end) || slots[0];
  return slotId(found[0], found[1]);
}

function getSlotsForDate(dateKey) {
  const day = parseDate(dateKey).getDay();
  return day === 0 || day === 6 ? weekendSlots : weekdaySlots;
}

function categoryOptions(selected, includeIncome = false) {
  const values = includeIncome ? ["收入", ...expenseCategories] : expenseCategories;
  return values
    .map((category) => `<option value="${category}" ${selected === category ? "selected" : ""}>${category}</option>`)
    .join("");
}

function importantDefaults(scope) {
  return {
    id: uid(),
    text: "",
    date: selectedDate,
    startTime: scope === "month" ? "09:00" : "08:00",
    endTime: "",
    remind: false,
    notifiedAt: "",
  };
}

function render() {
  selectedMonth = monthKey(selectedDate);
  els.todayLabel.textContent = new Intl.DateTimeFormat("zh-CN", {
    dateStyle: "full",
  }).format(parseDate(selectedDate));
  els.selectedDate.value = selectedDate;
  els.monthPicker.value = selectedMonth;
  renderDay();
  renderWeek();
  renderMonth();
}

function renderDay() {
  const day = ensureDay();
  els.viewTitle.textContent = "今日";

  els.timelineList.innerHTML = getSlotsForDate(selectedDate)
    .map(([start, end]) => {
      const id = slotId(start, end);
      const items = day.timeline[id] || [];
      return `
        <article class="timeline-slot">
          <div class="slot-time">
            <strong>${start}</strong>
            <span>${end}</span>
          </div>
          <div class="slot-body">
            ${items.map((item) => renderTimelineTodo(id, item)).join("")}
            <button class="inline-add" data-action="addTimeline" data-slot="${id}" type="button" aria-label="添加待办" title="添加待办">+</button>
          </div>
        </article>
      `;
    })
    .join("");

  els.mealGrid.innerHTML = meals
    .map(
      ([key, label]) => {
        const meal = day.meals[key] || {};
        return `
        <div class="meal-card">
          <div class="meal-head">
            <label>${label}</label>
            <button class="mini-button" data-meal-photo="${key}" type="button">拍图</button>
          </div>
          ${meal.photo ? `<img class="meal-photo" src="${meal.photo}" alt="${label}照片" />` : ""}
          <textarea data-meal="${key}" data-meal-field="text" placeholder="记录${label}吃了什么">${escapeHtml(meal.text)}</textarea>
          <div class="calorie-row">
            <input type="number" min="0" step="1" value="${escapeHtml(meal.calories)}" data-meal="${key}" data-meal-field="calories" placeholder="热量" />
            <span>kcal</span>
          </div>
        </div>
      `;
      }
    )
    .join("");

  els.dayExpenseList.innerHTML = day.expenses.map(renderExpenseRow).join("");
  const dailyTotal = day.expenses.reduce((sum, item) => sum + Number(item.amount || 0), 0);
  els.dayExpenseTotal.textContent = `今日支出合计 ${money(dailyTotal)}`;

  els.doneList.innerHTML = renderDoneList(day);

  if (document.activeElement !== els.dayNote) {
    els.dayNote.innerHTML = day.noteHtml || "";
  }
}

function renderTimelineTodo(slot, item) {
  return `
    <div class="todo-pill">
      <input type="checkbox" ${item.done ? "checked" : ""} data-kind="timelineDone" data-slot="${slot}" data-id="${item.id}" />
      <input value="${escapeHtml(item.text)}" placeholder="待办内容" data-kind="timelineText" data-slot="${slot}" data-id="${item.id}" />
      <button class="mini-button" data-remove="timeline" data-slot="${slot}" data-id="${item.id}" type="button">×</button>
    </div>
  `;
}

function timelineDoneItems(day) {
  return Object.entries(day.timeline || {}).flatMap(([slot, items]) =>
    (items || [])
      .filter((item) => item.done)
      .map((item) => ({
        ...item,
        slot,
        source: "timeline",
      }))
  );
}

function renderDoneList(day) {
  const linked = timelineDoneItems(day)
    .map(
      (item) => `
        <div class="row done-row">
          <span class="source-tag">时间轴</span>
          <input value="${escapeHtml(item.text)}" placeholder="完成了什么" data-kind="timelineText" data-slot="${item.slot}" data-id="${item.id}" />
          <button class="mini-button" data-action="undoTimelineDone" data-slot="${item.slot}" data-id="${item.id}" type="button">撤回</button>
        </div>
      `
    )
    .join("");
  const manual = day.done
    .map(
      (item) => `
        <div class="row done-row">
          <span class="source-tag manual">手动</span>
          <input value="${escapeHtml(item.text)}" placeholder="完成了什么" data-kind="doneText" data-id="${item.id}" />
          <button class="mini-button" data-remove="done" data-id="${item.id}" type="button">×</button>
        </div>
      `
    )
    .join("");
  return linked + manual || `<p class="summary-line">还没有完成记录</p>`;
}

function renderExpenseRow(item) {
  item.category ||= "饮食";
  return `
    <div class="finance-row">
      <div class="row-actions">
        <input type="number" min="0" step="0.01" value="${escapeHtml(item.amount)}" placeholder="金额" data-kind="expenseAmount" data-id="${item.id}" />
        <select data-kind="expenseCategory" data-id="${item.id}">${categoryOptions(item.category)}</select>
      </div>
      <input value="${escapeHtml(item.note)}" placeholder="备注" data-kind="expenseNote" data-id="${item.id}" />
      <button class="mini-button" data-remove="expense" data-id="${item.id}" type="button">删除</button>
    </div>
  `;
}

function renderWeek() {
  const start = getWeekStart(selectedDate);
  const days = Array.from({ length: 7 }, (_, i) => {
    const date = new Date(start);
    date.setDate(start.getDate() + i);
    return toDateKey(date);
  });
  const week = ensureWeek(days[0]);
  const names = ["一", "二", "三", "四", "五", "六", "日"];

  els.weekRange.textContent = `${days[0]} 至 ${days[6]}`;
  els.weekCalendar.innerHTML = days
    .map((key, index) => {
      const tasks = week.tasks.filter((task) => task.date === key);
      return `
        <button class="week-day ${key === selectedDate ? "today" : ""}" data-pick-date="${key}" type="button">
          <span class="day-name">周${names[index]}</span>
          <span class="day-number">${Number(key.slice(8))}</span>
          ${tasks.map((task) => `<span class="day-dot">${escapeHtml(task.text)}</span>`).join("")}
        </button>
      `;
    })
    .join("");

  els.weekImportantList.innerHTML = week.important
    .map((item) => renderImportantRow("week", item))
    .join("");

  els.weekTaskList.innerHTML = week.tasks
    .map(
      (task) => `
        <div class="task-row">
          <div class="row stack">
            <input value="${escapeHtml(task.text)}" placeholder="任务" data-kind="weekTaskText" data-id="${task.id}" />
            <input type="date" value="${escapeHtml(task.date)}" data-kind="weekTaskDate" data-id="${task.id}" />
          </div>
          <button class="mini-button" data-remove="weekTask" data-id="${task.id}" type="button">×</button>
        </div>
      `
    )
    .join("");

  if (document.activeElement !== els.weekNote) {
    els.weekNote.innerHTML = week.noteHtml || "";
  }
}

function renderMonth() {
  const month = ensureMonth();
  const [year, monthNumber] = selectedMonth.split("-").map(Number);
  const first = new Date(year, monthNumber - 1, 1);
  const firstDay = first.getDay() === 0 ? 7 : first.getDay();
  const daysInMonth = new Date(year, monthNumber, 0).getDate();
  const weekdayHeads = ["一", "二", "三", "四", "五", "六", "日"]
    .map((name) => `<div class="weekday-head">${name}</div>`)
    .join("");
  const blanks = Array.from({ length: firstDay - 1 }, () => `<div class="month-day blank"></div>`).join("");
  const dayCells = Array.from({ length: daysInMonth }, (_, index) => {
    const dateKey = `${selectedMonth}-${String(index + 1).padStart(2, "0")}`;
    const day = state.days[dateKey];
    const timeline = day?.timeline;
    const timelineCount = Array.isArray(timeline) ? timeline.length : Object.values(timeline || {}).flat().length;
    const tasks = day ? timelineCount + day.done.length : 0;
    const expenses = day ? day.expenses.reduce((sum, item) => sum + Number(item.amount || 0), 0) : 0;
    return `
      <button class="month-day ${dateKey === selectedDate ? "today" : ""}" data-pick-date="${dateKey}" type="button">
        <span class="day-number">${index + 1}</span>
        ${tasks ? `<span class="day-dot">${tasks} 项记录</span>` : ""}
        ${expenses ? `<span class="day-dot">${money(expenses)}</span>` : ""}
      </button>
    `;
  }).join("");

  els.monthLabel.textContent = `${year}年${monthNumber}月`;
  els.monthCalendar.innerHTML = weekdayHeads + blanks + dayCells;

  els.habitList.innerHTML = month.habits
    .map((habit) => renderHabit(habit, daysInMonth))
    .join("");

  els.monthImportantList.innerHTML = month.important
    .map((item) => renderImportantRow("month", item))
    .join("");

  renderFinance(month);
}

function renderImportantRow(scope, item) {
  item.date ||= selectedDate;
  item.startTime ||= "";
  item.endTime ||= "";
  item.remind ||= false;
  const prefix = scope === "week" ? "weekImportant" : "monthImportant";
  return `
    <div class="important-row">
      <input value="${escapeHtml(item.text)}" placeholder="${scope === "week" ? "本周" : "本月"}重要事项" data-kind="${prefix}Text" data-id="${item.id}" />
      <div class="time-grid">
        <input type="date" value="${escapeHtml(item.date)}" data-kind="${prefix}Date" data-id="${item.id}" />
        <input type="time" value="${escapeHtml(item.startTime)}" data-kind="${prefix}Start" data-id="${item.id}" />
        <input type="time" value="${escapeHtml(item.endTime)}" data-kind="${prefix}End" data-id="${item.id}" />
      </div>
      <label class="switch-line">
        <input type="checkbox" ${item.remind ? "checked" : ""} data-kind="${prefix}Remind" data-id="${item.id}" />
        <span>到点提醒</span>
      </label>
      <button class="mini-button" data-remove="${scope}Important" data-id="${item.id}" type="button">删除</button>
    </div>
  `;
}

function renderHabit(habit, daysInMonth) {
  const checks = Array.from({ length: daysInMonth }, (_, index) => {
    const dateKey = `${selectedMonth}-${String(index + 1).padStart(2, "0")}`;
    return `
      <label title="${dateKey}">
        ${index + 1}
        <input type="checkbox" ${habit.checks?.[dateKey] ? "checked" : ""} data-kind="habitCheck" data-id="${habit.id}" data-date="${dateKey}" />
      </label>
    `;
  }).join("");
  return `
    <div class="row stack">
      <div class="row-actions">
        <input value="${escapeHtml(habit.name)}" placeholder="打卡项目" data-kind="habitName" data-id="${habit.id}" />
        <button class="mini-button" data-remove="habit" data-id="${habit.id}" type="button">×</button>
      </div>
      <div class="habit-checks">${checks}</div>
    </div>
  `;
}

function getAllMonthEntries(month) {
  const dayEntries = Object.entries(state.days)
    .filter(([key]) => key.startsWith(selectedMonth))
    .flatMap(([date, day]) =>
      day.expenses.map((expense) => ({
        ...expense,
        type: "expense",
        date,
        source: "day",
      }))
    );
  return [...month.entries, ...dayEntries];
}

function renderFinance(month) {
  const entries = getAllMonthEntries(month);
  const income = entries
    .filter((item) => item.type === "income")
    .reduce((sum, item) => sum + Number(item.amount || 0), 0);
  const expense = entries
    .filter((item) => item.type !== "income")
    .reduce((sum, item) => sum + Number(item.amount || 0), 0);

  els.financeSummary.innerHTML = `
    <div class="summary-card">收入<strong>${money(income)}</strong></div>
    <div class="summary-card">支出<strong>${money(expense)}</strong></div>
    <div class="summary-card">余额<strong>${money(income - expense)}</strong></div>
    ${expenseCategories
      .map((category) => {
        const total = entries
          .filter((item) => item.type !== "income" && item.category === category)
          .reduce((sum, item) => sum + Number(item.amount || 0), 0);
        return `<div class="summary-card category-card">${category}<strong>${money(total)}</strong></div>`;
      })
      .join("")}
  `;

  els.budgetList.innerHTML = month.budgets
    .map((budget) => {
      budget.category ||= "饮食";
      const used = entries
        .filter((item) => item.type !== "income" && item.category === budget.category)
        .reduce((sum, item) => sum + Number(item.amount || 0), 0);
      return `
        <div class="finance-row">
          <div class="row-actions">
            <select data-kind="budgetCategory" data-id="${budget.id}">${categoryOptions(budget.category)}</select>
            <input type="number" min="0" step="0.01" value="${escapeHtml(budget.amount)}" placeholder="预算" data-kind="budgetAmount" data-id="${budget.id}" />
          </div>
          <p class="summary-line">已用 ${money(used)}，剩余 ${money(Number(budget.amount || 0) - used)}</p>
          <button class="mini-button" data-remove="budget" data-id="${budget.id}" type="button">删除</button>
        </div>
      `;
    })
    .join("");

  els.monthEntryList.innerHTML = month.entries
    .map(
      (entry) => `
        <div class="finance-row">
          <div class="row-actions">
            <select data-kind="monthEntryType" data-id="${entry.id}">
              <option value="expense" ${entry.type === "expense" ? "selected" : ""}>支出</option>
              <option value="income" ${entry.type === "income" ? "selected" : ""}>收入</option>
            </select>
            <input type="number" min="0" step="0.01" value="${escapeHtml(entry.amount)}" placeholder="金额" data-kind="monthEntryAmount" data-id="${entry.id}" />
          </div>
          <div class="row-actions">
            <input type="date" value="${escapeHtml(entry.date)}" data-kind="monthEntryDate" data-id="${entry.id}" />
            <select data-kind="monthEntryCategory" data-id="${entry.id}">${categoryOptions(entry.category || "饮食", entry.type === "income")}</select>
          </div>
          <input value="${escapeHtml(entry.note)}" placeholder="备注" data-kind="monthEntryNote" data-id="${entry.id}" />
          <button class="mini-button" data-remove="monthEntry" data-id="${entry.id}" type="button">删除</button>
        </div>
      `
    )
    .join("");
}

function setView(view) {
  activeView = view;
  document.querySelectorAll(".view").forEach((el) => el.classList.toggle("active", el.id === `${view}View`));
  document.querySelectorAll(".bottom-nav button").forEach((button) => {
    button.classList.toggle("active", button.dataset.view === view);
  });
  els.viewTitle.textContent = view === "day" ? "今日" : view === "week" ? "本周" : "本月";
}

function addItem(type, actionButton = null) {
  const day = ensureDay();
  const week = ensureWeek();
  const month = ensureMonth();
  if (type === "addTimeline") {
    const slot = actionButton?.dataset.slot || slotId(getSlotsForDate(selectedDate)[0][0], getSlotsForDate(selectedDate)[0][1]);
    day.timeline[slot] ||= [];
    day.timeline[slot].push({ id: uid(), text: "", done: false });
  }
  if (type === "addDayExpense") day.expenses.push({ id: uid(), amount: "", category: "饮食", note: "" });
  if (type === "addDone") day.done.push({ id: uid(), text: "" });
  if (type === "addWeekImportant") week.important.push(importantDefaults("week"));
  if (type === "addWeekTask") week.tasks.push({ id: uid(), date: selectedDate, text: "" });
  if (type === "addHabit") month.habits.push({ id: uid(), name: "", checks: {} });
  if (type === "addMonthImportant") month.important.push(importantDefaults("month"));
  if (type === "addBudget") month.budgets.push({ id: uid(), category: "饮食", amount: "" });
  if (type === "addMonthEntry") {
    month.entries.push({ id: uid(), type: "expense", date: selectedDate, amount: "", category: "饮食", note: "" });
  }
  if (type === "undoTimelineDone") {
    const slot = actionButton?.dataset.slot;
    const item = (day.timeline[slot] || []).find((entry) => entry.id === actionButton?.dataset.id);
    if (item) item.done = false;
  }
  render();
  scheduleSave();
}

function removeItem(type, id, removeButton = null) {
  const day = ensureDay();
  const week = ensureWeek();
  const month = ensureMonth();
  if (type === "timeline") {
    const slot = removeButton?.dataset.slot;
    if (slot && day.timeline[slot]) day.timeline[slot] = day.timeline[slot].filter((item) => item.id !== id);
  }
  if (type === "expense") day.expenses = day.expenses.filter((item) => item.id !== id);
  if (type === "done") day.done = day.done.filter((item) => item.id !== id);
  if (type === "weekImportant") week.important = week.important.filter((item) => item.id !== id);
  if (type === "weekTask") week.tasks = week.tasks.filter((item) => item.id !== id);
  if (type === "habit") month.habits = month.habits.filter((item) => item.id !== id);
  if (type === "monthImportant") month.important = month.important.filter((item) => item.id !== id);
  if (type === "budget") month.budgets = month.budgets.filter((item) => item.id !== id);
  if (type === "monthEntry") month.entries = month.entries.filter((item) => item.id !== id);
  render();
  scheduleSave();
}

function updateField(target) {
  const kind = target.dataset.kind;
  const id = target.dataset.id;
  const day = ensureDay();
  const week = ensureWeek();
  const month = ensureMonth();
  const value = target.type === "checkbox" ? target.checked : target.value;
  const update = (list, field) => {
    const item = list.find((entry) => entry.id === id);
    if (item) item[field] = value;
  };

  if (kind === "timelineDone" || kind === "timelineText") {
    const slotItems = day.timeline[target.dataset.slot] || [];
    const item = slotItems.find((entry) => entry.id === id);
    if (item) item[kind === "timelineDone" ? "done" : "text"] = value;
    if (kind === "timelineDone") renderDay();
    if (kind === "timelineText") els.doneList.innerHTML = renderDoneList(day);
  }
  if (kind === "expenseAmount") update(day.expenses, "amount");
  if (kind === "expenseCategory") update(day.expenses, "category");
  if (kind === "expenseNote") update(day.expenses, "note");
  if (kind === "doneText") update(day.done, "text");
  if (kind === "weekImportantText") update(week.important, "text");
  if (kind === "weekImportantDate") update(week.important, "date");
  if (kind === "weekImportantStart") update(week.important, "startTime");
  if (kind === "weekImportantEnd") update(week.important, "endTime");
  if (kind === "weekImportantRemind") update(week.important, "remind");
  if (kind === "weekTaskText") update(week.tasks, "text");
  if (kind === "weekTaskDate") update(week.tasks, "date");
  if (kind === "habitName") update(month.habits, "name");
  if (kind === "monthImportantText") update(month.important, "text");
  if (kind === "monthImportantDate") update(month.important, "date");
  if (kind === "monthImportantStart") update(month.important, "startTime");
  if (kind === "monthImportantEnd") update(month.important, "endTime");
  if (kind === "monthImportantRemind") update(month.important, "remind");
  if (kind === "budgetCategory") update(month.budgets, "category");
  if (kind === "budgetAmount") update(month.budgets, "amount");
  if (kind === "monthEntryType") update(month.entries, "type");
  if (kind === "monthEntryAmount") update(month.entries, "amount");
  if (kind === "monthEntryDate") update(month.entries, "date");
  if (kind === "monthEntryCategory") update(month.entries, "category");
  if (kind === "monthEntryNote") update(month.entries, "note");
  if (kind === "habitCheck") {
    const habit = month.habits.find((entry) => entry.id === id);
    if (habit) {
      habit.checks ||= {};
      habit.checks[target.dataset.date] = target.checked;
    }
  }
  if (target.dataset.meal) {
    day.meals[target.dataset.meal] ||= { text: "", calories: "", photo: "" };
    day.meals[target.dataset.meal][target.dataset.mealField] = value;
  }
  scheduleSave();
}

async function uploadMedia(file, editor) {
  const url = await fileToDataUrl(file);
  const html =
    file.type.startsWith("video/")
      ? `<video controls src="${url}"></video>`
      : `<img alt="${escapeHtml(file.name)}" src="${url}" />`;
  editor.focus();
  document.execCommand("insertHTML", false, html);
  scheduleSave();
}

async function uploadMealPhoto(file, mealKey) {
  const url = await fileToDataUrl(file);
  const meal = ensureDay().meals[mealKey];
  meal.photo = url;
  renderDay();
  scheduleSave();
}

function requestNotifications() {
  if (!("Notification" in window)) {
    toast("当前浏览器不支持通知");
    return;
  }
  Notification.requestPermission().then((permission) => {
    toast(permission === "granted" ? "提醒已开启" : "提醒未开启");
  });
}

function reminderCandidates() {
  return [
    ...Object.entries(state.months).flatMap(([, month]) => (month.important || []).map((item) => ({ ...item, scope: "本月" }))),
    ...Object.entries(state.weeks).flatMap(([, week]) => (week.important || []).map((item) => ({ ...item, scope: "本周" }))),
  ];
}

function startReminderLoop() {
  clearInterval(reminderTimer);
  reminderTimer = setInterval(() => {
    if (!("Notification" in window) || Notification.permission !== "granted") return;
    const now = new Date();
    const today = toDateKey(now);
    const currentMinutes = now.getHours() * 60 + now.getMinutes();
    reminderCandidates().forEach((item) => {
      if (!item.remind || !item.date || !item.startTime || item.date !== today) return;
      const [hours, minutes] = item.startTime.split(":").map(Number);
      const targetMinutes = hours * 60 + minutes;
      const stamp = `${item.date} ${item.startTime}`;
      if (item.notifiedAt === stamp || currentMinutes < targetMinutes || currentMinutes > targetMinutes + 1) return;
      new Notification(`${item.scope}重要事项`, {
        body: `${item.startTime}${item.endTime ? `-${item.endTime}` : ""} ${item.text || "有一件重要的事"}`,
      });
      markImportantNotified(item.id, stamp);
    });
  }, 30000);
}

function markImportantNotified(id, stamp) {
  Object.values(state.months).forEach((month) => {
    const item = month.important?.find((entry) => entry.id === id);
    if (item) item.notifiedAt = stamp;
  });
  Object.values(state.weeks).forEach((week) => {
    const item = week.important?.find((entry) => entry.id === id);
    if (item) item.notifiedAt = stamp;
  });
  scheduleSave();
}

function bindEvents() {
  document.querySelector(".bottom-nav").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-view]");
    if (!button) return;
    syncEditors();
    setView(button.dataset.view);
    render();
  });

  document.body.addEventListener("click", (event) => {
    const action = event.target.closest("[data-action]")?.dataset.action;
    const remove = event.target.closest("[data-remove]");
    const pick = event.target.closest("[data-pick-date]");
    const upload = event.target.closest("[data-upload]");
    const mealPhoto = event.target.closest("[data-meal-photo]");

    if (action) addItem(action, event.target.closest("[data-action]"));
    if (remove) removeItem(remove.dataset.remove, remove.dataset.id, remove);
    if (pick) {
      selectedDate = pick.dataset.pickDate;
      syncEditors();
      setView(activeView === "month" ? "day" : activeView);
      render();
      scheduleSave();
    }
    if (upload) {
      uploadTarget = { type: "note" };
      focusedEditor = $(upload.dataset.upload);
      els.mediaInput.accept = "image/*,video/*";
      els.mediaInput.removeAttribute("capture");
      els.mediaInput.click();
    }
    if (mealPhoto) {
      uploadTarget = { type: "meal", mealKey: mealPhoto.dataset.mealPhoto };
      els.mediaInput.accept = "image/*";
      els.mediaInput.setAttribute("capture", "environment");
      els.mediaInput.click();
    }
  });

  document.body.addEventListener("input", (event) => {
    if (event.target.matches("input, textarea, select")) {
      updateField(event.target);
      if (
        event.target.dataset.kind?.includes("Amount") ||
        event.target.dataset.kind?.includes("Category") ||
        event.target.dataset.kind === "expenseAmount" ||
        event.target.dataset.kind === "expenseCategory" ||
        event.target.dataset.kind === "monthEntryType"
      ) {
        renderMonth();
      }
    }
    if (event.target.classList.contains("note-editor")) {
      syncEditors();
      scheduleSave();
    }
  });

  els.selectedDate.addEventListener("change", () => {
    syncEditors();
    selectedDate = els.selectedDate.value;
    selectedMonth = monthKey(selectedDate);
    render();
    scheduleSave();
  });

  els.monthPicker.addEventListener("change", () => {
    syncEditors();
    selectedMonth = els.monthPicker.value;
    selectedDate = `${selectedMonth}-01`;
    render();
    scheduleSave();
  });

  els.dayNote.addEventListener("focus", () => {
    focusedEditor = els.dayNote;
  });
  els.weekNote.addEventListener("focus", () => {
    focusedEditor = els.weekNote;
  });

  els.mediaInput.addEventListener("change", async () => {
    const file = els.mediaInput.files[0];
    if (!file) return;
    try {
      if (uploadTarget?.type === "meal") {
        await uploadMealPhoto(file, uploadTarget.mealKey);
        toast("饮食照片已保存");
      } else if (focusedEditor) {
        await uploadMedia(file, focusedEditor);
        toast("媒体已插入");
      }
    } catch {
      toast("上传失败");
    } finally {
      els.mediaInput.value = "";
      uploadTarget = null;
    }
  });

  els.saveButton.addEventListener("click", () => saveState(true).catch(() => toast("保存失败")));
  els.notifyButton.addEventListener("click", requestNotifications);
}

async function init() {
  [
    "todayLabel",
    "viewTitle",
    "saveButton",
    "notifyButton",
    "selectedDate",
    "timelineList",
    "mealGrid",
    "dayExpenseList",
    "dayExpenseTotal",
    "doneList",
    "dayNote",
    "weekRange",
    "weekCalendar",
    "weekImportantList",
    "weekTaskList",
    "weekNote",
    "monthLabel",
    "monthPicker",
    "monthCalendar",
    "habitList",
    "monthImportantList",
    "financeSummary",
    "budgetList",
    "monthEntryList",
    "mediaInput",
    "toast",
  ].forEach((id) => {
    els[id] = $(id);
  });

  await loadState();
  bindEvents();
  setView("day");
  render();
  startReminderLoop();
}

init().catch(() => {
  document.body.innerHTML = "<main class='app-shell'><section class='panel'>应用启动失败，请检查本地服务。</section></main>";
});
