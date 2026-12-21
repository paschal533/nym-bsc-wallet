export type Via = 'mixnet' | 'direct';

export interface Flow {
  label: string;
  via: Via;
  host: string;
  method: string;
  /** JSON-RPC method(s) in the body, when the body is JSON-RPC. */
  rpc?: string[];
  status?: number;
  ok: boolean;
  ms: number;
  error?: string;
}

export class FlowLog {
  readonly flows: Flow[] = [];
  add(f: Flow): void {
    this.flows.push(f);
  }
  byVia(via: Via): Flow[] {
    return this.flows.filter((f) => f.via === via);
  }
}

export const median = (xs: number[]): number | undefined => {
  if (xs.length === 0) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
