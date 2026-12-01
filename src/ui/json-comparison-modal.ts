import { Modal, Notice, type App, type TFile } from "obsidian";
import type { ProjectConfig } from "../model/types";
import { jsonComparisonReport } from "../output/json-comparison-report";
import type { JsonComparisonService } from "../services/json-comparison";
import { comparisonMethod, jsonComparisonRules, jsonFileOutcome, orderedJsonFilePairs, type JsonChange, type JsonComparison, type JsonComparisonMode, type JsonFileDiff } from "../services/json-diff";
import { renderTable } from "./dashboard-elements";
import { VaultFolderPicker } from "./folder-analysis-modal";
import { copyJsonText, JsonFilePicker } from "./json-inspector-modal";

const modes: Record<JsonComparisonMode, string> = { files: "JSON files", folders: "Vault folders", environments: "Project environments" };
const changes: JsonChange[] = ["Added", "Removed", "Modified", "Type changed"];
const PAGE_SIZE = 100;

export class JsonComparisonModal extends Modal {
  private request = 0;
  private inputs: string[];
  private baseline?: string;

  constructor(
    app: App,
    private readonly service: JsonComparisonService,
    private readonly project: ProjectConfig | undefined,
    private readonly saveReport: (name: string, report: string) => Promise<TFile>,
    private readonly inspectFile: (path: string) => void,
    private mode: JsonComparisonMode,
    seed?: string[]
  ) {
    super(app);
    this.inputs = seed === undefined ? this.initialInputs() : [...new Set(seed)];
    this.baseline = this.inputs[0];
  }

  onOpen(): void {
    this.modalEl.addClass("dam-wide-modal", "dam-json-comparison");
    this.contentEl.addClass("dam-folder-review");
    this.setTitle("Compare JSON");
    this.render();
  }

  onClose(): void {
    this.request++;
    this.contentEl.empty();
  }

  private initialInputs(): string[] {
    return this.mode === "environments" ? [...new Set(this.project?.environments.map(({ name }) => name) ?? [])] : [];
  }

  private render(): void {
    this.request++;
    this.contentEl.empty();
    const tools = this.contentEl.createDiv({ cls: "dam-filters dam-folder-controls" });
    const kind = tools.createEl("select", { attr: { "aria-label": "Compare by" } });
    for (const [mode, label] of Object.entries(modes)) kind.createEl("option", { value: mode, text: label });
    kind.value = this.mode;
    kind.onchange = () => {
      this.mode = kind.value as JsonComparisonMode;
      this.inputs = this.initialInputs();
      this.baseline = this.inputs[0];
      this.render();
    };
    const add = (path: string): void => {
      if (!path || this.inputs.includes(path)) return;
      this.inputs.push(path);
      this.baseline ??= path;
      this.render();
    };
    if (this.mode === "environments") {
      const available = this.initialInputs().filter((name) => !this.inputs.includes(name));
      if (available.length) {
        const environment = tools.createEl("select", { attr: { "aria-label": "Add environment" } });
        environment.createEl("option", { text: "Add environment…", value: "" });
        for (const name of available) environment.createEl("option", { value: name, text: name });
        environment.onchange = () => add(environment.value);
      }
    } else {
      const pick = tools.createEl("button", { text: this.mode === "files" ? "Add JSON file…" : "Add folder…" });
      pick.onclick = () => {
        if (this.mode === "files") new JsonFilePicker(this.app, (file) => add(file.path)).open();
        else new VaultFolderPicker(this.app, (folder) => add(folder.path)).open();
      };
    }

    const start = tools.createEl("button", { text: "Run comparison", cls: "mod-cta" });
    start.disabled = this.inputs.length < 2;
    this.contentEl.createEl("p", { text: comparisonMethod[this.mode], cls: "dam-folder-path" });
    if (start.disabled) this.contentEl.createEl("p", { text: "Choose at least two sources to compare." });
    if (this.inputs.length) {
      const list = this.contentEl.createDiv({ cls: "dam-json-sources" });
      for (const input of this.inputs) {
        const row = list.createDiv({ cls: "dam-json-source" });
        const baseline = row.createEl("button", {
          text: input === this.baseline ? "Origin" : "Set as origin",
          attr: { "aria-pressed": String(input === this.baseline), "aria-label": `Use ${this.label(input)} as origin` }
        });
        baseline.onclick = () => {
          if (input === this.baseline) return;
          this.baseline = input;
          this.render();
        };
        row.createSpan({ text: this.label(input) });
        row.createEl("button", { text: "Remove", attr: { "aria-label": `Remove ${this.label(input)}` } }).onclick = () => {
          this.inputs = this.inputs.filter((item) => item !== input);
          if (this.baseline === input) this.baseline = this.inputs[0];
          this.render();
        };
      }
    }

    const result = this.contentEl.createDiv();
    start.onclick = async () => {
      if (this.baseline === undefined || start.disabled) return;
      const request = ++this.request;
      start.disabled = true;
      result.empty();
      result.createEl("p", { text: "Reading and comparing JSON…", attr: { role: "status" } });
      try {
        const comparison = await this.service.compare(this.mode,
          [this.baseline, ...this.inputs.filter((input) => input !== this.baseline)], this.project);
        if (request !== this.request) return;
        result.empty();
        this.renderResults(result, comparison);
      } catch {
        if (request !== this.request) return;
        result.empty();
        result.createEl("p", { text: "The comparison could not be completed. Run it again to retry.", attr: { role: "alert" } });
      } finally {
        if (request === this.request) start.disabled = false;
      }
    };
  }

  private renderResults(container: HTMLElement, comparison: JsonComparison): void {
    container.createEl("h3", { text: "Comparison results" });
    const actions = container.createDiv({ cls: "dam-actions" });
    const save = actions.createEl("button", { text: "Save full report" });
    const copy = actions.createEl("button", { text: "Copy full report" });
    copy.onclick = () => void copyJsonText(jsonComparisonReport(comparison), "JSON comparison copied.");
    save.onclick = async () => {
      if (save.disabled) return;
      save.disabled = true;
      const request = this.request;
      let file: TFile;
      try {
        const origin = comparison.origin.replace(/[^\p{L}\p{N} _.-]+/gu, "-").slice(0, 68);
        file = await this.saveReport(`JSON comparison - ${origin}`, jsonComparisonReport(comparison));
      } catch {
        new Notice("The JSON comparison report could not be saved.");
        return;
      } finally {
        if (save.isConnected) save.disabled = false;
      }
      new Notice(`Saved ${file.basename}.`);
      if (request !== this.request) return;
      this.close();
      try {
        await this.app.workspace.getLeaf("tab").openFile(file);
      } catch {
        new Notice(`Open the saved report at ${file.path}.`);
      }
    };

    const targetControl = container.createEl("label", { cls: "dam-json-target" });
    targetControl.createSpan({ text: "Target source" });
    const target = targetControl.createEl("select");
    for (const [index, { label }] of comparison.targets.entries()) target.createEl("option", { value: String(index), text: label });
    targetControl.hidden = comparison.targets.length === 1;
    const detail = container.createDiv();
    container.createEl("p", { text: jsonComparisonRules, cls: "dam-folder-path" });
    const update = () => {
      detail.empty();
      this.renderTarget(detail, comparison.origin, comparison.targets[Number(target.value)]!, comparison.mode);
    };
    target.onchange = update;
    update();
  }

  private renderTarget(container: HTMLElement, origin: string, target: JsonComparison["targets"][number], mode: JsonComparisonMode): void {
    const { files, issues } = target;
    if (mode !== "files" || issues.length) {
      container.createEl("p", { text: `${origin} → ${target.label}`, cls: "dam-json-direction" });
    }
    for (const issue of issues) container.createEl("p", { text: issue });
    if (issues.length) return;
    if (!files.length) {
      container.createEl("p", { text: "No JSON files found in either source." });
      return;
    }

    const pairs = orderedJsonFilePairs(files);
    if (pairs.length === 1) {
      this.renderFilePair(container, pairs[0]!);
      return;
    }
    container.createEl("h4", { text: "File pairs" });
    const pairTable = container.createDiv({ cls: "dam-json-file-pairs" });
    const detail = container.createDiv();
    const byKey = new Map(pairs.map((file) => [file.key, file]));
    const selectPair = (key: string) => {
      const pair = byKey.get(key);
      if (!pair) return;
      detail.empty();
      this.renderFilePair(detail, pair);
      for (const row of pairTable.querySelectorAll<HTMLElement>("tr[data-component]")) {
        row.toggleClass("is-selected", row.dataset.component === key);
      }
    };
    renderTable(pairTable, ["Origin file", "Target file", "Result"], pairs.map((file) => ({
      id: file.key, cells: [
        file.originPaths.join("\n") || "No file", file.targetPaths.join("\n") || "No file",
        file.status === "Modified" ? jsonFileOutcome(file) : file.status
      ]
    })), (key) => {
      selectPair(key);
      detail.scrollIntoView({ block: "nearest" });
    });
    selectPair(pairs[0]!.key);
  }

  private renderFilePair(container: HTMLElement, file: JsonFileDiff): void {
    const paths = container.createDiv({ cls: "dam-json-pair" });
    this.renderPaths(paths, "Origin", file.originPaths);
    this.renderPaths(paths, "Target", file.targetPaths);
    container.createEl("p", { cls: "dam-json-outcome", text: jsonFileOutcome(file) });
    for (const issue of file.issues) container.createEl("p", { text: issue });
    if (!file.rows.length) return;

    const fullFile = file.status === "Added" || file.status === "Removed";
    container.createEl("h4", { text: fullFile ? `${file.status === "Added" ? "Target" : "Origin"} file paths and values` : "Differences" });
    const filters = container.createDiv({ cls: "dam-filters dam-folder-controls" });
    const search = filters.createEl("input", { type: "search", placeholder: "Filter JSON paths…", attr: { "aria-label": "Filter JSON paths" } });
    const change = filters.createEl("select", { attr: { "aria-label": "Change type" } });
    change.hidden = fullFile;
    change.createEl("option", { value: "", text: "All changes" });
    for (const value of changes) change.createEl("option", { value, text: value });
    const previous = filters.createEl("button", { text: "Previous" });
    const next = filters.createEl("button", { text: "Next" });
    const summary = filters.createSpan({ cls: "dam-folder-path", attr: { role: "status" } });
    const table = container.createDiv();
    let page = 0;
    const draw = (): void => {
      const query = search.value.trim().toLowerCase();
      const filtered = file.rows.filter((row) => (!change.value || row.change === change.value)
        && (!query || row.path.toLowerCase().includes(query)));
      const start = page * PAGE_SIZE;
      const shown = filtered.slice(start, start + PAGE_SIZE);
      summary.setText(shown.length ? `${start + 1}–${start + shown.length} of ${filtered.length} paths` : "No matching paths");
      previous.disabled = page === 0;
      next.disabled = start + PAGE_SIZE >= filtered.length;
      table.empty();
      const added = file.status === "Added";
      const headers = fullFile ? ["JSON path", added ? "Target value" : "Origin value"] : ["JSON path", "Change", "Origin value", "Target value"];
      renderTable(table, headers, shown.map((row) => ({
        id: row.path,
        cells: fullFile ? [row.path, (added ? row.after : row.before) ?? "Missing"] : [row.path, {
          text: row.change,
          render: (cell) => cell.createSpan({ cls: row.change === "Added" ? "dam-diff-added" : row.change === "Removed" ? "dam-diff-removed" : "", text: row.change })
        }, row.before ?? "Missing", row.after ?? "Missing"]
      })));
    };
    search.oninput = change.onchange = () => { page = 0; draw(); };
    previous.onclick = () => { page--; draw(); };
    next.onclick = () => { page++; draw(); };
    draw();
  }

  private renderPaths(container: HTMLElement, label: "Origin" | "Target", paths: string[]): void {
    const side = container.createDiv({ cls: "dam-json-pair-side" });
    side.createEl("strong", { text: `${label} file${paths.length > 1 ? "s" : ""}` });
    if (!paths.length) side.createSpan({ text: "No file" });
    for (const path of paths) {
      side.createEl("button", { cls: "dam-json-file-link", text: path,
        attr: { "aria-label": `Inspect ${label.toLowerCase()} file ${path}` }
      }).onclick = () => this.inspectFile(path);
    }
  }

  private label(input: string): string {
    return this.mode === "folders" && input === "/" ? "Entire vault" : input;
  }
}
