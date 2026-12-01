import { describe, expect, it } from "vitest";
import { jsonInspectionReport } from "../src/output/json-report";
import { inspectJson, jsonEntryDetails } from "../src/parsing/json-inspector";

describe("JSON inspection", () => {
  it("extracts every field and item in root and nested arrays", () => {
    const inspection = inspectJson('[{"topics":["orders",{"partitions":6}],"empty":[]},[true,null],{}]');
    expect(inspection.status).toBe("valid");
    if (inspection.status !== "valid") return;

    expect(inspection.shape).toBe("Mixed JSON array (object, array)");
    expect(inspection.entries.map(({ path, type }) => [path, type])).toEqual([
      ["$", "array"],
      ["$[0]", "object"],
      ["$[0].topics", "array"],
      ["$[0].topics[0]", "string"],
      ["$[0].topics[1]", "object"],
      ["$[0].topics[1].partitions", "number"],
      ["$[0].empty", "array"],
      ["$[1]", "array"],
      ["$[1][0]", "boolean"],
      ["$[1][1]", "null"],
      ["$[2]", "object"]
    ]);
    const arrays = inspection.entries.filter(({ type }) => type === "array");
    expect(arrays.map(jsonEntryDetails)).toEqual([
      "3 items (object, array)", "2 items (string, object)", "0 items", "2 items (boolean, null)"
    ]);
  });

  it("quotes field names and escapes JSON Pointers without losing keys", () => {
    const inspection = inspectJson('{"a.b/~": {"": {"0": [{"a\\n\\\"b": 1}]}}}');
    expect(inspection.status).toBe("valid");
    if (inspection.status !== "valid") return;

    expect(inspection.entries[1]).toMatchObject({ path: '$["a.b/~"]', pointer: "/a.b~1~0" });
    expect(inspection.entries[3]).toMatchObject({ path: '$["a.b/~"][""]["0"]', pointer: "/a.b~1~0//0" });
    expect(inspection.entries.at(-1)).toMatchObject({
      path: '$["a.b/~"][""]["0"][0]["a\\n\\\"b"]',
      pointer: '/a.b~1~0//0/0/a\n"b'
    });
  });

  it("preserves duplicate fields and reports the repeated key location", () => {
    const inspection = inspectJson('{\r\n  "dup": 1,\r\n  "\\u0064up": []\r\n}');
    expect(inspection.status).toBe("valid");
    if (inspection.status !== "valid") return;

    expect(inspection.entries.filter(({ path }) => path === "$.dup").map(({ line, type }) => [line, type]))
      .toEqual([[2, "number"], [3, "array"]]);
    expect(inspection.duplicateKeys).toEqual([{ path: "$.dup", line: 3, column: 3 }]);
    expect(jsonInspectionReport(inspection, "duplicate.json")).toContain("## Duplicate keys");
  });

  it.each([
    ['{\r\n  "items": [1,]\r\n}', 2, 15, "Expected a JSON value."],
    ['{\n  // comment\n  "value": 1\n}', 2, 3, "JSON does not allow comments."],
    ['{\n  "value" 1\n}', 2, 11, "Expected a colon after the property name."],
    ['[01]', 1, 3, "Expected a comma between entries."],
    ['', 1, 1, "Expected a JSON value."]
  ])("rejects malformed or non-JSON input %#", (input, line, column, message) => {
    const inspection = inspectJson(input);
    expect(inspection).toMatchObject({ status: "invalid", issues: [{ line, column, message }] });
    const report = jsonInspectionReport(inspection, "broken.json");
    expect(report).toContain(`Line ${line}, column ${column}`);
    expect(report).not.toContain("## Field and array paths");
  });

  it("recognizes data architecture formats and omits the original values from reports", () => {
    const inspection = inspectJson(JSON.stringify([
      { name: "sink", config: { "connector.class": "com.mongodb.kafka.connect.MongoSinkConnector", password: "example-secret-value" } },
      { type: "kafka-topic", name: "orders", partitions: 6 }
    ]));
    expect(inspection).toMatchObject({ status: "valid", shape: "JSON array of objects", formats: [
      { name: "Kafka topic definition", count: 1 }, { name: "MongoDB sink connector", count: 1 }
    ] });
    const report = jsonInspectionReport(inspection, "mixed.json");
    expect(report).toContain("$[0].config.password");
    expect(report).toContain("/0/config/password");
    expect(report).not.toContain("example-secret-value");
  });

  it("reports scalar and empty array JSON documents", () => {
    expect(inspectJson("\uFEFFnull")).toMatchObject({ status: "valid", shape: "JSON null", entries: [{ path: "$", pointer: "", type: "null" }] });
    expect(inspectJson("[]")).toMatchObject({ status: "valid", shape: "Empty JSON array", entries: [{ type: "array", childCount: 0 }] });
  });
});
