import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const html = fs.readFileSync(new URL("../src/config.html", import.meta.url), "utf8");
const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
assert.ok(scriptMatch, "config.html has one inline <script>");
const script = scriptMatch[1];

const IDS = [
  "status",
  "defaults",
  "connection",
  "directory",
  "customRow",
  "custom",
  "profile",
  "save",
  "link",
  "password",
  "pair",
  "forget",
  "refresh"
];

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function optionPairs(select) {
  return select.options.map((option) => [option.value, option.textContent]);
}

function pairedStatus() {
  return {
    paired: true,
    hostname: "paseo.example",
    hasPassword: true,
    directory: "/srv/app",
    profileId: "p1",
    directories: [
      { path: "/srv/app", label: "App" },
      { path: "/srv/other", label: "Other" }
    ],
    profiles: [
      { id: "p1", name: "Default", detail: "fast" },
      { id: "p2", name: "Thinker" }
    ]
  };
}

class FakeOption {
  constructor(text, value) {
    this.text = String(text);
    this.textContent = String(text);
    this.value = value === undefined ? String(text) : String(value);
  }
}

class FakeElement {
  constructor(id) {
    this.id = id;
    this.value = "";
    this.textContent = "";
    this.hidden = false;
    this.disabled = false;
    this.open = false;
    this.options = [];
    this.className = "";
    this.dataset = {};
    this.placeholder = "";
    this._listeners = Object.create(null);
  }

  add(option) {
    this.options.push(option);
  }

  addEventListener(type, fn) {
    if (!this._listeners[type]) this._listeners[type] = [];
    this._listeners[type].push(fn);
  }

  dispatch(type) {
    const list = this._listeners[type] || [];
    for (const fn of list) fn({ type, target: this });
  }

  click() {
    this.dispatch("click");
  }
}

function makePage(responder = async () => ({ paired: false })) {
  const el = {};
  for (const id of IDS) el[id] = new FakeElement(id);
  const buttons = [el.save, el.pair, el.forget, el.refresh];

  const document = {
    getElementById(id) {
      if (!el[id]) throw new Error("Unexpected id: " + id);
      return el[id];
    },
    querySelectorAll(selector) {
      if (selector !== "button") throw new Error("Unexpected selector: " + selector);
      return buttons;
    }
  };

  const sent = [];
  const logs = [];
  const timers = [];
  let nextTimerId = 1;
  let currentResponder = responder;
  let readyHandler = null;

  const pebble = {
    addEventListener(type, fn) {
      if (type === "ready") readyHandler = fn;
    },
    sendMessage(target, message) {
      sent.push({ target, message });
      return Promise.resolve().then(() => currentResponder(message));
    }
  };

  const context = {
    document,
    Pebble: pebble,
    Option: FakeOption,
    setTimeout(fn, ms) {
      const timer = { id: nextTimerId++, fn, ms, cleared: false, fired: false };
      timers.push(timer);
      return timer.id;
    },
    clearTimeout(id) {
      const timer = timers.find((entry) => entry.id === id);
      if (timer) timer.cleared = true;
    },
    console: {
      log: (...args) => logs.push(args.map(String).join(" ")),
      warn: (...args) => logs.push(args.map(String).join(" ")),
      error: (...args) => logs.push(args.map(String).join(" "))
    }
  };

  vm.createContext(context);
  new vm.Script(script, { filename: "src/config.html" }).runInContext(context);

  const tick = () => new Promise((resolve) => setImmediate(resolve));

  return {
    el,
    buttons,
    sent,
    logs,
    timers,
    tick,
    setResponder(fn) {
      currentResponder = fn;
    },
    ready(target = "plugin") {
      assert.equal(typeof readyHandler, "function", "ready listener registered");
      readyHandler({ target });
    },
    fireTimer(timer) {
      assert.equal(timer.fired, false);
      timer.fired = true;
      timer.fn();
    }
  };
}

test("not paired: waits for plugin ready, loads status and shows not paired", async () => {
  const page = makePage(async () => ({ paired: false }));

  assert.equal(page.el.status.textContent, "Loading…");
  assert.equal(page.el.status.className, "status");
  assert.equal(page.el.defaults.hidden, true);
  assert.equal(page.el.connection.open, true);
  assert.equal(page.el.customRow.hidden, true);
  assert.equal(page.el.pair.textContent, "Pair");
  assert.equal(page.el.forget.hidden, true);
  assert.equal(page.el.refresh.hidden, true);
  assert.equal(page.el.password.placeholder, "Only if your server has one");
  for (const button of page.buttons) assert.equal(button.disabled, true);
  assert.equal(page.sent.length, 0);

  page.ready("pkjs");
  await page.tick();
  assert.equal(page.sent.length, 0, "ignores ready from pkjs");

  page.ready("plugin");
  assert.equal(page.el.status.textContent, "Connecting…");
  for (const button of page.buttons) assert.equal(button.disabled, true);
  assert.deepEqual(plain(page.sent), [
    { target: "plugin", message: { type: "status" } }
  ]);
  await page.tick();

  assert.equal(page.el.status.textContent, "Not paired");
  assert.equal(page.el.status.className, "status");
  assert.equal(page.el.defaults.hidden, true);
  assert.equal(page.el.connection.open, true);
  assert.equal(page.el.customRow.hidden, true);
  assert.equal(page.el.pair.textContent, "Pair");
  assert.equal(page.el.forget.hidden, true);
  assert.equal(page.el.refresh.hidden, true);
  for (const button of page.buttons) assert.equal(button.disabled, false);
});

test("paired: shows defaults and connection controls", async () => {
  const page = makePage(async () => pairedStatus());
  page.ready("plugin");
  await page.tick();

  assert.equal(page.el.status.textContent, "Connected to paseo.example");
  assert.equal(page.el.status.className, "status");
  assert.equal(page.el.defaults.hidden, false);
  assert.equal(page.el.connection.open, false);
  assert.equal(page.el.pair.textContent, "Update connection");
  assert.equal(page.el.forget.hidden, false);
  assert.equal(page.el.refresh.hidden, false);
  assert.equal(page.el.password.placeholder, "Saved");
  for (const button of page.buttons) assert.equal(button.disabled, false);

  assert.deepEqual(optionPairs(page.el.directory), [
    ["", "Choose a directory"],
    ["/srv/app", "App"],
    ["/srv/other", "Other"],
    ["__other", "Other path…"]
  ]);
  assert.equal(page.el.directory.value, "/srv/app");
  assert.equal(page.el.customRow.hidden, true);

  assert.deepEqual(optionPairs(page.el.profile), [
    ["", "Choose a profile"],
    ["p1", "Default (fast)"],
    ["p2", "Thinker"]
  ]);
  assert.equal(page.el.profile.value, "p1");

  page.el.directory.value = "__other";
  page.el.directory.dispatch("change");
  assert.equal(page.el.customRow.hidden, false);
  page.el.directory.value = "/srv/app";
  page.el.directory.dispatch("change");
  assert.equal(page.el.customRow.hidden, true);
});

test("problem: shows error, still shows defaults with saved path and profile", async () => {
  const page = makePage(async () => ({
    paired: true,
    hostname: "paseo.example",
    hasPassword: false,
    directory: "/saved/path",
    profileId: "saved-id",
    directories: [],
    profiles: [],
    problem: "Can't reach your Paseo server."
  }));
  page.ready("plugin");
  await page.tick();

  assert.equal(page.el.status.textContent, "Can't reach your Paseo server.");
  assert.match(page.el.status.className, /\berror\b/);
  assert.equal(page.el.defaults.hidden, false);
  assert.equal(page.el.connection.open, true);
  assert.equal(page.el.pair.textContent, "Update connection");
  assert.equal(page.el.forget.hidden, false);
  assert.equal(page.el.refresh.hidden, false);
  assert.equal(page.el.password.placeholder, "Only if your server has one");

  assert.deepEqual(optionPairs(page.el.directory), [
    ["", "Choose a directory"],
    ["/saved/path", "/saved/path"],
    ["__other", "Other path…"]
  ]);
  assert.equal(page.el.directory.value, "/saved/path");

  assert.deepEqual(optionPairs(page.el.profile), [
    ["", "Choose a profile"],
    ["saved-id", "Saved profile"]
  ]);
  assert.equal(page.el.profile.value, "saved-id");
});

test("missing profile: saved profile option when loaded or when problem", async () => {
  const page = makePage(async () => ({
    paired: true,
    hostname: "paseo.example",
    hasPassword: false,
    directory: "",
    profileId: "gone",
    directories: [],
    profiles: [{ id: "p1", name: "One" }]
  }));
  page.ready("plugin");
  await page.tick();

  assert.deepEqual(optionPairs(page.el.profile), [
    ["", "Choose a profile"],
    ["p1", "One"],
    ["gone", "Saved profile (not found)"]
  ]);
  assert.equal(page.el.profile.value, "gone");

  const problemPage = makePage(async () => ({
    paired: true,
    hostname: "paseo.example",
    hasPassword: false,
    directory: "",
    profileId: "gone",
    directories: [],
    profiles: [],
    problem: "Server unavailable."
  }));
  problemPage.ready("plugin");
  await problemPage.tick();

  assert.deepEqual(optionPairs(problemPage.el.profile), [
    ["", "Choose a profile"],
    ["gone", "Saved profile"]
  ]);
  assert.equal(problemPage.el.profile.value, "gone");
});

test("pair sends link and password, then clears them", async () => {
  let resolvePair;
  const pairReply = new Promise((resolve) => {
    resolvePair = resolve;
  });
  const page = makePage((message) => {
    if (message.type === "pair") return pairReply;
    return { paired: false };
  });
  page.ready("plugin");
  await page.tick();

  page.el.link.value = "https://app.paseo.sh/#offer=secret-link";
  page.el.password.value = "secret-password";
  page.el.pair.click();

  assert.equal(page.el.status.textContent, "Connecting…");
  for (const button of page.buttons) assert.equal(button.disabled, true);
  assert.deepEqual(plain(page.sent.at(-1)), {
    target: "plugin",
    message: {
      type: "pair",
      link: "https://app.paseo.sh/#offer=secret-link",
      password: "secret-password"
    }
  });

  resolvePair(pairedStatus());
  await page.tick();

  assert.equal(page.el.link.value, "");
  assert.equal(page.el.password.value, "");
  assert.equal(page.el.status.textContent, "Connected to paseo.example");
  assert.equal(page.el.defaults.hidden, false);
  assert.equal(page.el.connection.open, false);
  assert.equal(page.el.pair.textContent, "Update connection");
  for (const button of page.buttons) assert.equal(button.disabled, false);
  assert.ok(!page.logs.join("\n").includes("secret-link"));
  assert.ok(!page.logs.join("\n").includes("secret-password"));
});

test("error reply changes only the status line and keeps pair inputs", async () => {
  const page = makePage((message) => {
    if (message.type === "pair") return { error: "Wrong password. Try again." };
    return { paired: false };
  });
  page.ready("plugin");
  await page.tick();

  page.el.link.value = "https://app.paseo.sh/#offer=abc";
  page.el.password.value = "bad-pass";
  page.el.pair.click();
  await page.tick();

  assert.equal(page.el.status.textContent, "Wrong password. Try again.");
  assert.match(page.el.status.className, /\berror\b/);
  assert.equal(page.el.link.value, "https://app.paseo.sh/#offer=abc");
  assert.equal(page.el.password.value, "bad-pass");
  assert.equal(page.el.connection.open, true);
  assert.equal(page.el.defaults.hidden, true);
  for (const button of page.buttons) assert.equal(button.disabled, false);
});

test("error reply keeps unsaved select choices", async () => {
  const page = makePage((message) => {
    if (message.type === "status") return pairedStatus();
    if (message.type === "save") return { error: "Could not save defaults." };
    return { paired: false };
  });
  page.ready("plugin");
  await page.tick();

  page.el.directory.value = "/srv/other";
  page.el.profile.value = "p2";
  page.el.save.click();
  await page.tick();

  assert.equal(page.el.status.textContent, "Could not save defaults.");
  assert.match(page.el.status.className, /\berror\b/);
  assert.equal(page.el.directory.value, "/srv/other");
  assert.equal(page.el.profile.value, "p2");
  assert.deepEqual(optionPairs(page.el.directory), [
    ["", "Choose a directory"],
    ["/srv/app", "App"],
    ["/srv/other", "Other"],
    ["__other", "Other path…"]
  ]);
  assert.deepEqual(optionPairs(page.el.profile), [
    ["", "Choose a profile"],
    ["p1", "Default (fast)"],
    ["p2", "Thinker"]
  ]);
  for (const button of page.buttons) assert.equal(button.disabled, false);
});

test("save sends normal and custom paths, keeps lists and shows Saved.", async () => {
  let pendingResolve = null;
  let pendingMessage = null;
  const page = makePage((message) => {
    if (message.type === "status") return pairedStatus();
    if (message.type === "save") {
      pendingMessage = message;
      return new Promise((resolve) => {
        pendingResolve = resolve;
      });
    }
    return { paired: false };
  });
  page.ready("plugin");
  await page.tick();

  page.el.directory.value = "/srv/other";
  page.el.profile.value = "p2";
  page.el.save.click();

  assert.equal(page.el.status.textContent, "Saving…");
  for (const button of page.buttons) assert.equal(button.disabled, true);
  assert.deepEqual(plain(page.sent.at(-1).message), {
    type: "save",
    directory: "/srv/other",
    profileId: "p2"
  });

  await page.tick();
  pendingResolve({
    paired: true,
    hostname: "paseo.example",
    hasPassword: true,
    directory: pendingMessage.directory,
    profileId: pendingMessage.profileId
  });
  await page.tick();

  assert.equal(page.el.status.textContent, "Saved.");
  assert.equal(page.el.status.className, "status");
  assert.deepEqual(optionPairs(page.el.directory), [
    ["", "Choose a directory"],
    ["/srv/app", "App"],
    ["/srv/other", "Other"],
    ["__other", "Other path…"]
  ]);
  assert.deepEqual(optionPairs(page.el.profile), [
    ["", "Choose a profile"],
    ["p1", "Default (fast)"],
    ["p2", "Thinker"]
  ]);
  assert.equal(page.el.directory.value, "/srv/other");
  assert.equal(page.el.profile.value, "p2");
  for (const button of page.buttons) assert.equal(button.disabled, false);

  page.el.directory.value = "__other";
  page.el.directory.dispatch("change");
  assert.equal(page.el.customRow.hidden, false);
  page.el.custom.value = "  /custom/project  ";
  page.el.profile.value = "p1";
  page.el.save.click();

  assert.equal(page.el.status.textContent, "Saving…");
  assert.deepEqual(plain(page.sent.at(-1).message), {
    type: "save",
    directory: "/custom/project",
    profileId: "p1"
  });

  await page.tick();
  pendingResolve({
    paired: true,
    hostname: "paseo.example",
    hasPassword: true,
    directory: pendingMessage.directory,
    profileId: pendingMessage.profileId
  });
  await page.tick();

  assert.equal(page.el.status.textContent, "Saved.");
  assert.deepEqual(optionPairs(page.el.directory), [
    ["", "Choose a directory"],
    ["/srv/app", "App"],
    ["/srv/other", "Other"],
    ["/custom/project", "/custom/project"],
    ["__other", "Other path…"]
  ]);
  assert.equal(page.el.directory.value, "/custom/project");
  assert.equal(page.el.customRow.hidden, true);
  assert.deepEqual(optionPairs(page.el.profile), [
    ["", "Choose a profile"],
    ["p1", "Default (fast)"],
    ["p2", "Thinker"]
  ]);
  assert.equal(page.el.profile.value, "p1");
});

test("forget needs two taps within 4 seconds", async () => {
  let resolveForget;
  const forgetReply = new Promise((resolve) => {
    resolveForget = resolve;
  });
  const page = makePage((message) => {
    if (message.type === "status") return pairedStatus();
    if (message.type === "forget") return forgetReply;
    return { paired: false };
  });
  page.ready("plugin");
  await page.tick();
  assert.equal(page.el.forget.textContent, "Forget this server");

  page.el.forget.click();
  assert.equal(page.el.forget.textContent, "Tap again to forget");
  assert.equal(page.sent.filter((item) => item.message.type === "forget").length, 0);
  let active = page.timers.filter((timer) => !timer.cleared && !timer.fired);
  assert.equal(active.length, 1);
  assert.equal(active[0].ms, 4000);

  page.fireTimer(active[0]);
  assert.equal(page.el.forget.textContent, "Forget this server");

  page.el.forget.click();
  assert.equal(page.el.forget.textContent, "Tap again to forget");
  page.el.forget.click();

  assert.equal(page.sent.filter((item) => item.message.type === "forget").length, 1);
  assert.deepEqual(plain(page.sent.at(-1).message), { type: "forget" });
  assert.equal(page.el.status.textContent, "Connecting…");
  for (const button of page.buttons) assert.equal(button.disabled, true);
  active = page.timers.filter((timer) => !timer.cleared && !timer.fired);
  assert.equal(active.length, 0);

  resolveForget({ paired: false });
  await page.tick();

  assert.equal(page.el.status.textContent, "Not paired");
  assert.equal(page.el.defaults.hidden, true);
  assert.equal(page.el.connection.open, true);
  assert.equal(page.el.pair.textContent, "Pair");
  assert.equal(page.el.forget.hidden, true);
  assert.equal(page.el.refresh.hidden, true);
  for (const button of page.buttons) assert.equal(button.disabled, false);
});

test("rejected sendMessage shows the unreachable-plugin error and keeps inputs", async () => {
  const page = makePage((message) => {
    if (message.type === "status") return { paired: false };
    throw new Error("plugin unavailable");
  });
  page.ready("plugin");
  await page.tick();

  page.el.link.value = "https://app.paseo.sh/#offer=abc";
  page.el.password.value = "secret";
  page.el.pair.click();
  await page.tick();

  assert.equal(
    page.el.status.textContent,
    "Could not reach the plugin. Close and reopen these settings."
  );
  assert.match(page.el.status.className, /\berror\b/);
  assert.equal(page.el.link.value, "https://app.paseo.sh/#offer=abc");
  assert.equal(page.el.password.value, "secret");
  for (const button of page.buttons) assert.equal(button.disabled, false);
});

test("rejected status sendMessage shows the error and re-enables buttons", async () => {
  const page = makePage(() => {
    throw new Error("boom");
  });
  page.ready("plugin");
  await page.tick();

  assert.equal(
    page.el.status.textContent,
    "Could not reach the plugin. Close and reopen these settings."
  );
  assert.match(page.el.status.className, /\berror\b/);
  for (const button of page.buttons) assert.equal(button.disabled, false);
});

test("config.html is self-contained: no http resource loads, no innerHTML, labels everywhere", () => {
  assert.ok(!/innerHTML/.test(html), "no innerHTML");
  assert.ok(!/\blocalStorage\b/.test(html), "no localStorage");
  assert.ok(!/\b(?:src|href)\s*=\s*["']?\s*https?:/i.test(html), "no http src or href");
  assert.ok(!/\burl\(\s*["']?\s*https?:/i.test(html), "no http url()");
  assert.ok(!/<link\b/i.test(html), "no link elements");
  assert.ok(!/<script\b[^>]*\bsrc\s*=/i.test(html), "no external scripts");

  const inputs = [...html.matchAll(/<(?:input|select)\b[^>]*>/gi)].map((match) => match[0]);
  const ids = inputs.map((tag) => {
    const match = tag.match(/\bid\s*=\s*["']([^"']+)["']/i);
    return match ? match[1] : "";
  });

  for (const id of ["directory", "custom", "profile", "link", "password"]) {
    assert.ok(ids.includes(id), `has input/select #${id}`);
  }
  for (const id of ids) {
    assert.ok(id, "every input/select has an id");
    const labelRe = new RegExp(`<label\\b[^>]*\\bfor\\s*=\\s*["']${id}["']`, "i");
    assert.ok(labelRe.test(html), `has label for #${id}`);
  }

  const statusTag = html.match(/<p\b[^>]*\bid\s*=\s*["']status["'][^>]*>/i);
  assert.ok(statusTag, "has #status element");
  assert.ok(/\brole\s*=\s*["']status["']/i.test(statusTag[0]), "#status has role=status");
});
