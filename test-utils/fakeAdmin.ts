// Scriptable fake of the service-role Supabase client (RPC + Storage + evidence_files
// update) for unit tests. Records every call in order.
import type { SupabaseClient } from "@supabase/supabase-js";

export type RpcHandler = (args: Record<string, unknown>) => { data?: unknown; error?: { message: string } | null };

export interface FakeAdminOptions {
  rpc?: Record<string, RpcHandler>;
  download?: (bucket: string, path: string) => Uint8Array | { error: string };
  upload?: (bucket: string, path: string) => string | null; // error message or null
  /** Error message, the subset actually deleted, or null (all deleted). */
  remove?: (bucket: string, paths: string[]) => string | string[] | null;
  signedUploadUrl?: (bucket: string, path: string) => { token: string } | { error: string };
  signedUrl?: (bucket: string, path: string, expiresIn: number) => string | { error: string };
  updateError?: (table: string, values: Record<string, unknown>) => string | null;
  select?: (
    table: string,
    query: { columns: string; filters: [string, string, unknown][]; limit?: number },
  ) => { data?: unknown; error?: { message: string } | null };
}

export interface FakeCall {
  kind: string;
  bucket?: string;
  name?: string;
  args?: unknown;
}

export function fakeAdmin(options: FakeAdminOptions = {}) {
  const calls: FakeCall[] = [];
  const updates: { values: Record<string, unknown>; id: string }[] = [];

  const client = {
    rpc: async (name: string, args: Record<string, unknown>) => {
      calls.push({ kind: "rpc", name, args });
      // Task 8: corroboration recalculation runs after most matching paths; unless a test
      // scripts it, it reports "unchanged".
      const unchanged: RpcHandler = () => ({ data: { status: "unchanged" } });
      const handler = options.rpc?.[name] ?? (name === "recalculate_indicator_corroboration" ? unchanged : undefined);
      if (!handler) return { data: null, error: { message: `unexpected rpc ${name}` } };
      const result = handler(args);
      return { data: result.data ?? null, error: result.error ?? null };
    },
    storage: {
      from: (bucket: string) => ({
        createSignedUploadUrl: async (path: string, opts?: unknown) => {
          calls.push({ kind: "createSignedUploadUrl", bucket, args: { path, opts } });
          const r = options.signedUploadUrl?.(bucket, path) ?? { token: `token-for-${path}` };
          return "error" in r
            ? { data: null, error: { message: r.error } }
            : { data: { signedUrl: `https://storage.example/upload/sign/${bucket}/${path}?token=${r.token}`, token: r.token, path }, error: null };
        },
        download: async (path: string) => {
          calls.push({ kind: "download", bucket, args: { path } });
          const r = options.download?.(bucket, path) ?? { error: "Object not found" };
          return r instanceof Uint8Array
            ? { data: new Blob([r as BlobPart]), error: null }
            : { data: null, error: { message: r.error } };
        },
        upload: async (path: string, body: Uint8Array, opts: Record<string, unknown>) => {
          calls.push({ kind: "upload", bucket, args: { path, size: body.length, opts } });
          const message = options.upload?.(bucket, path) ?? null;
          return message ? { data: null, error: { message } } : { data: { path }, error: null };
        },
        remove: async (paths: string[]) => {
          calls.push({ kind: "remove", bucket, args: { paths } });
          const result = options.remove?.(bucket, paths) ?? null;
          if (typeof result === "string") return { data: null, error: { message: result } };
          // An array result lets tests simulate objects already removed by another run.
          const deleted = Array.isArray(result) ? result : paths;
          return { data: deleted.map((name) => ({ name })), error: null };
        },
        createSignedUrl: async (path: string, expiresIn: number) => {
          calls.push({ kind: "createSignedUrl", bucket, args: { path, expiresIn } });
          const r = options.signedUrl?.(bucket, path, expiresIn) ?? `https://storage.example/sign/${bucket}/${path}?exp=${expiresIn}`;
          return typeof r === "string"
            ? { data: { signedUrl: r }, error: null }
            : { data: null, error: { message: r.error } };
        },
      }),
    },
    from: (table: string) => ({
      // update(values).eq("id", x)[.eq(col, v)...] — awaited; filters recorded per call.
      update: (values: Record<string, unknown>) => {
        const filters: [string, unknown][] = [];
        const builder = {
          eq(column: string, value: unknown) {
            filters.push([column, value]);
            return builder;
          },
          in(column: string, value: unknown) {
            filters.push([`${column} in`, value]);
            return builder;
          },
          then<R>(resolve: (v: { error: { message: string } | null }) => R) {
            const id = filters.find(([c]) => c === "id")?.[1] as string;
            calls.push({ kind: "update", name: table, args: { values, id, filters: [...filters] } });
            updates.push({ values, id });
            const message = options.updateError?.(table, values) ?? null;
            return Promise.resolve({ error: message ? { message } : null }).then(resolve);
          },
        };
        return builder;
      },
      // select(cols).eq/in/lt/order/limit — awaited; rows from options.select.
      select: (columns: string) => {
        const query: { columns: string; filters: [string, string, unknown][]; limit?: number } = { columns, filters: [] };
        const builder = {
          eq(column: string, value: unknown) {
            query.filters.push(["eq", column, value]);
            return builder;
          },
          in(column: string, value: unknown) {
            query.filters.push(["in", column, value]);
            return builder;
          },
          lt(column: string, value: unknown) {
            query.filters.push(["lt", column, value]);
            return builder;
          },
          neq(column: string, value: unknown) {
            query.filters.push(["neq", column, value]);
            return builder;
          },
          like(column: string, value: unknown) {
            query.filters.push(["like", column, value]);
            return builder;
          },
          not(column: string, operator: string, value: unknown) {
            query.filters.push([`not.${operator}`, column, value]);
            return builder;
          },
          or(expression: string) {
            query.filters.push(["or", "", expression]);
            return builder;
          },
          order() {
            return builder;
          },
          limit(n: number) {
            query.limit = n;
            return builder;
          },
          async maybeSingle() {
            calls.push({ kind: "select", name: table, args: { ...query, single: true } });
            const result = options.select?.(table, query) ?? { data: null };
            const data = Array.isArray(result.data) ? (result.data[0] ?? null) : (result.data ?? null);
            return { data, error: result.error ?? null };
          },
          then<R>(resolve: (v: { data: unknown; error: { message: string } | null }) => R) {
            calls.push({ kind: "select", name: table, args: query });
            const result = options.select?.(table, query) ?? { data: [] };
            return Promise.resolve({ data: result.data ?? null, error: result.error ?? null }).then(resolve);
          },
        };
        return builder;
      },
    }),
  };

  return {
    client: client as unknown as SupabaseClient,
    calls,
    updates,
    rpcCalls: (name: string) => calls.filter((c) => c.kind === "rpc" && c.name === name).map((c) => c.args as Record<string, unknown>),
    storageCalls: (kind: string) => calls.filter((c) => c.kind === kind),
  };
}
