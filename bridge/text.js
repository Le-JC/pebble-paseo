"use strict";

var expandCards = require("./ui.js").expandCards;

function byteLength(text) {
  var bytes = 0;
  for (var ch of String(text)) {
    var cp = ch.codePointAt(0);
    if (cp <= 0x7f) {
      bytes += 1;
    } else if (cp <= 0x7ff) {
      bytes += 2;
    } else if (cp <= 0xffff) {
      bytes += 3;
    } else {
      bytes += 4;
    }
  }
  return bytes;
}

function clip(text, limit) {
  var out = "";
  var bytes = 0;
  for (var ch of String(text)) {
    var size = byteLength(ch);
    if (bytes + size > limit) break;
    out += ch;
    bytes += size;
  }
  return out;
}

function split(text, limit) {
  var source = String(text);
  if (source === "") return [""];
  var chars = Array.from(source);
  var sizes = chars.map(byteLength);
  var pieces = [];
  var start = 0;
  while (start < chars.length) {
    var bytes = 0;
    var end = start;
    while (end < chars.length && bytes + sizes[end] <= limit) {
      bytes += sizes[end];
      end += 1;
    }
    if (end === start) {
      // A single code point larger than the limit cannot be split; keep it whole.
      end = start + 1;
      bytes = sizes[start];
    }
    var stop = end;
    if (end < chars.length) {
      var prefix = 0;
      var lastBreak = -1;
      for (var i = start; i < end; i += 1) {
        var ch = chars[i];
        if ((ch === " " || ch === "\n") && prefix >= bytes / 2) {
          lastBreak = i;
        }
        prefix += sizes[i];
      }
      if (lastBreak !== -1) stop = lastBreak + 1;
    }
    pieces.push(chars.slice(start, stop).join(""));
    start = stop;
  }
  return pieces;
}

function isTableSeparator(line) {
  if (!/^[ \t|:\-]+$/.test(line)) return false;
  return line.indexOf("|") !== -1 && line.indexOf("-") !== -1;
}

function formatTableRow(line) {
  var t = line.trim();
  if (t.charAt(0) !== "|") return line;
  if (t.charAt(t.length - 1) === "|") {
    t = t.slice(1, -1);
  } else {
    t = t.slice(1);
  }
  var cells = t.split("|");
  for (var i = 0; i < cells.length; i += 1) {
    cells[i] = cells[i].trim();
  }
  return cells.join(" · ");
}

function formatInline(line) {
  var out = line;
  out = out.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  out = out.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
  out = out.replace(/\*\*([^*]+)\*\*/g, "$1");
  out = out.replace(/__([^_]+)__/g, "$1");
  out = out.replace(/`([^`]+)`/g, "$1");
  return out;
}

function plain(markdown) {
  var source = markdown === undefined || markdown === null ? "" : String(markdown);
  source = source.replace(/\0/g, "").replace(/\r\n?/g, "\n");
  source = expandCards(source);
  var lines = source.split("\n");
  var kept = [];
  for (var i = 0; i < lines.length; i += 1) {
    var line = lines[i];
    if (line.trim().indexOf("```") === 0) continue;
    if (isTableSeparator(line)) continue;
    if (/^\s{0,3}#{1,6}(\s|$)/.test(line)) {
      line = line.replace(/^\s*#{1,6}\s*/, "");
    }
    line = line.replace(/^(\s*)[-*+] /, "$1• ");
    if (/^\s*\|/.test(line)) {
      line = formatTableRow(line);
    }
    line = formatInline(line);
    kept.push(line);
  }
  var out = kept.join("\n");
  out = out.replace(/\n{3,}/g, "\n\n");
  return out.trim();
}

function reply(markdown) {
  var text = plain(markdown);
  var suffix = "\n\n… More in Paseo.";
  if (byteLength(text) <= 4000) return text;
  return clip(text, 4000 - byteLength(suffix)) + suffix;
}

module.exports = {
  byteLength: byteLength,
  clip: clip,
  split: split,
  plain: plain,
  reply: reply
};
