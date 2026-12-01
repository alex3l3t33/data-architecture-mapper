import { describe, expect, it } from "vitest";
import { inspectJson, inspectJsonStructure } from "../src/parsing/json-inspector";
import { compareJsonSources } from "../src/services/json-diff";
import { jsonComparisonReport } from "../src/output/json-comparison-report";

function input(label: string, text: string) {
  return { label, documents: new Map([["Selected JSON files", [{ path: label, parsed: inspectJsonStructure(text) }]]]) };
}

describe("JSON diffs", () => {
  it("reports all affected types and preserves the distinction between null and missing", () => {
    const baseline = input("dev.json", '{"settings":{"stable":true,"count":3,"old":null},"routes":[{"name":"old"}],"nullable":null}');
    const target = input("prod.json", '{"routes":[{"name":"new"},{"name":"extra"}],"settings":{"count":"3","stable":true,"new":{}},"nullable":false}');
    const result = compareJsonSources("files", baseline, [target]);
    expect(result.targets[0]?.files[0]?.rows).toEqual([
      { path: "$.settings.count", change: "Type changed", before: "3", after: '"3"' },
      { path: "$.settings.old", change: "Removed", before: "null" },
      { path: "$.routes[0].name", change: "Modified", before: '"old"', after: '"new"' },
      { path: "$.nullable", change: "Type changed", before: "null", after: "false" },
      { path: "$.routes[1]", change: "Added", after: "object (1 field)" },
      { path: "$.routes[1].name", change: "Added", after: '"extra"' },
      { path: "$.settings.new", change: "Added", after: "object (0 fields)" }
    ]);
  });

  it("detects precision beyond JavaScript numbers, ignores equivalent decimals, and compares multiple targets", () => {
    const baseline = input("baseline.json", '{"number":9007199254740992,"equal":1.25,"zero":-0,"list":[2,1]}');
    const changed = input("changed.json", '{"zero":0.0,"equal":125e-2,"number":9007199254740993,"list":[1,2]}');
    const equal = input("same.json", '{"list":[2.0,1e0],"equal":1.25,"zero":0,"number":9007199254740992}');
    const result = compareJsonSources("files", baseline, [changed, equal]);
    expect(result.targets.map(({ label, files }) => [label, files[0]?.status])).toEqual([
      ["changed.json", "Modified"], ["same.json", "Unchanged"]
    ]);
    expect(result.targets[0]?.files[0]?.rows).toEqual([
      { path: "$.number", change: "Modified", before: "9007199254740992", after: "9007199254740993" },
      { path: "$.list[0]", change: "Modified", before: "2", after: "1" },
      { path: "$.list[1]", change: "Modified", before: "1", after: "2" }
    ]);
  });

  it("keeps credential changes visible while masking their values in inspection and diff reports", () => {
    const baseline = input("left.json", '{"credentials":{"nested":["left-value"]},"uri":"mongodb://localuser:left-password@host/a"}');
    const target = input("right.json", '{"credentials":{"nested":["right-value"]},"uri":"mongodb://localuser:right-password@host/a"}');
    const result = compareJsonSources("files", baseline, [target]);
    expect(result.targets[0]?.files[0]?.rows).toMatchObject([
      { path: "$.credentials.nested[0]", change: "Modified", before: "[REDACTED]", after: "[REDACTED]" },
      { path: "$.uri", change: "Modified" }
    ]);
    const report = jsonComparisonReport(result);
    expect(report).toContain("**Origin file** [[left.json|left.json]]");
    expect(report).toContain("**Target file** [[right.json|right.json]]");
    expect(report).not.toMatch(/left-(value|password)|right-(value|password)|localuser/);
    const inspection = inspectJson('{"enabled":true,"limits":[null,12],"password":"raw-password"}');
    expect(inspection).toMatchObject({ status: "valid", entries: [
      { type: "object" }, { path: "$.enabled", value: "true" }, { type: "array" },
      { path: "$.limits[0]", value: "null" }, { path: "$.limits[1]", value: "12" }, { path: "$.password", value: "[REDACTED]" }
    ] });
    expect(JSON.stringify(inspection)).not.toContain("raw-password");
  });

  it("keeps origin and target paths beside the changes for each file", () => {
    const source = (label: string, variants: Record<string, string>) => ({
      label,
      documents: new Map(Object.entries(variants).map(([key, text]) => [
        key, [{ path: `Pipeline/${label}/${key}`, parsed: inspectJsonStructure(text) }]
      ]))
    });
    const origin = source("dev", {
      "connectors/main.json": '{"tasks":3}',
      "connectors/old.json": '{"enabled":true}',
      "topics/same.json": '{"partitions":6}'
    });
    const target = source("prod", {
      "connectors/main.json": '{"tasks":6,"retries":2}',
      "connectors/new.json": '{"enabled":false}',
      "topics/same.json": '{"partitions":6}'
    });
    const report = jsonComparisonReport(compareJsonSources("folders", origin, [target]));
    const begin = report.indexOf("### connectors/main.json");
    const end = report.indexOf("### connectors/new.json");
    expect(begin).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(begin);
    const pair = report.slice(begin, end);
    expect(pair).toMatch(/Origin file.*Pipeline\/dev\/connectors\/main\.json/);
    expect(pair).toMatch(/Target file.*Pipeline\/prod\/connectors\/main\.json/);
    expect(pair).toContain("**Changed** `$.tasks` from `3` to `6`.");
    expect(pair).toContain("**Added** `$.retries` with value `2`.");
    expect(report).toContain("**Origin file** No file");
    expect(report).toContain("**Target file** No file");
    expect(report).toContain("Entire file removed from the target.");
    expect(report).toContain("### Unchanged file pairs");
    expect(report).toContain("Pipeline/prod/topics/same.json");
  });

  it("reports unreadable, invalid, and duplicate-key JSON as skipped", () => {
    const baseline = input("baseline.json", '{"a":1}');
    const malformed = input("malformed.json", '{\n  "a":[],\n}');
    const duplicate = input("duplicate.json", '{"a":1,"a":2}');
    const unreadable = { label: "missing.json", documents: new Map([["Selected JSON files", [{ path: "missing.json", error: "File missing." }]]]) };
    const result = compareJsonSources("files", baseline, [malformed, duplicate, unreadable]);
    expect(result.targets.map(({ files }) => files[0]?.status)).toEqual(["Skipped", "Skipped", "Skipped"]);
    const report = jsonComparisonReport(result);
    expect(report).toContain("line 3, column 1");
    expect(report).toContain("Duplicate key $.a");
    expect(report).toContain("File missing.");
  });
});
