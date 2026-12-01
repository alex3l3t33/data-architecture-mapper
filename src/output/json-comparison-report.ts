import { comparisonMethod, jsonComparisonRules, jsonFileOutcome, orderedJsonFilePairs, type JsonComparison, type JsonDiffRow, type JsonFileDiff } from "../services/json-diff";
import { inlineCode } from "./json-report";
import { escapeMarkdown, table } from "./markdown";

export function jsonComparisonReport(comparison: JsonComparison): string {
  return [
    "# JSON comparison",
    "",
    ...comparison.targets.flatMap(({ label, files, issues }) => {
      const pairs = orderedJsonFilePairs(files);
      const changed = pairs.filter(({ status }) => status !== "Unchanged");
      const unchanged = pairs.filter(({ status }) => status === "Unchanged");
      return [
        `## ${heading(label)}`,
        "",
        ...(comparison.mode !== "files" || issues.length ? [
          `- **Origin source** ${inlineCode(comparison.origin)}`,
          `- **Target source** ${inlineCode(label)}`, ""
        ] : []),
        ...issues.map((issue) => `- ${escapeMarkdown(issue)}`),
        ...(issues.length ? [""] : []),
        ...(!files.length && !issues.length ? ["No JSON files found in either source.", ""] : []),
        ...(comparison.mode === "files" ? pairs : changed).flatMap((file) => filePair(file, comparison.mode !== "files")),
        ...(comparison.mode !== "files" && unchanged.length ? [
          "### Unchanged file pairs",
          "",
          table(["Origin file", "Target file"], unchanged.map((file) => [
            file.originPaths.map(vaultLink).join(" "), file.targetPaths.map(vaultLink).join(" ")
          ])),
          ""
        ] : [])
      ];
    }),
    "## Comparison method",
    "",
    comparisonMethod[comparison.mode],
    "",
    jsonComparisonRules,
    ""
  ].join("\n");
}

function filePair(file: JsonFileDiff, showHeading: boolean): string[] {
  const fullFile = file.status === "Added" || file.status === "Removed";
  const added = file.status === "Added";
  return [
    ...(showHeading ? [`### ${heading(file.key)} · ${file.status}`, ""] : []),
    ...filePaths("Origin", file.originPaths),
    ...filePaths("Target", file.targetPaths),
    "",
    `**Result** ${jsonFileOutcome(file)}`,
    "",
    ...file.issues.map((issue) => `- ${escapeMarkdown(issue)}`),
    ...(file.issues.length ? [""] : []),
    ...(fullFile && file.rows.length ? [
      `**${added ? "Target" : "Origin"} file paths and values**`, "",
      table(["JSON path", added ? "Target value" : "Origin value"], file.rows.map((row) => [
        inlineCode(row.path), inlineCode((added ? row.after : row.before)!)
      ])), ""
    ] : []),
    ...(file.status === "Modified" ? [
      "**Differences**", "", ...file.rows.map(describeChange), ""
    ] : [])
  ];
}

function describeChange({ path, change, before, after }: JsonDiffRow): string {
  const field = inlineCode(path);
  const oldValue = before === undefined ? "missing" : inlineCode(before);
  const newValue = after === undefined ? "missing" : inlineCode(after);
  switch (change) {
    case "Added": return `- **Added** ${field} with value ${newValue}.`;
    case "Removed": return `- **Removed** ${field}, which had value ${oldValue}.`;
    case "Modified": return `- **Changed** ${field} from ${oldValue} to ${newValue}.`;
    case "Type changed": return `- **Changed type** for ${field} from ${oldValue} to ${newValue}.`;
  }
}

function filePaths(label: "Origin" | "Target", paths: string[]): string[] {
  if (paths.length > 1) return [`- **${label} files**`, ...paths.map((path) => `  - ${vaultLink(path)}`)];
  return [`- **${label} file** ${paths[0] ? vaultLink(paths[0]) : "No file"}`];
}

function vaultLink(path: string): string {
  return /[\r\n#^|\[\]<>]/.test(path) ? inlineCode(path) : `[[${path}|${path}]]`;
}

function heading(value: string): string {
  return escapeMarkdown(value.replace(/[\r\n]+/g, " "));
}
