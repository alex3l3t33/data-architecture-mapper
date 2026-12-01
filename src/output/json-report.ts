import { jsonEntryDetails, type JsonInspection } from "../parsing/json-inspector";
import { escapeMarkdown, table } from "./markdown";

export function jsonInspectionReport(inspection: JsonInspection, source: string): string {
  const title = ["# JSON inspection report", "", `**Source** ${escapeMarkdown(source.replace(/[\r\n]+/g, " "))}`, ""];
  if (inspection.status === "too-deep") {
    return [...title, inspection.valid ? "**Valid JSON.**" : "**Invalid JSON.**", "",
      "The nesting depth exceeded the inspection limit.", ""].join("\n");
  }
  if (inspection.status === "invalid") {
    return [...title, "**Invalid JSON.**", "", "## Syntax errors", "",
      ...inspection.issues.map(({ line, column, message }) => `- Line ${line}, column ${column}. ${message}`), ""].join("\n");
  }

  return [
    ...title,
    "**Valid JSON syntax.**",
    "",
    `**Document shape** ${inspection.shape}`,
    "",
    `**Entries** ${inspection.entries.length} including root · ${inspection.entries.filter(({ type }) => type === "array").length} arrays`,
    "",
    "## Detected formats",
    "",
    ...(inspection.formats.length
      ? inspection.formats.map(({ name, count }) => `- ${name} (${count})`)
      : ["General JSON. No data architecture format was detected."]),
    "",
    ...(inspection.duplicateKeys.length ? [
      "## Duplicate keys", "",
      "These field paths are ambiguous because the same key occurs more than once in an object.", "",
      ...inspection.duplicateKeys.map(({ path, line, column }) => `- ${inlineCode(path)} at line ${line}, column ${column}`), ""
    ] : []),
    "## Field and array paths",
    "",
    "Array indices start at zero. JSON Pointers are shown as JSON strings. The empty string is the root pointer.",
    "",
    table(["JSONPath", "JSON Pointer", "Type", "Line", "Value", "Details"], inspection.entries.map((entry) => [
      inlineCode(entry.path), inlineCode(JSON.stringify(entry.pointer)), entry.type, String(entry.line), entry.value === undefined ? "—" : inlineCode(entry.value), jsonEntryDetails(entry)
    ])),
    ""
  ].join("\n");
}

export function inlineCode(value: string): string {
  const text = value.replace(/[\r\n]+/g, " ");
  let longest = 0;
  for (const [run] of text.matchAll(/`+/g)) longest = Math.max(longest, run.length);
  const fence = "`".repeat(longest + 1);
  return `${fence}${text}${fence}`;
}
