import { relationshipId } from "../model/ids";
import type { ArchitectureGraph, ArchitectureRelationship, RelationshipType } from "../model/types";

const TOPIC_FLOW_TYPES = new Set<RelationshipType>(["CONSUMES", "PRODUCES", "REPLICATES_TO", "TRANSFORMS", "ROUTES_ERRORS_TO"]);

export function topicFlowEdges(graph: ArchitectureGraph, topicIds: ReadonlySet<string>): ArchitectureRelationship[] {
  const components = new Map(graph.components.map((component) => [component.id, component]));
  const topicKey = (environment: string, cluster: string | undefined, name: string): string =>
    JSON.stringify([environment, cluster, name]);
  const topics = new Map(graph.components.filter((component) => component.type === "kafka-topic" && topicIds.has(component.id))
    .map((topic) => [topicKey(topic.environment, topic.kafkaClusterId, topic.name), topic.id]));
  const edges = new Map<string, ArchitectureRelationship>();
  for (const edge of graph.relationships) {
    if (edge.metadata.association === true || !TOPIC_FLOW_TYPES.has(edge.type)) continue;
    const target = components.get(edge.to);
    const topic = edge.type === "ROUTES_ERRORS_TO" && target?.type === "dead-letter-queue"
      ? topics.get(topicKey(target.environment, target.kafkaClusterId, target.name))
      : undefined;
    const to = topic ?? edge.to;
    if (!topicIds.has(edge.from) && !topicIds.has(to)) continue;
    const id = relationshipId(edge.from, edge.type, to);
    edges.set(id, id === edge.id ? edge : { ...edge, id, to });
  }
  return [...edges.values()];
}
