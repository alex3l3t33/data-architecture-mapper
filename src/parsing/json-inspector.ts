import { parseTree, ParseErrorCode, type Node, type ParseError } from "jsonc-parser";
import type { ParsedArtifact } from "../model/types";
import { asString, firstDefined } from "../utils/objects";
import { isSecretKey, REDACTED, redactString } from "../security/redaction";
import { ParserRegistry } from "./registry";

export type JsonValueType = Exclude<Node["type"], "property">;

export interface JsonEntry {
  path: string;
  pointer: string;
  type: JsonValueType;
  line: number;
  childCount?: number;
  itemTypes?: JsonValueType[];
  value?: string;
}

export interface JsonIssue {
  message: string;
  line: number;
  column: number;
}

interface JsonDocumentEntry extends JsonEntry {
  comparisonValue?: string;
}

type JsonParseFailure = { status: "invalid"; issues: JsonIssue[] } | { status: "too-deep"; valid: boolean };

type JsonDocument = JsonParseFailure | {
  status: "valid";
  entries: JsonDocumentEntry[];
  duplicateKeys: Array<{ path: string; line: number; column: number }>;
};

export type JsonInspection = JsonParseFailure | {
  status: "valid";
  shape: string;
  entries: JsonEntry[];
  formats: Array<{ name: string; count: number }>;
  duplicateKeys: Array<{ path: string; line: number; column: number }>;
};

const ISSUE_MESSAGES: Record<ParseErrorCode, string> = {
  [ParseErrorCode.InvalidSymbol]: "Unexpected character or literal.",
  [ParseErrorCode.InvalidNumberFormat]: "Invalid number.",
  [ParseErrorCode.PropertyNameExpected]: "Expected a property name in double quotes.",
  [ParseErrorCode.ValueExpected]: "Expected a JSON value.",
  [ParseErrorCode.ColonExpected]: "Expected a colon after the property name.",
  [ParseErrorCode.CommaExpected]: "Expected a comma between entries.",
  [ParseErrorCode.CloseBraceExpected]: "Expected a closing brace.",
  [ParseErrorCode.CloseBracketExpected]: "Expected a closing bracket.",
  [ParseErrorCode.EndOfFileExpected]: "Expected the document to end after the first value.",
  [ParseErrorCode.InvalidCommentToken]: "JSON does not allow comments.",
  [ParseErrorCode.UnexpectedEndOfComment]: "JSON does not allow comments.",
  [ParseErrorCode.UnexpectedEndOfString]: "Unterminated string.",
  [ParseErrorCode.UnexpectedEndOfNumber]: "Incomplete number.",
  [ParseErrorCode.InvalidUnicode]: "Invalid Unicode escape.",
  [ParseErrorCode.InvalidEscapeCharacter]: "Invalid string escape.",
  [ParseErrorCode.InvalidCharacter]: "Invalid character in a string."
};

const registry = new ParserRegistry();

export function inspectJson(input: string, sourcePath = "pasted.json"): JsonInspection {
  const text = input.startsWith("\uFEFF") ? input.slice(1) : input;
  const document = inspectJsonStructure(text);
  if (document.status !== "valid") return document;
  const formats = new Map<string, number>();
  for (const artifact of registry.parse(sourcePath, text).artifacts) {
    const name = formatName(artifact);
    formats.set(name, (formats.get(name) ?? 0) + 1);
  }
  return {
    ...document,
    shape: documentShape(document.entries[0]!),
    entries: document.entries.map(({ comparisonValue: _, ...entry }) => entry),
    formats: [...formats.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, count]) => ({ name, count }))
  };
}

export function inspectJsonStructure(input: string): JsonDocument {
  const text = input.startsWith("\uFEFF") ? input.slice(1) : input;
  const errors: ParseError[] = [];
  let root: Node | undefined;
  try {
    root = parseTree(text, errors, { disallowComments: true, allowTrailingComma: false });
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    try {
      JSON.parse(text);
      return { status: "too-deep", valid: true };
    } catch {
      return { status: "too-deep", valid: false };
    }
  }

  const lineStarts = [0];
  for (const match of text.matchAll(/\r\n|\n|\r/g)) lineStarts.push(match.index + match[0].length);
  if (!root || errors.length) {
    const unique = new Map<number, ParseErrorCode>();
    for (const { error, offset } of errors) if (!unique.has(offset)) unique.set(offset, error);
    return {
      status: "invalid",
      issues: [...unique].slice(0, 20).map(([offset, error]) => ({
        message: ISSUE_MESSAGES[error], ...location(lineStarts, offset)
      }))
    };
  }

  const entries: JsonDocumentEntry[] = [];
  const duplicateKeys: Array<{ path: string; line: number; column: number }> = [];
  const pending = [{ node: root, path: "$", pointer: "", offset: root.offset, secret: false }];
  while (pending.length) {
    const { node, path, pointer, offset, secret } = pending.pop()!;
    const type = node.type as JsonValueType;
    const children = node.children ?? [];
    const entry: JsonDocumentEntry = { path, pointer, type, line: location(lineStarts, offset).line };
    if (type === "object" || type === "array") entry.childCount = children.length;
    if (type === "array") {
      entry.itemTypes = [...new Set(children.map((child) => child.type as JsonValueType))];
      for (let index = children.length - 1; index >= 0; index--) {
        const child = children[index]!;
        pending.push({ node: child, path: `${path}[${index}]`, pointer: `${pointer}/${index}`, offset: child.offset, secret });
      }
    } else if (type === "object") {
      const keys = new Set<string>();
      const properties = children.flatMap((property) => {
        const [key, value] = property.children ?? [];
        if (!key || !value) return [];
        const name = String(key.value);
        const childPath = /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? `${path}.${name}` : `${path}[${JSON.stringify(name)}]`;
        if (keys.has(name)) duplicateKeys.push({ path: childPath, ...location(lineStarts, key.offset) });
        keys.add(name);
        return [{
          node: value, path: childPath, pointer: `${pointer}/${name.replaceAll("~", "~0").replaceAll("/", "~1")}`,
          offset: key.offset, secret: secret || isSecretKey(name)
        }];
      });
      for (let index = properties.length - 1; index >= 0; index--) pending.push(properties[index]!);
    } else {
      const raw = text.slice(node.offset, node.offset + node.length);
      entry.comparisonValue = type === "number" ? normalizedNumber(raw) : JSON.stringify(node.value);
      entry.value = secret ? REDACTED : type === "string" ? JSON.stringify(redactString(String(node.value))) : raw;
    }
    entries.push(entry);
  }

  return {
    status: "valid",
    entries,
    duplicateKeys: duplicateKeys.sort((left, right) => left.line - right.line || left.column - right.column)
  };
}

function normalizedNumber(raw: string): string {
  const [, sign, integer, fraction = "", exponent = "0"] = /^(-?)([0-9]+)(?:\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?$/.exec(raw) ?? [];
  if (integer === undefined) return raw;
  const digits = (integer + fraction).replace(/^0+/, "");
  if (!digits) return "0";
  let end = digits.length;
  while (digits[end - 1] === "0") end--;
  const scale = BigInt(exponent) - BigInt(fraction.length) + BigInt(digits.length - end);
  return `${sign}${digits.slice(0, end)}e${scale}`;
}

export function jsonEntryDetails(entry: JsonEntry): string {
  if (entry.type === "object") return `${entry.childCount} ${entry.childCount === 1 ? "field" : "fields"}`;
  if (entry.type !== "array") return "—";
  const types = entry.itemTypes?.join(", ");
  return `${entry.childCount} ${entry.childCount === 1 ? "item" : "items"}${types ? ` (${types})` : ""}`;
}

function location(starts: number[], offset: number): { line: number; column: number } {
  let left = 0;
  let right = starts.length;
  while (left + 1 < right) {
    const middle = Math.floor((left + right) / 2);
    if (starts[middle]! <= offset) left = middle;
    else right = middle;
  }
  return { line: left + 1, column: offset - starts[left]! + 1 };
}

function documentShape(root: JsonEntry): string {
  if (root.type !== "array") return `JSON ${root.type}`;
  if (!root.itemTypes?.length) return "Empty JSON array";
  if (root.itemTypes.length > 1) return `Mixed JSON array (${root.itemTypes.join(", ")})`;
  return `JSON array of ${root.itemTypes[0] === "null" ? "null values" : `${root.itemTypes[0]}s`}`;
}

function formatName(artifact: ParsedArtifact): string {
  switch (artifact.kind) {
    case "connector": {
      const className = (asString(firstDefined(artifact.config, ["connector.class", "connectorClass", "class"])) ?? "").toLowerCase();
      if (className.includes("mongo") && className.includes("sink")) return "MongoDB sink connector";
      return "Kafka Connect connector";
    }
    case "topic": return "Kafka topic definition";
    case "connect-worker": return "Kafka Connect worker";
    case "architecture-descriptor": return "Data Architecture Mapper descriptor";
    case "infrastructure": return "Infrastructure inventory";
    case "cluster": return "Cluster configuration";
    case "application": return "Application configuration";
  }
}
