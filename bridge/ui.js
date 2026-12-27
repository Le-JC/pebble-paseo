"use strict";
// Turns the ```ui blocks that Paseo draws as cards into text for the watch. A small reader for that
// language: a part it can't work out is left out, and a statement it can't read keeps its sentences.

var ELSEWHERE = "open in Paseo";
var TOKEN = /\s+|\/\/[^\n]*|"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'|`(?:[^`\\]|\\[\s\S])*`|\d+(?:\.\d+)?(?:e[+-]?\d+)?|[A-Za-z_$][\w$]*|\.\.\.|===|!==|=>|==|!=|<=|>=|&&|\|\||\?\?|\?\.(?!\d)|\*\*|[\s\S]/gi;
var POWER = { "??": 1, "||": 1, "&&": 2, "==": 3, "===": 3, "!=": 3, "!==": 3, "<": 4, ">": 4, "<=": 4, ">=": 4, "+": 5, "-": 5, "*": 6, "/": 6, "%": 6, "**": 7 };
var METHODS = "map filter find some every reduce join slice concat includes indexOf reverse sort split trim replace toFixed toUpperCase toLowerCase startsWith endsWith toLocaleString".split(" ");
var ESCAPES = { n: "\n", t: "\t", r: "", b: "", f: "", v: "", 0: "", "\n": "" };

function has(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function unescape(raw) {
  return raw.replace(/\\(?:u\{([\da-f]+)\}|u([\da-f]{4})|x([\da-f]{2})|([\s\S]))/gi, function (_, a, b, c, ch) {
    if (ch !== undefined) return has(ESCAPES, ch) ? ESCAPES[ch] : ch;
    var code = parseInt(a || b || c, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
}

// One token list per statement: a line break ends a statement only outside brackets.
function statements(source) {
  var list = [];
  var current = [];
  var depth = 0;
  (source.match(TOKEN) || []).forEach(function (token) {
    if (/^\s/.test(token)) {
      if (depth <= 0 && token.indexOf("\n") !== -1 && current.length) {
        list.push(current);
        current = [];
      }
      return;
    }
    if (token.indexOf("//") === 0) return;
    if (token === "(" || token === "[" || token === "{") depth += 1;
    if (token === ")" || token === "]" || token === "}") depth -= 1;
    current.push(token);
  });
  if (current.length) list.push(current);
  return list;
}

// Reads tokens into functions of a scope: read(tokens)(scope) gives the value.
function read(tokens) {
  var at = 0;

  function take(token) {
    if (tokens[at] !== token) return false;
    at += 1;
    return true;
  }
  function need(token) {
    if (!take(token)) throw new Error("Expected " + token);
  }
  function attempt(node, scope) {
    try {
      return node(scope);
    } catch (error) {
      return undefined;
    }
  }
  function until(end, item) {
    while (!take(end)) {
      item();
      if (!take(",")) {
        need(end);
        return;
      }
    }
  }
  function closing(from) {
    var depth = 0;
    for (var i = from; i < tokens.length; i += 1) {
      if ("([{".indexOf(tokens[i]) !== -1) depth += 1;
      if (")]}".indexOf(tokens[i]) !== -1 && (depth -= 1) === 0) return i;
    }
    throw new Error("Not closed");
  }

  function arrow(params) {
    need("=>");
    if (tokens[at] === "{") {
      at = closing(at) + 1;
      return function () { return undefined; };
    }
    var body = expression();
    return function (scope) {
      return function () {
        var inner = Object.create(scope);
        for (var i = 0; i < params.length; i += 1) inner[params[i]] = arguments[i];
        return body(inner);
      };
    };
  }

  function array() {
    var items = [];
    until("]", function () {
      var spread = take("...");
      items.push({ spread: spread, node: expression() });
    });
    return function (scope) {
      return items.reduce(function (out, item) {
        var value = attempt(item.node, scope);
        return out.concat(item.spread ? value || [] : [value]);
      }, []);
    };
  }

  function object() {
    var items = [];
    until("}", function () {
      if (take("...")) {
        items.push({ node: expression() });
        return;
      }
      var token = tokens[at++];
      var computed = token === "[" ? expression() : null;
      if (computed) need("]");
      var key = /^["']/.test(token) ? unescape(token.slice(1, -1)) : token;
      var node = take(":") ? expression() : function (scope) { return scope[key]; };
      items.push({ key: computed || function () { return key; }, node: node });
    });
    return function (scope) {
      var out = {};
      items.forEach(function (item) {
        var value = attempt(item.node, scope);
        if (item.key) out[item.key(scope)] = value;
        else Object.assign(out, value);
      });
      return out;
    };
  }

  function template(raw) {
    var parts = raw.split(/(\$\{(?:[^{}]|\{[^{}]*\})*\})/).map(function (part) {
      if (part.indexOf("${") !== 0) return function () { return unescape(part); };
      return read((part.slice(2, -1).match(TOKEN) || []).filter(function (token) { return !/^\s/.test(token); }));
    });
    return function (scope) {
      return parts.map(function (part) { return part(scope); }).join("");
    };
  }

  function call(name, target) {
    var args = [];
    var named = [];
    until(")", function () {
      if (tokens[at + 1] === ":") {
        var key = tokens[at];
        at += 2;
        named.push({ key: key, node: expression() });
      } else {
        var spread = take("...");
        args.push({ spread: spread, node: expression() });
      }
    });
    return function (scope) {
      var values = args.reduce(function (out, arg) {
        var value = attempt(arg.node, scope);
        return out.concat(arg.spread ? value || [] : [value]);
      }, []);
      if (name && scope[name] === undefined) {
        var component = { component: name, args: values, named: {} };
        named.forEach(function (item) { component.named[item.key] = attempt(item.node, scope); });
        return component;
      }
      return target(scope).apply(null, values);
    };
  }

  function member(target, key) {
    return function (scope) {
      var object = target(scope);
      var name = key(scope);
      if (object === undefined || object === null) return undefined;
      if (has(Object(object), name)) return object[name];
      if (METHODS.indexOf(name) === -1 || typeof object[name] !== "function") return undefined;
      return function () {
        // sort and reverse change their list; work on a copy.
        return object[name].apply(Array.isArray(object) ? object.slice() : object, arguments);
      };
    };
  }

  function primary() {
    var token = tokens[at++];
    if (token === undefined) throw new Error("Cut off");
    if (token === "[") return array();
    if (token === "{") return object();
    if (token === "(") {
      var end = closing(at - 1);
      if (tokens[end + 1] === "=>") {
        var params = tokens.slice(at, end).filter(function (t) { return t !== ","; });
        at = end + 1;
        return arrow(params);
      }
      var inner = expression();
      need(")");
      return inner;
    }
    if (token === "!" || token === "-" || token === "+") {
      var operand = postfix();
      return function (scope) {
        var value = operand(scope);
        return token === "!" ? !value : token === "-" ? -value : +value;
      };
    }
    if (token.length > 1 && (token[0] === '"' || token[0] === "'")) {
      var text = unescape(token.slice(1, -1));
      return function () { return text; };
    }
    if (token.length > 1 && token[0] === "`") return template(token.slice(1, -1));
    if (/^\d/.test(token)) return function () { return Number(token); };
    if (!/^[A-Za-z_$]/.test(token)) throw new Error("Unexpected " + token);
    if (tokens[at] === "=>") return arrow([token]);
    var name = function (scope) { return scope[token]; };
    return /^[A-Z]/.test(token) && take("(") ? call(token, name) : name;
  }

  function postfix() {
    var node = primary();
    for (;;) {
      if (take("(")) {
        node = call("", node);
      } else if (take("[")) {
        var index = expression();
        need("]");
        node = member(node, index);
      } else if (take(".") || take("?.")) {
        node = member(node, (function (key) { return function () { return key; }; })(tokens[at++]));
      } else {
        return node;
      }
    }
  }

  function combine(op, left, right) {
    return function (scope) {
      var a = left(scope);
      if (op === "&&") return a && right(scope);
      if (op === "||") return a || right(scope);
      if (op === "??") return a === undefined || a === null ? right(scope) : a;
      var b = right(scope);
      switch (op) {
        case "+": return a + b;
        case "-": return a - b;
        case "*": return a * b;
        case "/": return a / b;
        case "%": return a % b;
        case "**": return Math.pow(a, b);
        case "<": return a < b;
        case ">": return a > b;
        case "<=": return a <= b;
        case ">=": return a >= b;
        case "!=": case "!==": return a !== b;
        default: return a === b;
      }
    };
  }

  function binary(minimum) {
    var left = postfix();
    while (has(POWER, tokens[at] || "") && POWER[tokens[at]] >= minimum) {
      var op = tokens[at++];
      left = combine(op, left, binary(POWER[op] + (op === "**" ? 0 : 1)));
    }
    return left;
  }

  function expression() {
    var test = binary(1);
    if (!take("?")) return test;
    var yes = expression();
    need(":");
    var no = expression();
    return function (scope) { return test(scope) ? yes(scope) : no(scope); };
  }

  var node = expression();
  if (at < tokens.length) throw new Error("Unexpected " + tokens[at]);
  return node;
}

function round(value, digits) {
  return Number(Number(value).toFixed(digits || 0));
}

function newScope() {
  var scope = Object.create(null);
  scope.true = true;
  scope.false = false;
  scope.null = null;
  scope.round = round;
  scope.fmt = function (value, digits) {
    var parts = (digits === undefined ? String(round(value, 2)) : Number(value).toFixed(digits)).split(".");
    parts[0] = parts[0].replace(/\B(?=(\d{3})+$)/g, ",");
    return parts.join(".");
  };
  scope.sum = function (list) { return list.reduce(function (a, b) { return a + Number(b); }, 0); };
  scope.String = String;
  scope.Number = Number;
  scope.Math = Math;
  scope.Object = { keys: Object.keys, entries: function (o) { return Object.keys(o).map(function (k) { return [k, o[k]]; }); } };
  scope.JSON = { stringify: JSON.stringify };
  return scope;
}

// ---- Values to text ----

function filled(value) {
  return value !== undefined && value !== null && value !== "" && typeof value !== "function";
}

// Short blocks on lines of their own, with a blank line around longer ones.
function stack(blocks) {
  return blocks.filter(Boolean).reduce(function (out, block, i, all) {
    if (i === 0) return block;
    return out + (all[i - 1].indexOf("\n") !== -1 || block.indexOf("\n") !== -1 ? "\n\n" : "\n") + block;
  }, "");
}

function inline(value) {
  return show(value).replace(/\s*\n\s*/g, ", ");
}

function pairs(value) {
  if (Array.isArray(value)) return value.filter(Array.isArray);
  if (!value || typeof value !== "object" || value.component) return [];
  return Object.keys(value).map(function (key) { return [key, value[key]]; });
}

function pairLines(value) {
  return pairs(value).filter(function (pair) { return filled(pair[1]); }).map(function (pair) {
    return inline(pair[0]) + ": " + inline(pair[1]);
  }).join("\n");
}

var HEADS = ["title", "name", "label", "q", "front", "caption", "path", "text", "url", "value"];
var SKIP = ["tone", "icon", "image", "src", "url", "action", "id", "lat", "lng", "query", "answer", "language", "actionLabel"];
var BARE = ["detail", "note", "back", "body", "code", "text", "why"];

// A row object of any list component: "time title (status, value)", then its other fields.
function item(value, mark) {
  if (!value || typeof value !== "object" || value.component || Array.isArray(value)) return mark + inline(value);
  var used = SKIP.slice();
  function pick(keys) {
    for (var i = 0; i < keys.length; i += 1) {
      if (used.indexOf(keys[i]) !== -1 && keys !== HEADS) continue;
      if (!filled(value[keys[i]])) continue;
      used.push(keys[i]);
      return inline(value[keys[i]]);
    }
    return "";
  }
  var when = pick(["time", "date"]);
  var head = [when, pick(HEADS)].filter(Boolean).join(" ");
  var extra = [pick(["severity"]), pick(["status"]), pick(["value"])].filter(Boolean).join(", ");
  var lines = [mark + head + (extra ? " (" + extra + ")" : "")];
  if (filled(value.file)) {
    used.push("file", "line");
    lines.push(value.file + (filled(value.line) ? ":" + value.line : ""));
  }
  Object.keys(value).forEach(function (key) {
    if (used.indexOf(key) !== -1 || !filled(value[key]) || value[key] === false) return;
    var text = Array.isArray(value[key]) ? value[key].map(inline).filter(Boolean).join(", ") : typeof value[key] === "object" && !value[key].component ? pairLines(value[key]) : show(value[key]);
    if (text) lines.push(BARE.indexOf(key) !== -1 ? text : key.charAt(0).toUpperCase() + key.slice(1) + ": " + text);
  });
  return lines.join("\n");
}

function items(list, numbered) {
  var blocks = (Array.isArray(list) ? list : [list]).filter(filled).map(function (value, i) {
    return item(value, numbered ? i + 1 + ". " : "- ");
  });
  return blocks.join(blocks.some(function (block) { return block.indexOf("\n") !== -1; }) ? "\n\n" : "\n");
}

function table(columns, rows) {
  var names = (columns || []).map(function (column) { return column && column.label ? column.label : inline(column && column.key ? column.key : column); });
  var blocks = (rows || []).filter(Boolean).map(function (row) {
    var cells = (Array.isArray(row) ? row : names.map(function (name, i) {
      var column = columns[i];
      return row[column && column.key ? column.key : name];
    })).map(inline);
    if (cells.length <= 2) return "- " + cells.filter(Boolean).join(": ");
    return "- " + cells[0] + "\n" + cells.slice(1).map(function (cell, i) {
      return cell && (names[i + 1] ? names[i + 1] + ": " : "") + cell;
    }).filter(Boolean).join("\n");
  });
  return blocks.join(names.length > 2 ? "\n\n" : "\n");
}

function chart(labels, series, unit) {
  var groups = Array.isArray(series) ? { "": series } : series || {};
  return stack(Object.keys(groups).map(function (name) {
    var values = Array.isArray(groups[name]) ? groups[name] : (groups[name] || {}).values || [];
    var lines = values.map(function (value, i) {
      return "- " + (labels && filled(labels[i]) ? inline(labels[i]) + ": " : "") + inline(value) + (unit ? " " + unit : "");
    });
    return (name ? [name] : []).concat(lines).join("\n");
  }));
}

function needsPaseo(value) {
  return Boolean(value && value.component === "Load");
}

function show(value) {
  if (!filled(value)) return "";
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (Array.isArray(value)) return stack(value.map(show));
  if (typeof value !== "object") return String(value);
  if (!value.component) return item(value, "");

  var name = value.component;
  var args = value.args;
  function get(index, key) {
    return key && has(value.named, key) ? value.named[key] : args[index];
  }
  var elsewhere = "[" + name.replace(/([a-z])([A-Z])/g, "$1 $2") + ": " + ELSEWHERE + "]";
  if (args.some(needsPaseo)) return elsewhere;

  switch (name) {
    case "Card":
    case "Details":
      return stack([inline(get(0, "title")), show(get(1, "children"))]);
    case "Row": case "Stack": case "Grid": case "Carousel":
      return show(get(0, "children"));
    case "Form":
      return show(get(0, "children"));
    case "Tabs":
      return stack((args[1] || []).map(function (child, i) { return stack([inline((args[0] || [])[i]), show(child)]); }));
    case "Text": case "Badge":
      return show(args[0]);
    case "Callout":
      return stack([show(get(2, "title")), show(args[0])]);
    case "Draft":
      return stack([show(get(1, "title")), show(args[0])]);
    case "Code":
      return show(args[0]);
    case "Metric":
      return inline(args[0]) + ": " + inline(args[1]) + (filled(get(2, "note")) ? " (" + inline(get(2, "note")) + ")" : "");
    case "KeyValue":
      return pairLines(args[0]);
    case "Image":
      return "[Image" + (filled(get(1, "alt")) ? ": " + inline(get(1, "alt")) : "") + "]";
    case "ImageSearch": case "Icon": case "Divider": case "Other": case "Timer":
      return "";
    case "File":
      return inline(args[0]) + (filled(get(1, "line")) ? ":" + get(1, "line") : "");
    case "Snippet":
      return "[Code: " + inline(args[0]) + "]";
    case "Entity":
      return stack([inline(args[0]) + (filled(value.named.note) ? ": " + inline(value.named.note) : ""), pairLines(value.named.facts)]);
    case "Sources":
      return "Sources:\n" + items(args[0]);
    case "Table":
      return table(get(0, "columns"), get(1, "rows"));
    case "EditableTable":
      return table(get(1, "columns"), args[0]);
    case "Chart":
      return chart(get(1, "labels"), get(2, "series"), get(3, "unit"));
    case "SegmentedBar":
      return items((args[0] || []).map(function (part) {
        return part && { label: part.label, value: inline(part.value) + (filled(get(1, "unit")) ? " " + get(1, "unit") : "") };
      }));
    case "Progress": case "Gauge": {
      var max = name === "Gauge" ? get(2, "max") : get(1, "max");
      return (filled(value.named.label) ? inline(value.named.label) + ": " : "") + inline(args[0]) + (filled(max) ? "/" + inline(max) : name === "Progress" ? "%" : "");
    }
    case "Steps": case "Plan": case "Walkthrough":
      return items(args[0], true);
    case "Button":
      return "[" + inline(args[0]) + "]";
    case "FollowUps":
      return (args[0] || []).map(function (prompt) { return "[" + inline(prompt) + "]"; }).join("\n");
    case "Choice": case "Radio": case "Select": case "Checklist": case "OptionCards":
      return (filled(get(2, "label")) ? inline(get(2, "label")) + "\n" : "") + items(get(1, "options"));
    case "Slider": case "Stepper": case "Toggle": case "Input": case "TextArea": case "DateInput": case "Rating": case "ListEditor": {
      var label = has(value.named, "label") ? value.named.label : args.slice(1).filter(function (arg) { return typeof arg === "string"; })[0];
      return [inline(label), args[0] === false ? "off" : args[0] === true ? "on" : inline(args[0])].filter(Boolean).join(": ");
    }
    case "List": case "Timeline": case "Tree": case "Calendar": case "Quiz": case "Flashcards": case "Findings":
    case "Decision": case "Estimate": case "Status": case "Board": case "Roadmap": case "Map": case "Benchmark":
    case "Acceptance": case "Provenance": case "Tests": case "Dependencies": case "Pipeline": case "Gallery":
      return Array.isArray(args[0]) ? items(args[0]) : elsewhere;
    default:
      return elsewhere;
  }
}

// The readable strings of a statement that could not be read: those with a space in them.
function sentences(tokens) {
  return tokens.filter(function (token) { return /^["']./.test(token) && /\s/.test(token); }).map(function (token) {
    return unescape(token.slice(1, -1));
  }).join("\n");
}

function uiText(source) {
  var scope = newScope();
  var blocks = statements(source).map(function (tokens) {
    try {
      if (/^[A-Za-z_$]/.test(tokens[0]) && tokens[1] === "=") {
        scope[tokens[0]] = undefined;
        scope[tokens[0]] = read(tokens.slice(2))(scope);
        return "";
      }
      return show(read(tokens)(scope));
    } catch (error) {
      return sentences(tokens);
    }
  });
  return stack(blocks) || "[Card: " + ELSEWHERE + "]";
}

// Replaces every ```ui and ```app block of a Markdown reply. A block may be cut off at the end.
function expandCards(markdown) {
  return markdown.replace(/^[ \t]*```(ui|app)[ \t]*\n([\s\S]*?)(?:^[ \t]*```[ \t]*$|$(?![\s\S]))/gm, function (_, kind, body) {
    return "\n" + (kind === "ui" ? uiText(body) : "[Interactive view: " + ELSEWHERE + "]") + "\n";
  });
}

module.exports = { expandCards: expandCards };
