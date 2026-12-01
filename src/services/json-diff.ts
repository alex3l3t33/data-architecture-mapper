import { inspectJsonStructure, jsonEntryDetails, type JsonEntry } from "../parsing/json-inspector";

export type JsonComparisonMode = "files" | "folders" | "environments";
export type JsonChange = "Added" | "Removed" | "Modified" | "Type changed";
export type JsonFileStatus = "Added" | "Removed" | "Modified" | "Unchanged" | "Skipped";

export interface JsonDiffRow {
  path: string;
  change: JsonChange;
  before?: string;
  after?: string;
}

export interface JsonFileDiff {
  key: string;
  originPaths: string[];
  targetPaths: string[];
  status: JsonFileStatus;
  issues: string[];
  rows: JsonDiffRow[];
}

export interface JsonComparisonSource {
  label: string;
  documents: ReadonlyMap<string, readonly JsonDocumentFile[]>;
  issue?: string;
}

export interface JsonComparison {
  mode: JsonComparisonMode;
  origin: string;
  targets: Array<{
    label: string;
    issues: string[];
    files: JsonFileDiff[];
  }>;
}

type JsonDifferDocument = ReturnType<typeof inspectJsonStructure>;
type JsonDocumentFile = { path: string } & ({ parsed: JsonDifferDocument } | { error: string });

export const comparisonMethod: Record<JsonComparisonMode, string> = {
  files: "Each selected file is compared with the origin file.",
  folders: "Files are paired by their relative paths within the selected folders.",
  environments: "Files are paired by their paths below the configured environment folders. Subproject paths are retained."
};

export const jsonComparisonRules = "Object field order is ignored. Array items are compared by index. Sensitive values are masked.";

export function compareJsonSources(mode: JsonComparisonMode, baseline: JsonComparisonSource, targets: JsonComparisonSource[]): JsonComparison {
  return {
    mode,
    origin: baseline.label,
    targets: targets.map((target) => {
      const issues = [baseline, target].flatMap((source) => source.issue ? [`${source.label}: ${source.issue}`] : []);
      if (issues.length) return { label: target.label, issues, files: [] };
      const keys = [...new Set([...baseline.documents.keys(), ...target.documents.keys()])].sort();
      return {
        label: target.label,
        issues,
        files: keys.map((key) => compareFile(key, baseline.documents.get(key) ?? [], target.documents.get(key) ?? []))
      };
    })
  };
}

function compareFile(key: string, before: readonly JsonDocumentFile[], after: readonly JsonDocumentFile[]): JsonFileDiff {
  const left = readDocument(before);
  const right = readDocument(after);
  const result = {
    key,
    originPaths: before.map(({ path }) => path),
    targetPaths: after.map(({ path }) => path),
    issues: [left.error && `Origin file — ${left.error}`, right.error && `Target file — ${right.error}`].filter((error): error is string => Boolean(error))
  };
  if (result.issues.length) return { ...result, status: "Skipped", rows: [] };

  const leftEntries = left.entries ?? [];
  const rightEntries = right.entries ?? [];
  const rightPaths = new Map(rightEntries.map((entry) => [entry.path, entry]));
  const rows: JsonDiffRow[] = [];
  for (const entry of leftEntries) {
    const target = rightPaths.get(entry.path);
    if (!target) rows.push({ path: entry.path, change: "Removed", before: describeEntry(entry) });
    else if (target.type !== entry.type || entry.comparisonValue !== target.comparisonValue) {
      rows.push({
        path: entry.path, change: target.type === entry.type ? "Modified" : "Type changed",
        before: describeEntry(entry), after: describeEntry(target)
      });
    }
    rightPaths.delete(entry.path);
  }
  for (const entry of rightPaths.values()) rows.push({ path: entry.path, change: "Added", after: describeEntry(entry) });
  const status = !before.length ? "Added" : !after.length ? "Removed" : rows.length ? "Modified" : "Unchanged";
  return { ...result, status, rows };
}

function describeEntry(entry: JsonEntry): string {
  return entry.value ?? `${entry.type} (${jsonEntryDetails(entry)})`;
}

function readDocument(files: readonly JsonDocumentFile[]): {
  entries?: Extract<JsonDifferDocument, { status: "valid" }>["entries"];
  error?: string;
} {
  if (files.length > 1) return { error: "Multiple files share this relative path. Select specific folders or files to disambiguate." };
  const file = files[0];
  if (!file) return {};
  if ("error" in file) return { error: file.error };
  const parsed = file.parsed;
  if (parsed.status === "too-deep") return { error: "JSON nesting exceeds the inspection limit." };
  if (parsed.status === "invalid") {
    const first = parsed.issues[0];
    return { error: first ? `Invalid JSON at line ${first.line}, column ${first.column}. ${first.message}` : "Invalid JSON." };
  }
  const duplicate = parsed.duplicateKeys[0];
  if (duplicate) return { error: `Duplicate key ${duplicate.path} at line ${duplicate.line}, column ${duplicate.column}.` };
  return { entries: parsed.entries };
}

const fileOrder: Record<JsonFileStatus, number> = { Modified: 0, Added: 1, Removed: 2, Skipped: 3, Unchanged: 4 };

export function orderedJsonFilePairs(files: readonly JsonFileDiff[]): JsonFileDiff[] {
  return [...files].sort((a, b) => fileOrder[a.status] - fileOrder[b.status] || a.key.localeCompare(b.key));
}

export function jsonFileOutcome(file: JsonFileDiff): string {
  switch (file.status) {
    case "Added": return "Entire file added in the target.";
    case "Removed": return "Entire file removed from the target.";
    case "Unchanged": return "No JSON differences.";
    case "Skipped": return "Comparison skipped.";
    case "Modified": return `${file.rows.length} changed ${file.rows.length === 1 ? "path" : "paths"}.`;
  }
}
