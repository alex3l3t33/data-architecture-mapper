import { FuzzySuggestModal, Modal, Notice, TFolder, setIcon, type App } from "obsidian";
import { isInside } from "../discovery/glob";
import type { ProjectConfig } from "../model/types";
import { folderReport } from "../output/folder-report";
import { MermaidGenerator } from "../output/mermaid";
import type { ArchitectureEngine, FolderAnalysis } from "../services/architecture-engine";
import {
  FOLDER_TECHNOLOGIES, compareFolder, comparisonProperties, folderComponents, suggestFolderTechnology,
  type FolderRow, type FolderTechnology
} from "../services/folder-comparison";
import { action, renderTable } from "./dashboard-elements";
import { MermaidModal } from "./mermaid-modal";

export class FolderAnalysisModal extends Modal {
  private request = 0;
  private readonly folder: string;
  private readonly projectContext?: string;
  private readonly broaderContext?: string;
  private readonly mermaid = new MermaidGenerator();

  constructor(
    app: App,
    folder: TFolder,
    private readonly project: ProjectConfig,
    private readonly engine: ArchitectureEngine,
    private readonly openSource: (path: string) => Promise<void>,
    private readonly preferredTechnology?: FolderTechnology
  ) {
    super(app);
    this.folder = vaultPath(folder.path);
    const root = vaultPath(project.rootFolder);
    if (root && root !== this.folder && isInside(this.folder, root)) this.projectContext = root;
    this.broaderContext = this.projectContext ?? (folder.parent ? vaultPath(folder.parent.path) : undefined);
  }

  onOpen(): void {
    this.modalEl.addClass("dam-wide-modal", "dam-folder-analysis");
    this.contentEl.addClass("dam-folder-review");
    this.setTitle("Folder analysis");
    this.contentEl.createEl("p", { cls: "dam-folder-path", text: this.folder || "Entire vault" });
    const controls = this.contentEl.createDiv({ cls: "dam-filters dam-folder-controls" });
    const contextField = controls.createEl("label");
    contextField.createSpan({ text: "Relationship context" });
    const context = contextField.createEl("select");
    context.createEl("option", { value: this.folder, text: "Selected folder" });
    if (this.broaderContext !== undefined && this.broaderContext !== this.folder) {
      const area = this.broaderContext || "Entire vault";
      context.createEl("option", { value: this.broaderContext, text: this.projectContext ? `Project · ${area}` : `Parent · ${area}` });
    }
    context.value = this.projectContext ?? this.folder;
    const refresh = action(controls, "Rescan", "refresh-cw");
    const result = this.contentEl.createDiv();
    let technology = this.preferredTechnology;
    const load = async (): Promise<void> => {
      const request = ++this.request;
      const scope = context.value;
      refresh.disabled = true;
      result.empty();
      result.createEl("p", { text: "Scanning configuration files…", attr: { role: "status" } });
      try {
        const analysis = await this.engine.scanFolder(this.project, this.folder, scope);
        if (request !== this.request) return;
        result.empty();
        this.renderComparison(result, analysis, scope, technology, (value) => { technology = value; });
      } catch {
        if (request !== this.request) return;
        result.empty();
        result.createEl("p", { text: "The folder could not be scanned. Use Rescan to try again.", attr: { role: "alert" } });
      } finally {
        if (request === this.request) refresh.disabled = false;
      }
    };
    refresh.onclick = () => void load();
    context.onchange = () => void load();
    void load();
  }

  onClose(): void {
    this.request++;
    this.contentEl.empty();
  }

  private renderComparison(
    result: HTMLElement,
    analysis: FolderAnalysis,
    context: string,
    selected: FolderTechnology | undefined,
    remember: (technology: FolderTechnology) => void
  ): void {
    const suggested = suggestFolderTechnology(analysis.inventory);
    const tools = result.createDiv({ cls: "dam-filters dam-folder-controls" });
    const field = tools.createEl("label");
    field.createSpan({ text: "Technology" });
    const technologyPicker = field.createEl("select");
    const detected = new Map((Object.keys(FOLDER_TECHNOLOGIES) as FolderTechnology[]).map((technology) =>
      [technology, folderComponents(analysis.inventory, technology).length]
    ));
    for (const [technology, count] of detected) {
      const recommendation = technology === suggested && count ? " · suggested" : "";
      technologyPicker.createEl("option", { value: technology, text: `${FOLDER_TECHNOLOGIES[technology]} (${count})${recommendation}` });
    }
    technologyPicker.value = selected ?? suggested;
    const workspace = result.createDiv();
    const update = (): void => {
      workspace.empty();
      this.renderTechnology(workspace, analysis, context, technologyPicker.value as FolderTechnology);
    };
    technologyPicker.onchange = () => {
      remember(technologyPicker.value as FolderTechnology);
      update();
    };
    update();

    const paths = [...new Set(analysis.context.diagnostics
      .filter(({ severity }) => severity !== "info").map(({ path }) => path))];
    if (paths.length) {
      const details = result.createEl("details", { cls: "dam-disclosure" });
      details.createEl("summary", { text: `Scan diagnostics (${paths.length} source files)` });
      for (const path of paths) {
        const button = action(details, path, "file-text", "dam-source-link");
        button.onclick = () => void this.openSource(path);
      }
    }
  }

  private renderTechnology(container: HTMLElement, analysis: FolderAnalysis, context: string, technology: FolderTechnology): void {
    const { headers, rows } = compareFolder(analysis, technology);
    if (!rows.length) {
      container.createEl("p", { text: `This folder has no definitions for ${FOLDER_TECHNOLOGIES[technology]}.` });
      return;
    }
    const toolbar = container.createDiv({ cls: "dam-filters dam-folder-controls" });
    const environment = toolbar.createEl("select", { attr: { "aria-label": "Filter by environment" } });
    environment.createEl("option", { value: "", text: "All environments" });
    for (const name of [...new Set(rows.map(({ component }) => component.environment))].sort()) {
      environment.createEl("option", { value: name, text: name });
    }
    const search = toolbar.createEl("input", { type: "search", placeholder: "Search characteristics…", attr: { "aria-label": "Search characteristics" } });
    const diagram = action(toolbar, "View Mermaid", "workflow", "dam-primary");
    const save = action(toolbar, "Save as note", "file-text");
    const status = container.createDiv({ cls: "dam-folder-path", attr: { role: "status" } });
    const table = container.createDiv();
    const detail = container.createDiv();
    const order = this.project.environments.map(({ name }) => name);
    const isTopic = technology === "kafka-topics";
    let saving = false;
    const currentRows = (): FolderRow[] => {
      const query = search.value.trim().toLowerCase();
      return rows.filter(({ component, cells }) =>
        (!environment.value || component.environment === environment.value)
          && (!query || cells.some((cell) => cell.toLowerCase().includes(query)))
      );
    };
    const diagrams = (visible: FolderRow[], direction: "LR" | "TB" = "LR") => {
      const ids = new Set(visible.map(({ component }) => component.id));
      return isTopic ? this.mermaid.generateTopicDiagrams(analysis.context, ids, direction, order)
        : this.mermaid.generateConnectorDiagrams(analysis.context, ids, direction, order)
          .map(({ connectorCount, ...entry }) => ({ ...entry, count: connectorCount }));
    };
    const update = (): void => {
      table.empty();
      detail.empty();
      const visible = currentRows();
      status.setText(`${visible.length} of ${rows.length} records`);
      diagram.disabled = visible.length === 0;
      save.disabled = saving || diagram.disabled;
      const byId = new Map(visible.map((row) => [row.component.id, row]));
      renderTable(table, headers, visible.map(({ component, cells }) => ({ id: component.id, cells })), (id) => {
        const row = byId.get(id);
        if (row) this.renderDetails(detail, row);
        for (const element of table.querySelectorAll<HTMLElement>("tr[data-component]")) {
          element.toggleClass("is-selected", element.dataset.component === id);
        }
      });
    };
    environment.onchange = search.oninput = update;
    diagram.onclick = () => {
      const visible = currentRows();
      new MermaidModal(this.app, this.folder || "Entire vault", (direction) => diagrams(visible, direction),
        environment.value || undefined, isTopic ? "Topic" : "Connector").open();
    };
    save.onclick = async () => {
      if (saving) return;
      saving = save.disabled = true;
      const request = this.request;
      try {
        const visible = currentRows();
        const content = folderReport(this.folder, context, technology, headers, visible, diagrams(visible));
        const source = this.folder.split("/").pop()?.replace(/[^\p{L}\p{N} _.-]/gu, "-").slice(0, 60) || "Entire vault";
        const file = await this.engine.saveFolderReport(this.project, `${source} - ${FOLDER_TECHNOLOGIES[technology]}`, content);
        new Notice(`Saved ${file.basename}.`);
        if (request === this.request && save.isConnected) {
          this.close();
          await this.app.workspace.getLeaf("tab").openFile(file);
        }
      } catch {
        new Notice("The folder analysis note could not be saved or opened.");
      } finally {
        saving = false;
        save.disabled = currentRows().length === 0;
      }
    };
    update();
  }

  private renderDetails(container: HTMLElement, { component, sourcePaths }: FolderRow): void {
    container.empty();
    const section = container.createDiv({ cls: "dam-panel dam-folder-detail" });
    section.createEl("h3", { text: component.name });
    if (component.properties._conflicts) {
      section.createEl("p", { text: "Source files contain different values for this record." });
    }
    for (const path of sourcePaths) {
      const button = action(section, path, "file-text", "dam-source-link");
      button.onclick = () => void this.openSource(path);
    }
    const config = section.createEl("dl", { cls: "dam-properties" });
    for (const [key, value] of comparisonProperties(component)) {
      config.createEl("dt", { text: key });
      config.createEl("dd", { text: value });
    }
    section.scrollIntoView({ block: "nearest" });
  }
}

export class VaultFolderPicker extends FuzzySuggestModal<TFolder> {
  constructor(app: App, private readonly onPick: (folder: TFolder) => void, private readonly root?: string) {
    super(app);
    this.setPlaceholder(root !== undefined ? "Choose a folder within this project" : "Choose a vault folder");
  }

  getItems(): TFolder[] {
    const path = vaultPath(this.root ?? "");
    const root = path ? this.app.vault.getFolderByPath(path) : this.app.vault.getRoot();
    if (!root) return [];
    const folders = [root];
    for (const folder of folders) {
      for (const child of folder.children) {
        if (child instanceof TFolder && !isInside(child.path, this.app.vault.configDir)) folders.push(child);
      }
    }
    return folders.sort((a, b) => a.path.localeCompare(b.path));
  }

  getItemText(folder: TFolder): string {
    return folder.path === "/" ? "Entire vault" : folder.path;
  }

  onChooseItem(folder: TFolder): void {
    this.onPick(folder);
  }
}

function vaultPath(path: string): string {
  return path.replace(/^\/+|\/+$/g, "");
}
