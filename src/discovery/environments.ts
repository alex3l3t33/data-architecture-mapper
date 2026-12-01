import { normalizePath } from "obsidian";
import type { ProjectConfig } from "../model/types";
import { subprojectForPath } from "./subprojects";

interface EnvironmentMatch {
  name: string;
  folder: string;
  subprojectFolder?: string;
}

export function matchEnvironment(project: ProjectConfig, path: string): EnvironmentMatch | undefined {
  const match = (root: string): EnvironmentMatch | undefined => {
    let best: EnvironmentMatch | undefined;
    for (const rule of project.environments) {
      for (const prefix of rule.folderPrefixes) {
        const folder = normalizePath([root, prefix].filter(Boolean).join("/")).replace(/\/$/, "");
        if ((!best || folder.length > best.folder.length) && (path === folder || path.startsWith(`${folder}/`))) {
          best = { name: rule.name, folder };
        }
      }
    }
    return best;
  };
  const parent = match(project.rootFolder);
  if (parent) return parent;
  const subproject = subprojectForPath(project, path);
  if (!subproject) return undefined;
  const local = match([project.rootFolder, subproject.folder].filter(Boolean).join("/"));
  return local && { ...local, subprojectFolder: subproject.folder };
}

export function environmentForPath(project: ProjectConfig, path: string): string | undefined {
  return matchEnvironment(project, path)?.name;
}

export function environmentFromAncestors(project: ProjectConfig, path: string): string | undefined {
  const segments = path.split("/").slice(0, -1);
  while (segments.length) {
    segments.pop();
    const environment = environmentForPath({ ...project, rootFolder: segments.join("/"), subprojects: [] }, path);
    if (environment !== undefined) return environment;
  }
  return undefined;
}
