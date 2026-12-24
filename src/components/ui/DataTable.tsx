import type { ColumnDef } from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";

// Type-only marker preserving the public ColumnDef<LedgerTableFeatures, TData, any> contract.
// Parcel 2 (Plasmo 0.90.5) drops @tanstack/table-core@9.3.7 feature objects under `sideEffects: false`,
// so runtime sorting/filtering runs deterministically here with zero undefined feature dereferences.
export type LedgerTableFeatures = Record<string, never>;

export interface DataTableFilterOption {
  value: string;
  label: string;
}

type SortDir = "asc" | "desc" | false;

interface CompatColumn<TData extends object> {
  id: string;
  header: unknown;
  canSort: boolean;
  accessorKey?: string;
  accessorFn?: (row: TData, index: number) => unknown;
  cell?: unknown;
}

function resolveColumnId<TData extends object>(col: ColumnDef<LedgerTableFeatures, TData, any>, idx: number): string {
  const record = col as unknown as Record<string, unknown>;
  if (typeof record.id === "string" && record.id) return record.id;
  if (typeof record.accessorKey === "string" && record.accessorKey) return record.accessorKey;
  return `col_${idx}`;
}

function readCellValue<TData extends object>(col: CompatColumn<TData>, row: TData, index: number): unknown {
  if (typeof col.accessorFn === "function") return col.accessorFn(row, index);
  if (col.accessorKey) return (row as Record<string, unknown>)[col.accessorKey];
  return undefined;
}

function compareValues(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return 1;
  if (b === null || b === undefined) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}

function renderSlot(slot: unknown, context: unknown): ReactNode {
  if (typeof slot === "function") return (slot as (ctx: unknown) => ReactNode)(context);
  return (slot as ReactNode) ?? null;
}

export function DataTable<TData extends object>({
  data,
  columns,
  searchPlaceholder,
  searchValue,
  onSearchChange,
  filterOptions,
  filterGroupLabel,
  activeFilter,
  onFilterChange,
  loading = false,
  errorText,
  retryLabel,
  onRetry,
  emptyText,
  filterEmptyText,
  clearFiltersLabel,
  onClearFilters,
  loadingText,
  caption,
  toolbarExtra,
}: {
  data: TData[];
  columns: ColumnDef<LedgerTableFeatures, TData, any>[];
  searchPlaceholder: string;
  searchValue: string;
  onSearchChange: (next: string) => void;
  filterOptions?: DataTableFilterOption[];
  filterGroupLabel?: string;
  activeFilter?: string;
  onFilterChange?: (next: string) => void;
  loading?: boolean;
  errorText?: string;
  retryLabel?: string;
  onRetry?: () => void;
  emptyText: string;
  filterEmptyText: string;
  clearFiltersLabel: string;
  onClearFilters: () => void;
  loadingText: string;
  caption?: string;
  toolbarExtra?: ReactNode;
}) {
  const [sortState, setSortState] = useState<{ id: string; desc: boolean } | null>(null);

  const normalizedColumns = useMemo<CompatColumn<TData>[]>(
    () =>
      columns.map((col, idx) => {
        const record = col as unknown as Record<string, unknown>;
        return {
          id: resolveColumnId(col, idx),
          header: record.header,
          canSort: record.enableSorting !== false && Boolean(record.accessorKey || record.accessorFn),
          accessorKey: typeof record.accessorKey === "string" ? record.accessorKey : undefined,
          accessorFn:
            typeof record.accessorFn === "function"
              ? (record.accessorFn as (row: TData, index: number) => unknown)
              : undefined,
          cell: record.cell,
        };
      }),
    [columns],
  );

  const rows = useMemo(() => {
    const query = searchValue.trim().toLowerCase();
    const filtered = data
      .map((original, index) => {
        const record = original as Record<string, unknown>;
        const id =
          typeof record.rowId === "string" ? record.rowId : typeof record.id === "string" ? record.id : String(index);
        return { id, original, index };
      })
      .filter((entry) => {
        if (!query) return true;
        const text = normalizedColumns
          .map((col) => {
            const val = readCellValue(col, entry.original, entry.index);
            return val === null || val === undefined ? "" : String(val);
          })
          .join(" ")
          .toLowerCase();
        return text.includes(query);
      });

    if (!sortState) return filtered;
    const sortCol = normalizedColumns.find((col) => col.id === sortState.id);
    if (!sortCol) return filtered;
    const dir = sortState.desc ? -1 : 1;
    return filtered.toSorted(
      (a, b) =>
        compareValues(readCellValue(sortCol, a.original, a.index), readCellValue(sortCol, b.original, b.index)) * dir,
    );
  }, [data, normalizedColumns, searchValue, sortState]);

  const hasActiveFilter = Boolean(searchValue.trim()) || Boolean(activeFilter && activeFilter !== "all");

  const getSortDir = (colId: string): SortDir => {
    if (!sortState || sortState.id !== colId) return false;
    return sortState.desc ? "desc" : "asc";
  };

  const toggleSort = (colId: string) => {
    setSortState((prev) => {
      if (!prev || prev.id !== colId) return { id: colId, desc: false };
      if (!prev.desc) return { id: colId, desc: true };
      return null;
    });
  };

  return (
    <div className="pp-dt-wrap" data-ledger-table>
      <div className="pp-dt-toolbar">
        <input
          type="search"
          className="pp-dt-search"
          data-field="ledger-search"
          aria-label={searchPlaceholder}
          placeholder={searchPlaceholder}
          value={searchValue}
          onChange={(event) => onSearchChange(event.target.value)}
        />
        {filterOptions && onFilterChange && (
          <fieldset className="pp-dt-filters" aria-label={filterGroupLabel || caption || searchPlaceholder}>
            {filterOptions.map((option) => (
              <button
                key={option.value}
                type="button"
                data-variant="secondary"
                aria-pressed={activeFilter === option.value}
                onClick={() => onFilterChange(option.value)}>
                {option.label}
              </button>
            ))}
          </fieldset>
        )}
        {toolbarExtra}
      </div>

      {loading ? (
        <div className="pp-dt-state" data-ledger-state="loading">
          <p>{loadingText}</p>
        </div>
      ) : errorText ? (
        <div className="pp-dt-state" role="alert" data-ledger-state="error">
          <p>{errorText}</p>
          {retryLabel && onRetry && (
            <button type="button" data-action="ledger-retry" onClick={onRetry}>
              {retryLabel}
            </button>
          )}
        </div>
      ) : data.length === 0 && !hasActiveFilter ? (
        <div className="pp-dt-state" data-ledger-state="empty">
          <p>{emptyText}</p>
        </div>
      ) : rows.length === 0 ? (
        <div className="pp-dt-state" data-ledger-state="filter-empty">
          <p>{filterEmptyText}</p>
          <button type="button" data-action="ledger-clear-filters" onClick={onClearFilters}>
            {clearFiltersLabel}
          </button>
        </div>
      ) : (
        <section
          className="pp-dt-scroll"
          aria-label={caption || searchPlaceholder}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: horizontal scroll container must be keyboard-scrollable.
          tabIndex={0}
          data-ledger-state="populated">
          <table className="pp-dt-table">
            {caption && <caption className="sr-only">{caption}</caption>}
            <thead>
              <tr>
                {normalizedColumns.map((col) => {
                  const sorted = getSortDir(col.id);
                  const ariaSort = sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : "none";
                  return (
                    <th key={col.id} scope="col" aria-sort={col.canSort ? ariaSort : undefined}>
                      {col.canSort ? (
                        <button
                          type="button"
                          data-variant="secondary"
                          className="pp-dt-sort-btn"
                          onClick={() => toggleSort(col.id)}>
                          <span>{renderSlot(col.header, { column: col })}</span>
                          {sorted === "asc" ? (
                            <ArrowUp size={13} aria-hidden="true" />
                          ) : sorted === "desc" ? (
                            <ArrowDown size={13} aria-hidden="true" />
                          ) : (
                            <ArrowUpDown size={13} aria-hidden="true" />
                          )}
                        </button>
                      ) : (
                        renderSlot(col.header, { column: col })
                      )}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  {normalizedColumns.map((col) => {
                    const value = readCellValue(col, row.original, row.index);
                    return (
                      <td key={`${row.id}:${col.id}`}>
                        {col.cell
                          ? renderSlot(col.cell, {
                              row: { id: row.id, original: row.original, index: row.index },
                              column: col,
                              getValue: () => value,
                            })
                          : value === null || value === undefined
                            ? null
                            : String(value)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}
