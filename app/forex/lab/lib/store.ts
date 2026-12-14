/**
 * Runs of the Forex test lab in a local database of their own (IndexedDB "fx-lab"): one record per run and one
 * record of result rows per finished dataset — so a run can be continued later and old runs stay viewable.
 * Kept apart from the crypto lab's runs (database "indicators"), which lists every run it finds.
 *
 * A run has the crypto lab's shape (`LabRun`) plus the cost of each pair, so the lab's summaries and result
 * views take it as it is.
 */
import type { LabDatasetState, LabRow, LabRun } from "@/app/klines/lab/lib/store";
import type { FxLabPlan } from "./plan";

export interface FxLabDatasetState extends LabDatasetState {
  /** Cost of one round trip on this pair, in pips — and the engine fee per side (%) it was turned into for this dataset */
  spread?: number;
  fee?: number;
}

export interface FxLabRun extends Omit<LabRun, "plan" | "datasets"> {
  plan: FxLabPlan;
  datasets: FxLabDatasetState[];
  /** Round-trip cost in pips per pair id, as set on the chart page when the run started */
  spreads: Record<string, number>;
}

const DB = "fx-lab";
const RUNS = "runs";
const ROWS = "rows";

let opening: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") return Promise.reject(new Error("เบราว์เซอร์นี้ไม่รองรับฐานข้อมูลในเครื่อง (IndexedDB)"));
  if (!opening) {
    opening = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore(RUNS, { keyPath: "id" });
        req.result.createObjectStore(ROWS, { keyPath: ["runId", "key"] });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error("เปิดฐานข้อมูลในเครื่องไม่ได้"));
    });
    opening.catch(() => { opening = null; });
  }
  return opening;
}

async function tx<T>(stores: string[], mode: IDBTransactionMode, work: (get: (name: string) => IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(stores, mode);
    const req = work((name) => t.objectStore(name));
    t.oncomplete = () => resolve(req ? req.result : undefined);
    t.onerror = t.onabort = () => reject(t.error ?? new Error("บันทึกลงฐานข้อมูลในเครื่องไม่สำเร็จ"));
  });
}

function valid(r: unknown): r is FxLabRun {
  const x = r as FxLabRun | null;
  return !!x && typeof x.id === "string" && Array.isArray(x.datasets) && Array.isArray(x.strategies) && !!x.plan;
}

/** Newest first */
export async function listFxRuns(): Promise<FxLabRun[]> {
  const all = (await tx<FxLabRun[]>([RUNS], "readonly", (s) => s(RUNS).getAll())) ?? [];
  return all.filter(valid).sort((a, b) => b.createdAt - a.createdAt);
}

export async function getFxRun(id: string): Promise<FxLabRun | null> {
  const r = await tx<FxLabRun>([RUNS], "readonly", (s) => s(RUNS).get(id));
  return valid(r) ? r : null;
}

export const putFxRun = (run: FxLabRun) => tx([RUNS], "readwrite", (s) => { s(RUNS).put(run); }).then(() => undefined);

const rowsOf = (runId: string) => IDBKeyRange.bound([runId, ""], [runId, "\uffff"]);

export async function deleteFxRun(id: string): Promise<void> {
  await tx([RUNS, ROWS], "readwrite", (s) => { s(RUNS).delete(id); s(ROWS).delete(rowsOf(id)); });
}

export const putFxRows = (runId: string, key: string, rows: LabRow[]) => tx([ROWS], "readwrite", (s) => { s(ROWS).put({ runId, key, rows }); }).then(() => undefined);

/** Dataset key → its rows */
export async function getFxRows(runId: string): Promise<Map<string, LabRow[]>> {
  const all = (await tx<{ key: string; rows: LabRow[] }[]>([ROWS], "readonly", (s) => s(ROWS).getAll(rowsOf(runId)))) ?? [];
  return new Map(all.map((r) => [r.key, r.rows]));
}

export async function getFxDatasetRows(runId: string, key: string): Promise<LabRow[] | null> {
  return (await tx<{ rows: LabRow[] }>([ROWS], "readonly", (s) => s(ROWS).get([runId, key])))?.rows ?? null;
}
