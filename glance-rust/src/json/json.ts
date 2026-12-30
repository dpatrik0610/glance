import { createScanner, printParseErrorCode, visit } from "jsonc-parser";

class JsonProblem extends Error {
  constructor(readonly offset: number, readonly line: number, column: number, reason: string) {
    super(`Line ${line}, column ${column} · ${reason}`);
  }
}

export function checkJson(text: string) {
  if (!/[^ \t\r\n]/.test(text)) return { valid: false, message: "Checked as you type", problem: null };
  let depth = 0;
  let count = 0;
  let kind = "";

  function value(type: string) {
    if (!depth) kind = type;
    if (depth === 1) count++;
  }

  function begin(type: string, offset: number, line: number, column: number) {
    value(type);
    if (++depth > 64) throw new JsonProblem(offset, line + 1, column + 1, "Maximum nesting depth is 64");
  }

  try {
    visit(text, {
      onObjectBegin: (offset, _, line, col) => begin("object", offset, line, col),
      onArrayBegin: (offset, _, line, col) => begin("array", offset, line, col),
      onObjectEnd: () => { depth--; },
      onArrayEnd: () => { depth--; },
      onLiteralValue: item => value(item === null ? "null" : typeof item),
      onError: (code, offset, _, line, col) => {
        const reason = printParseErrorCode(code).replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
        throw new JsonProblem(offset, line + 1, col + 1, reason);
      },
    }, { disallowComments: true, allowTrailingComma: false });
  } catch (error) {
    if (!(error instanceof JsonProblem)) throw error;
    return { valid: false, message: error.message, problem: error };
  }
  const unit = kind === "array" ? "item" : kind === "object" ? "key" : "";
  const summary = unit ? `${kind} · ${count} ${unit}${count === 1 ? "" : "s"}` : kind;
  return { valid: true, message: "Valid JSON · " + summary, problem: null };
}

// Only change whitespace between validated tokens, preserving duplicate keys and numeric precision.
export function formatJson(text: string, indent: boolean) {
  const scanner = createScanner(text, true);
  let result = "";
  let depth = 0;
  let afterOpen = false;
  let afterComma = false;
  while (scanner.getPosition() < text.length) {
    scanner.scan();
    const token = text.slice(scanner.getTokenOffset(), scanner.getPosition());
    const closing = token === "]" || token === "}";
    if (closing) depth--;
    if (indent && (afterComma || (afterOpen !== closing))) result += "\n" + "  ".repeat(depth);
    result += indent && token === ":" ? ": " : token;
    afterOpen = token === "[" || token === "{";
    afterComma = token === ",";
    if (afterOpen) depth++;
  }
  return result;
}
