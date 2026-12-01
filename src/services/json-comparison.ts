import { TFile, type Vault } from "obsidian";
import { matchEnvironment } from "../discovery/environments";
import { FileDiscovery } from "../discovery/file-discovery";
import { isInside } from "../discovery/glob";
import type { ProjectConfig } from "../model/types";
import { inspectJsonStructure } from "../parsing/json-inspector";
import { compareJsonSources, type JsonComparison, type JsonComparisonMode, type JsonComparisonSource } from "./json-diff";

type SourceFiles = Map<string, string[]>;

export class JsonComparisonService {
  private readonly discovery: FileDiscovery;

  constructor(private readonly vault: Vault) {
    this.discovery = new FileDiscovery(vault);
  }

  async compare(mode: JsonComparisonMode, inputs: string[], project?: ProjectConfig): Promise<JsonComparison> {
    const [baseline, ...targets] = inputs;
    if (baseline === undefined || !targets.length) throw new Error("Select at least two JSON sources.");
    const environments = mode === "environments" && project ? this.environmentFiles(project, inputs) : undefined;
    const cache = new Map<string, ReturnType<JsonComparisonService["readFile"]>>();
    const sources: JsonComparisonSource[] = [];
    for (const input of inputs) {
      const root = input === "/" ? "" : input;
      const label = mode === "folders" && !root ? "Entire vault" : input;
      let files: SourceFiles;
      let issue: string | undefined;
      if (mode === "files") {
        files = new Map([["Selected JSON files", [input]]]);
      } else if (mode === "folders") {
        const exists = root ? this.vault.getFolderByPath(root) : this.vault.getRoot();
        if (!exists) issue = "The selected folder is no longer available.";
        files = exists ? this.folderFiles(root) : new Map();
      } else {
        const projectRoot = project?.rootFolder.replace(/^\/+|\/+$/g, "");
        if (!environments || (projectRoot && !this.vault.getFolderByPath(projectRoot))) {
          issue = "The configured project folder is unavailable.";
        }
        files = environments?.get(input) ?? new Map();
      }

      const documents = new Map<string, Awaited<ReturnType<JsonComparisonService["readFile"]>>[]>();
      for (const [key, paths] of files) {
        const parsed = [];
        for (const path of paths) {
          const pending = cache.get(path) ?? this.readFile(path);
          cache.set(path, pending);
          parsed.push(await pending);
        }
        documents.set(key, parsed);
      }
      sources.push({ label, documents, issue });
    }
    return compareJsonSources(mode, sources[0]!, sources.slice(1));
  }

  private folderFiles(root: string): SourceFiles {
    return new Map(this.discovery.discover({
      rootFolder: root,
      documentationFolder: "",
      includedFolders: [],
      excludedFolders: [".git", "node_modules"],
      filePatterns: ["**/*.json"]
    }).map(({ path }) => [root ? path.slice(root.length + 1) : path, [path]]));
  }

  private environmentFiles(project: ProjectConfig, environments: string[]): Map<string, SourceFiles> {
    const output = new Map(environments.map((name): [string, SourceFiles] => [name, new Map()]));
    for (const { path } of this.discovery.discover({ ...project, filePatterns: ["**/*.json"] })) {
      const match = matchEnvironment(project, path);
      const files = match && output.get(match.name);
      if (!files) continue;
      const relativePath = path.slice(match.folder.length + 1);
      const key = [match.subprojectFolder, relativePath].filter(Boolean).join("/");
      const siblings = files.get(key) ?? [];
      siblings.push(path);
      files.set(key, siblings);
    }
    return output;
  }

  private async readFile(path: string) {
    const file = this.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile) || file.extension.toLowerCase() !== "json"
      || (this.vault.configDir && isInside(path, this.vault.configDir))) {
      return { path, error: "The selected JSON file is no longer available." };
    }
    try {
      return { path, parsed: inspectJsonStructure(await this.vault.cachedRead(file)) };
    } catch {
      return { path, error: "The JSON file could not be read or inspected." };
    }
  }
}
