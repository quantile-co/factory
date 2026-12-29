// A small program in memory for the tests of what the types say: one domain
// with an adapter, a port, two services and a route, and two database tables.
import ts from "@typescript/typescript6";

/** Where the example domain is. */
export const root = "/repo/packages/ts/shop/src";
const tables = "/repo/packages/ts/database/src/adapters/tables";
/** The example files, by their full path. */
export const files: Record<string, string> = {
  [`${tables}/orders.ts`]:
    "export const orders = { id: 'id' }\nexport const lines = { id: 'id' }",
  [`${root}/adapters/table-orders.ts`]:
    `import { lines, orders } from "${tables}/orders.ts"\n` +
    "export const ids = () => [orders.id, orders.id, lines.id]",
  [`${root}/types/order.ts`]: "export interface Order { id: string }",
  [`${root}/adapters/sql-orders.ts`]:
    'import type { Order } from "../types/order.ts"\n' +
    'import type { Orders } from "../services/good.ts"\n' +
    "export interface OrderRow { id: string; created_at: Date }\n" +
    "export class SqlOrders implements Orders {\n  async find(id: string): Promise<Order> { return { id } }\n  async row(id: string): Promise<OrderRow> { return { id, created_at: new Date() } }\n}",
  [`${root}/services/good.ts`]:
    'import type { Order } from "../types/order.ts"\n' +
    "export interface Orders { find(id: string): Promise<Order> }\n" +
    "export async function getOrder(find: (id: string) => Promise<Order>, id: string) { return find(id) }",
  [`${root}/services/bad.ts`]:
    'import type { OrderRow, SqlOrders } from "../adapters/sql-orders.ts"\nimport type { Orders } from "./good.ts"\nexport async function first(orders: Orders) { return orders.find("1") }\n' +
    "export async function getRow(orders: SqlOrders, id: string): Promise<OrderRow> { return orders.row(id) }",
  [`${root}/routes/orders-route.ts`]:
    'import { SqlOrders } from "../adapters/sql-orders.ts"\nimport { getOrder } from "../services/good.ts"\n' +
    "const orders = new SqlOrders()\n" +
    'export async function viaService() { return Response.json({ id: (await getOrder((id) => orders.find(id), "1")).id }) }\n' +
    'export async function aroundService() { return Response.json(await orders.find("1")) }',
};

/** The example files as one checked program. */
export function program(): ts.Program {
  const options: ts.CompilerOptions = {
    strict: true,
    noEmit: true,
    allowImportingTsExtensions: true,
    target: ts.ScriptTarget.ESNext,
  };
  options.module = ts.ModuleKind.ESNext;
  options.moduleResolution = ts.ModuleResolutionKind.Bundler;
  // The example files are in memory; everything else, such as the built-in types, is read from disk.
  const real = ts.createCompilerHost(options);
  const host: ts.CompilerHost = {
    ...real,
    fileExists: (path) => path in files || ts.sys.fileExists(path),
    readFile: (path) => files[path] ?? ts.sys.readFile(path),
    directoryExists: (path) =>
      path.startsWith("/repo") || ts.sys.directoryExists(path),
    realpath: (path) => path,
    getSourceFile: (path, version) => {
      const text = files[path] ?? ts.sys.readFile(path);
      return text === undefined
        ? undefined
        : ts.createSourceFile(path, text, version, true);
    },
  };
  return ts.createProgram(Object.keys(files), options, host);
}
