import { FOLDER_TECHNOLOGIES, type FolderRow, type FolderTechnology } from "../services/folder-comparison";
import { escapeMarkdown, sourceLink, table } from "./markdown";
import type { ScopedMermaidDiagram } from "./mermaid";

export function folderReport(
  folder: string,
  contextFolder: string,
  technology: FolderTechnology,
  headers: string[],
  rows: FolderRow[],
  diagrams: ScopedMermaidDiagram[]
): string {
  return [
    `# ${FOLDER_TECHNOLOGIES[technology]}`,
    "",
    `**Folder** ${escapeMarkdown(folder || "Entire vault")}`,
    "",
    `**Relationship context** ${escapeMarkdown(contextFolder || "Entire vault")}`,
    "",
    "## Characteristics",
    "",
    table([...headers, "Sources"], rows.map((row) => [
      ...row.cells.map(escapeMarkdown), row.sourcePaths.map(sourceLink).join("<br>")
    ])),
    "",
    "## Mermaid",
    "",
    ...diagrams.flatMap(({ environment, mermaid }) => [
      `### ${escapeMarkdown(environment.replace(/[\r\n]+/g, " "))}`,
      "",
      "```mermaid",
      mermaid,
      "```",
      ""
    ])
  ].join("\n");
}
