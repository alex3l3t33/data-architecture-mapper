import { FuzzySuggestModal, Modal, Notice, TFile, type App } from "obsidian";
import { isInside } from "../discovery/glob";
import { jsonInspectionReport } from "../output/json-report";
import { inspectJson, jsonEntryDetails, type JsonInspection } from "../parsing/json-inspector";

const PAGE_SIZE = 150;
type SaveReport = (name: string, report: string) => Promise<TFile>;

export function isJsonFile(file: unknown): file is TFile {
  return file instanceof TFile && file.extension.toLowerCase() === "json";
}

export class JsonInspectorModal extends Modal {
  private request = 0;
  private pasted = "";

  constructor(
    app: App,
    private readonly saveReport: SaveReport,
    private readonly compare: (file?: TFile) => void,
    private file?: TFile
  ) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClass("dam-wide-modal", "dam-json-inspector");
    this.contentEl.addClass("dam-folder-review");
    this.setTitle("JSON inspector");
    this.render();
  }

  onClose(): void {
    this.request++;
    this.contentEl.empty();
  }

  private render(): void {
    this.request++;
    this.contentEl.empty();
    const controls = this.contentEl.createDiv({ cls: "dam-filters dam-folder-controls" });
    const choose = controls.createEl("button", { text: "Choose JSON file…" });
    choose.onclick = () => new JsonFilePicker(this.app, (file) => {
      this.file = file;
      this.render();
    }).open();
    const file = this.file;
    controls.createEl("button", { text: "Compare JSON…" }).onclick = () => {
      this.close();
      this.compare(file);
    };
    if (file) {
      this.contentEl.createEl("p", { cls: "dam-folder-path", text: file.path });
      const paste = controls.createEl("button", { text: "Use pasted JSON" });
      paste.onclick = () => {
        this.file = undefined;
        this.render();
      };
    } else {
      const field = this.contentEl.createEl("textarea", {
        cls: "dam-json-input", text: this.pasted, attr: { "aria-label": "JSON input", placeholder: "Paste JSON here", spellcheck: "false" }
      });
      field.value = this.pasted;
      field.oninput = () => {
        this.pasted = field.value;
        this.request++;
        result.empty();
      };
      field.focus();
    }
    const validate = controls.createEl("button", { text: file ? "Read again" : "Validate and inspect", cls: "mod-cta" });
    const result = this.contentEl.createDiv();
    const run = async (): Promise<void> => {
      const request = ++this.request;
      validate.disabled = true;
      result.empty();
      result.createEl("p", { text: "Inspecting JSON…", attr: { role: "status" } });
      try {
        const input = file ? await this.app.vault.cachedRead(file) : this.pasted;
        if (request !== this.request) return;
        const inspection = inspectJson(input, file?.path);
        result.empty();
        this.renderResult(result, inspection, file);
      } catch {
        if (request !== this.request) return;
        result.empty();
        result.createEl("p", { text: file ? "The JSON file could not be read or inspected." : "The JSON text could not be inspected.", attr: { role: "alert" } });
      } finally {
        if (validate.isConnected) validate.disabled = false;
      }
    };
    validate.onclick = () => void run();
    if (file) void run();
  }

  private renderResult(result: HTMLElement, inspection: JsonInspection, file: TFile | undefined): void {
    const status = inspection.status === "valid" ? "Valid JSON syntax"
      : inspection.status === "invalid" || !inspection.valid ? "Invalid JSON" : "Valid JSON syntax";
    result.createEl("h3", { text: status });
    const actions = result.createDiv({ cls: "dam-actions" });
    const copy = actions.createEl("button", { text: "Copy report" });
    const save = actions.createEl("button", { text: "Save report" });
    const report = (): string => jsonInspectionReport(inspection, file?.path ?? "Pasted JSON");
    copy.onclick = () => void copyJsonText(report(), "JSON report copied.");
    save.onclick = async () => {
      save.disabled = true;
      const request = this.request;
      let saved: TFile;
      const name = file?.basename.replace(/[^\p{L}\p{N} _.-]/gu, "-").slice(0, 60) || "Pasted JSON";
      try {
        saved = await this.saveReport(`${name} - JSON inspection`, report());
      } catch {
        new Notice("The JSON report could not be saved.");
        return;
      } finally {
        if (save.isConnected) save.disabled = false;
      }
      new Notice(`Saved ${saved.basename}.`);
      if (request !== this.request) return;
      this.close();
      try {
        await this.app.workspace.getLeaf("tab").openFile(saved);
      } catch {
        new Notice(`Open the saved report at ${saved.path}.`);
      }
    };

    if (inspection.status === "too-deep") {
      result.createEl("p", { text: "The nesting depth exceeded the inspection limit." });
      return;
    }
    if (inspection.status === "invalid") {
      const list = result.createEl("ul");
      for (const { line, column, message } of inspection.issues) {
        list.createEl("li", { text: `Line ${line}, column ${column}. ${message}` });
      }
      return;
    }

    result.createEl("p", { text: inspection.shape });
    const detected = inspection.formats.map(({ name, count }) => `${name} (${count})`).join(", ");
    result.createEl("p", { text: detected || "General JSON · no data architecture format detected" });
    if (inspection.duplicateKeys.length) {
      const warnings = result.createEl("details", { cls: "dam-disclosure" });
      warnings.createEl("summary", { text: `Duplicate keys (${inspection.duplicateKeys.length}) · paths may be ambiguous` });
      const list = warnings.createEl("ul");
      for (const { path, line, column } of inspection.duplicateKeys.slice(0, 25)) {
        list.createEl("li", { text: `${path} at line ${line}, column ${column}` });
      }
      if (inspection.duplicateKeys.length > 25) warnings.createEl("p", { text: "The full list is available in the report." });
    }

    const filters = result.createDiv({ cls: "dam-filters dam-folder-controls" });
    const search = filters.createEl("input", { type: "search", placeholder: "Filter paths or types…", attr: { "aria-label": "Filter paths or types" } });
    const notation = filters.createEl("select", { attr: { "aria-label": "Path notation" } });
    notation.createEl("option", { value: "path", text: "JSONPath" });
    notation.createEl("option", { value: "pointer", text: "JSON Pointer" });
    const type = filters.createEl("select", { attr: { "aria-label": "Value type" } });
    type.createEl("option", { value: "", text: "All value types" });
    for (const [value, text] of [["object", "Objects"], ["array", "Arrays"], ["string", "Strings"],
      ["number", "Numbers"], ["boolean", "Booleans"], ["null", "Null values"]]) {
      type.createEl("option", { value, text });
    }
    const copyPaths = filters.createEl("button", { text: "Copy all paths" });
    const pageTools = result.createDiv({ cls: "dam-actions dam-json-page" });
    const previous = pageTools.createEl("button", { text: "Previous" });
    const next = pageTools.createEl("button", { text: "Next" });
    const summary = pageTools.createSpan({ cls: "dam-folder-path", attr: { role: "status" } });
    const table = result.createDiv({ cls: "dam-table-wrapper" }).createEl("table", { cls: "dam-table" });
    const headings = table.createEl("thead").createEl("tr");
    for (const name of ["Path", "Type", "Line", "Value", "Details"]) headings.createEl("th", { text: name, attr: { scope: "col" } });
    const body = table.createEl("tbody");
    let page = 0;

    const draw = (): void => {
      const query = search.value.trim().toLowerCase();
      const pointer = notation.value === "pointer";
      const entries = inspection.entries.filter((entry) => (!type.value || entry.type === type.value)
        && (!query || [entry.path, entry.pointer, entry.type].some((value) => value.toLowerCase().includes(query))));
      const start = page * PAGE_SIZE;
      const shown = entries.slice(start, start + PAGE_SIZE);
      summary.setText(shown.length ? `${start + 1}–${start + shown.length} of ${entries.length} paths` : "No matching paths");
      previous.disabled = page === 0;
      next.disabled = start + PAGE_SIZE >= entries.length;
      body.empty();
      for (const entry of shown) {
        const row = body.createEl("tr");
        row.createEl("td").createEl("code", { text: pointer ? JSON.stringify(entry.pointer) : entry.path });
        row.createEl("td", { text: entry.type });
        row.createEl("td", { text: String(entry.line) });
        row.createEl("td").createEl("code", { text: entry.value ?? "—" });
        row.createEl("td", { text: jsonEntryDetails(entry) });
      }
    };

    search.oninput = type.onchange = notation.onchange = () => {
      page = 0;
      draw();
    };
    previous.onclick = () => {
      page--;
      draw();
    };
    next.onclick = () => {
      page++;
      draw();
    };
    copyPaths.onclick = () => {
      const paths = inspection.entries.map((entry) => notation.value === "pointer" ? entry.pointer : entry.path);
      void copyJsonText(JSON.stringify(paths, null, 2), "All JSON paths copied as an array.");
    };
    draw();
  }
}

export class JsonFilePicker extends FuzzySuggestModal<TFile> {
  constructor(app: App, private readonly onPick: (file: TFile) => void) {
    super(app);
    this.setPlaceholder("Choose a JSON file in the vault");
  }

  getItems(): TFile[] {
    return this.app.vault.getFiles().filter((file) => isJsonFile(file) && !isInside(file.path, this.app.vault.configDir));
  }

  getItemText(file: TFile): string {
    return file.path;
  }

  onChooseItem(file: TFile): void {
    this.onPick(file);
  }
}

export async function copyJsonText(text: string, notice: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    new Notice(notice);
  } catch {
    new Notice("Could not copy to the clipboard. Use Save report to keep the result.");
  }
}
