import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const { plain, reply, byteLength } = createRequire(new URL("../bridge/index.js", import.meta.url))("./text.js");
const card = (source) => plain("```ui\n" + source + "\n```");

test("a card between paragraphs becomes readable text", () => {
  const input = 'Done.\n\n```ui\nCard("Next", [\n  Steps([{title: "Install", status: "done"}, {title: "Pair", detail: "Run `paseo daemon pair`."}]),\n  Button("Go", Send("Go now"), icon: "play")\n])\n```\n\nShall I?';
  assert.equal(plain(input), "Done.\n\nNext\n\n1. Install (done)\n\n2. Pair\nRun paseo daemon pair.\n\n[Go]\n\nShall I?");
});

test("tables, metrics, charts and lists", () => {
  assert.equal(card('Table(["Check", "Result"], [["Tests", Badge("passed", tone: "good")]])'), "• Tests: passed");
  assert.equal(card('Table(["Name", "Size", "Age"], [["a.txt", 3, "2d"]])'), "• a.txt\nSize: 3\nAge: 2d");
  assert.equal(card('Metric("Total", "$" + fmt(1234.5, 2), "a month")'), "Total: $1,234.50 (a month)");
  assert.equal(card('Chart("bar", ["Mon", "Tue"], {Visits: [3, 5]}, "k")'), "Visits\n• Mon: 3 k\n• Tue: 5 k");
  assert.equal(card('KeyValue({Host: "nas", Up: true, Disk: "80%"})'), "Host: nas\nUp: yes\nDisk: 80%");
});

test("choices show the options that can be answered by voice", () => {
  assert.equal(card('$a = ""\nRadio($a, [{value: "Fast", detail: "Costs more"}, {value: "Slow"}], label: "Which?")'), "Which?\n• Fast\nCosts more\n\n• Slow");
  assert.equal(card('$a = "x"\nChoice($a, ["x", "y"], label: "Pick")\nFollowUps(["Why?"])'), "Pick\n• x\n• y\n\n[Why?]");
});

test("state, functions and calculations are worked out", () => {
  assert.equal(card('$rows = [{p: 24}, {p: 32}]\neach = (n) => sum($rows.map(r => r.p)) / n\nplan = each(4) > 10 ? "Pro" : "Basic"\nText(`${plan}: ${fmt(each(4))} each`)'), "Pro: 14 each");
  assert.equal(card("Text(\"\" + round(2 ** 3 / 3, 1) + ' ' + (1 + 2) * 3)"), "2.7 9");
});

test("what only Paseo can show says so", () => {
  assert.equal(card("Card(\"Changes\", [Changes(), Tests(Load(\"x.json\")), PullRequest()])"), "Changes\n\n[Changes: open in Paseo]\n[Tests: open in Paseo]\n[Pull Request: open in Paseo]");
  assert.equal(plain("Play:\n```app\n<script>var x = 1;</script>\n```"), "Play:\n\n[Interactive view: open in Paseo]");
});

test("cut off, broken or hostile cards never fail and never show code", () => {
  assert.equal(plain('Hi\n```ui\nCard("My card", [Text("Read this first"), Button("Go'), "Hi\n\nMy card\nRead this first");
  assert.equal(card("if (x) {"), "[Card: open in Paseo]");
  assert.equal(card('Text("ok")\nText("a".constructor.constructor("return 1")())\nf = () => f()\nText(f())'), "ok");
  assert.equal(card('Card("Kept", [Text(missing.map(x => x)), Text("Still here")])'), "Kept\nStill here");
});

test("ordinary code blocks are unchanged, and long cards still end with the Paseo note", () => {
  assert.equal(plain('```js\nCard("x")\n```'), 'Card("x")');
  const long = reply('```ui\nText("' + "word ".repeat(2000) + '")\n```');
  assert.ok(long.endsWith("… More in Paseo.") && byteLength(long) <= 4000);
});
