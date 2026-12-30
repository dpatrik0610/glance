import { StreamLanguage, type StreamParser } from "@codemirror/language";
import { javascript, typescript } from "@codemirror/legacy-modes/mode/javascript";
import { powerShell } from "@codemirror/legacy-modes/mode/powershell";
import { python } from "@codemirror/legacy-modes/mode/python";
import { sqlite } from "@codemirror/legacy-modes/mode/sql";

function windowsMode(batch: boolean): StreamParser<unknown> {
  const keyword = batch
    ? /^(?:if|else|for|in|do|goto|call|exit|set|setlocal|endlocal|echo|pause|start|cd|pushd|popd|copy|move|del|mkdir|type|exist|defined|errorlevel)\b/i
    : /^(?:if|else|for|in|loop|while|until|return|break|continue|try|catch|finally|throw|class|static|global|local|true|false|and|or|not|switch|case|default)\b/i;
  return {
    token(stream) {
      if (stream.eatSpace()) return null;
      if (stream.match(batch ? /^(?:@?rem\b|::).*/i : /^;.*/)) return "comment";
      if (stream.match(/^"(?:[^"\x60]|\x60.)*"?/) || (!batch && stream.match(/^'(?:[^'\x60]|\x60.)*'?/))) return "string";
      if (batch && stream.match(/^(?:%[^%\s]+%|![^!\s]+!|%%\w|%~?\d|%\*)/)) return "variable";
      if (!batch && stream.match(/^(?:#\w+|[^\s:]+::)/)) return "keyword";
      if (stream.match(keyword)) return "keyword";
      if (stream.match(/^\d+(?:\.\d+)?/)) return "number";
      if (stream.match(/^[\w]+(?=\s*\()/)) return "builtin";
      if (stream.match(/^\w+/)) return batch ? null : "variable";
      return stream.next()?.match(/[=+*/<>|&-]/) ? "operator" : null;
    },
  };
}

const batch = StreamLanguage.define(windowsMode(true));
export const languages = {
  ps1: { label: "PowerShell", mode: StreamLanguage.define(powerShell) },
  bat: { label: "Windows Batch", mode: batch },
  cmd: { label: "Command Prompt", mode: batch },
  py: { label: "Python", mode: StreamLanguage.define(python) },
  js: { label: "JavaScript · Bun", mode: StreamLanguage.define(javascript) },
  ts: { label: "TypeScript · Bun", mode: StreamLanguage.define(typescript) },
  ahk: { label: "AutoHotkey v2", mode: StreamLanguage.define(windowsMode(false)) },
  sql: { label: "SQLite", mode: StreamLanguage.define(sqlite) },
};
export type Language = keyof typeof languages;

