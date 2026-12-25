import type { KlineData } from "@/lib/types/kline";
import type { JobOutput, RunJob } from "../runner";
import type { ExtraSet } from "../types";

export type WorkerRequest =
  | { type: "load"; datasetId: number; klines: KlineData[] }
  /** Bars of the filters: higher timeframes and BTC daily */
  | { type: "htf"; htfId: number; sets: { interval: ExtraSet; klines: KlineData[] }[] }
  | { type: "run"; jobId: number; datasetId: number; job: RunJob };

export type WorkerResponse =
  | { type: "result"; jobId: number; result: JobOutput }
  | { type: "error"; jobId: number; error: string };
