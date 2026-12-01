import { setIcon } from "obsidian";

export function environmentTone(environment: string): string {
  switch (environment.toLowerCase()) {
    case "dev":
    case "development": return "dam-tone-blue";
    case "stage":
    case "staging": return "dam-tone-amber";
    case "prod":
    case "production": return "dam-tone-teal";
    default: return "";
  }
}

export function action(container: HTMLElement, label: string, icon: string, cls = ""): HTMLButtonElement {
  const button = container.createEl("button", { cls: `dam-action ${cls}`, attr: { type: "button", "aria-label": label, title: label } });
  setIcon(button.createSpan({ cls: "dam-button-icon" }), icon);
  button.createSpan({ cls: "dam-button-label", text: label });
  return button;
}

export interface RichTableCell {
  text: string;
  render(cell: HTMLTableCellElement): void;
}

export function renderTable(
  container: HTMLElement,
  headers: string[],
  rows: Array<{ id: string; cells: Array<string | RichTableCell>; cls?: string }>,
  onClick?: (id: string) => void
): void {
  if (!rows.length) {
    const empty = container.createDiv({ cls: "dam-table-empty" });
    setIcon(empty.createSpan(), "search");
    empty.createEl("p", { text: "No matching records." });
    return;
  }
  const wrapper = container.createDiv({ cls: "dam-table-wrapper" });
  const table = wrapper.createEl("table", { cls: "dam-table" });
  const header = table.createEl("thead").createEl("tr");
  const body = table.createEl("tbody");
  let sorting = { column: -1, asc: true };
  const sortText = (value: string | RichTableCell | undefined): string => typeof value === "string" ? value : value?.text ?? "";
  const draw = (): void => {
    body.empty();
    const sorted = sorting.column < 0 ? rows : [...rows].sort((a, b) =>
      sortText(a.cells[sorting.column]).localeCompare(sortText(b.cells[sorting.column]), undefined, { numeric: true }) * (sorting.asc ? 1 : -1)
    );
    for (const row of sorted) {
      const tr = body.createEl("tr", { cls: row.cls ?? "" });
      if (onClick) {
        tr.addClass("is-clickable");
        tr.dataset.component = row.id;
        tr.onclick = () => onClick(row.id);
      }
      row.cells.forEach((value, index) => {
        const cell = tr.createEl("td", { attr: { "data-label": headers[index] ?? "" } });
        if (typeof value !== "string") value.render(cell);
        else if (onClick && index === 0) cell.createEl("button", { text: value, cls: "dam-table-link" });
        else if (headers[index] === "Environment") cell.createSpan({ text: value, cls: `dam-badge dam-environment-badge ${environmentTone(value)}` });
        else cell.setText(value);
      });
    }
  };
  const headingCells = headers.map((value, column) => {
    const cell = header.createEl("th", { attr: { scope: "col" } });
    const button = action(cell, value, "chevrons-up-down", "dam-sort");
    button.onclick = () => {
      sorting = { column, asc: sorting.column !== column || !sorting.asc };
      headingCells.forEach((other) => other.removeAttribute("aria-sort"));
      cell.setAttr("aria-sort", sorting.asc ? "ascending" : "descending");
      draw();
    };
    return cell;
  });
  draw();
}
