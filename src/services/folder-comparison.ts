import { topicFlowEdges } from "../graph/topic-flow";
import type { ArchitectureComponent, ArchitectureGraph } from "../model/types";
import { asString, firstDefined, stringList } from "../utils/objects";
import { isSecretKey } from "../security/redaction";
import type { FolderAnalysis } from "./architecture-engine";

export const FOLDER_TECHNOLOGIES = {
  "mongo-sinks": "MongoDB sink connectors",
  "kafka-topics": "Kafka topics",
  "kafka-connectors": "All Kafka Connect connectors"
} as const;

export type FolderTechnology = keyof typeof FOLDER_TECHNOLOGIES;

export interface FolderRow {
  component: ArchitectureComponent;
  cells: string[];
  sourcePaths: string[];
}

interface FolderComparison {
  headers: string[];
  rows: FolderRow[];
}

const CONNECTOR_CLASS = ["connector.class", "connectorClass", "class"];

export function folderComponents(graph: ArchitectureGraph, technology: FolderTechnology): ArchitectureComponent[] {
  return graph.components.filter((component) => {
    if (technology === "kafka-topics") {
      return component.type === "kafka-topic"
        && component.evidence.some(({ parser }) => parser === "kafka-topic" || parser === "architecture-descriptor");
    }
    if (component.type !== "kafka-connector") return false;
    if (technology === "kafka-connectors") return true;
    const className = (asString(configValue(component, CONNECTOR_CLASS)) ?? "").toLowerCase();
    return className.includes("sink") && (className.includes("mongo") || component.tags.includes("mongodb-kafka"));
  });
}

export function suggestFolderTechnology(graph: ArchitectureGraph): FolderTechnology {
  if (!folderComponents(graph, "kafka-connectors").length) return "kafka-topics";
  return folderComponents(graph, "mongo-sinks").length ? "mongo-sinks" : "kafka-connectors";
}

export function compareFolder(analysis: FolderAnalysis, technology: FolderTechnology): FolderComparison {
  const components = folderComponents(analysis.inventory, technology);
  const related = new Map(analysis.context.components.map((component) => [component.id, component]));
  const common = ["Name", "Environment", "Kafka cluster"];
  const isTopic = technology === "kafka-topics";
  const topicIds = new Set(components.map(({ id }) => id));
  const producers = new Map<string, Set<string>>();
  const consumers = new Map<string, Set<string>>();
  if (isTopic) {
    for (const edge of topicFlowEdges(analysis.context, topicIds)) {
      if (edge.type === "CONSUMES") addName(consumers, edge.from, related.get(edge.to)?.label);
      if (["PRODUCES", "TRANSFORMS", "ROUTES_ERRORS_TO"].includes(edge.type)) addName(producers, edge.to, related.get(edge.from)?.label);
    }
  }

  return {
    headers: [...common, ...(isTopic
      ? ["Partitions", "Replication factor", "Cleanup policy", "Retention (ms)", "Min ISR", "Producers", "Consumers"]
      : ["Connector class", "Input topics", ...(technology === "mongo-sinks" ? ["MongoDB namespace", "Max batch size"] : []),
        "Tasks max", "Error tolerance", "Dead-letter topic"])],
    rows: components.map((component) => ({
      component,
      cells: [component.name, component.environment, related.get(component.kafkaClusterId ?? "")?.name ?? "—",
        ...(isTopic ? [
          formatted(component, ["partitions", "topic.partitions"]),
          formatted(component, ["replication.factor", "replicas", "replicationFactor"]),
          formatted(component, ["cleanup.policy"]),
          formatted(component, ["retention.ms"]),
          formatted(component, ["min.insync.replicas"]),
          [...(producers.get(component.id) ?? [])].sort().join(", ") || "—",
          [...(consumers.get(component.id) ?? [])].sort().join(", ") || "—"
        ] : [
          formatted(component, CONNECTOR_CLASS),
          [...new Set(["topics", "kafka.topic", "source.topic", "input.topics"].flatMap((key) => stringList(component.properties[key]?.value)))].join(", ")
            || asString(configValue(component, ["topics.regex", "topic.regex"])) || "—",
          ...(technology === "mongo-sinks" ? [mongoNamespace(component), formatted(component, ["max.batch.size"])] : []),
          formatted(component, ["tasks.max", "tasksMax"]),
          formatted(component, ["errors.tolerance"]),
          formatted(component, ["errors.deadletterqueue.topic.name", "errors.dlq.topic.name", "dlq.topic"])
        ])],
      sourcePaths: [...new Set(component.evidence
        .filter(({ parser }) => !isTopic || parser === "kafka-topic" || parser === "architecture-descriptor")
        .map(({ path }) => path))].sort()
    }))
  };
}

export function comparisonProperties(component: ArchitectureComponent): Array<[string, string]> {
  return Object.entries(component.properties)
    .filter(([key]) => key !== "_conflicts" && !isSecretKey(key) && key !== "connection.uri" && key !== "connection.url")
    .map(([key, { value }]) => [key, typeof value === "string" ? value : JSON.stringify(value) ?? "—"]);
}

function addName(index: Map<string, Set<string>>, id: string, name: string | undefined): void {
  if (!name) return;
  const names = index.get(id) ?? new Set<string>();
  names.add(name);
  index.set(id, names);
}

function configValue(component: ArchitectureComponent, keys: string[]): unknown {
  const properties = Object.fromEntries(keys.map((key) => [key, component.properties[key]?.value]));
  return firstDefined(properties, keys);
}

function formatted(component: ArchitectureComponent, keys: string[]): string {
  const value = configValue(component, keys);
  return asString(value) ?? (Array.isArray(value) ? stringList(value).join(", ") || "—" : "—");
}

function mongoNamespace(component: ArchitectureComponent): string {
  const database = asString(configValue(component, ["database", "database.name", "mongodb.database"]));
  const collection = asString(configValue(component, ["collection", "collection.name", "mongodb.collection"]));
  return [database, collection].filter(Boolean).join(".") || "—";
}
