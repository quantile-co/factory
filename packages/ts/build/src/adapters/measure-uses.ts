// What the rest of the code does with what one file declares, and which
// database tables each file names. The TypeScript compiler says what every
// name stands for; this only asks it.
import ts from "@typescript/typescript6";
import { type Counted, filesOf } from "./measure-types.ts";

/** What the rest of the code does with what one file declares. Tests are not part of "the rest". */
export interface UseNumbers {
  readonly path: string;
  /** Classes, anywhere, that implement an interface declared in this file. A port usually has two: the real one and the fake. */
  readonly implementations: number;
  /** Places in other files that call a function or method declared in this file, or draw a component from it. */
  readonly calls_received: number;
  /** Database tables this file names. */
  readonly tables_used: number;
  /** Places in this file that name a database table. */
  readonly table_references: number;
}

/** How often one domain names one table. */
export interface TableUse {
  readonly table: string;
  readonly domain: string;
  readonly references: number;
}

/* oxlint-disable typescript/prefer-readonly-parameter-types -- TypeScript owns Program, TypeChecker and Node, whose members are mutable, and the counts and sets are what each function adds to. */

/** What a name stands for, behind any import. */
function realSymbol(
  node: ts.Node,
  checker: ts.TypeChecker,
): ts.Symbol | undefined {
  const symbol = checker.getSymbolAtLocation(node);
  return symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0
    ? checker.getAliasedSymbol(symbol)
    : symbol;
}

/** The file that declares what a name stands for. */
const declaredIn = (
  node: ts.Node,
  checker: ts.TypeChecker,
): string | undefined => filesOf(realSymbol(node, checker))[0];

/** What is called, built or drawn at this place, if anything. */
function calledAt(node: ts.Node): ts.Node | undefined {
  if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
    return ts.isPropertyAccessExpression(node.expression)
      ? node.expression.name
      : node.expression;
  }
  if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))
    return node.tagName;
  return undefined;
}

/** The interfaces a class says it implements. */
function implemented(node: ts.Node): readonly ts.Node[] {
  if (!ts.isClassDeclaration(node)) return [];
  const clauses =
    node.heritageClauses?.filter(
      (clause) => clause.token === ts.SyntaxKind.ImplementsKeyword,
    ) ?? [];
  return clauses.flatMap((clause) =>
    clause.types.map((type) => type.expression),
  );
}

/** The table a name stands for: something declared at the top of a file in the database domain's `tables` folder. */
function tableAt(node: ts.Node, checker: ts.TypeChecker): string | undefined {
  if (!ts.isIdentifier(node) || ts.isImportSpecifier(node.parent))
    return undefined;
  const real = realSymbol(node, checker);
  const declaration = real?.declarations?.[0];
  if (
    real === undefined ||
    declaration === undefined ||
    !ts.isVariableDeclaration(declaration) ||
    declaration.name === node
  )
    return undefined;
  const file = declaration.getSourceFile();
  const atTop = declaration.parent.parent.parent === file;
  return atTop &&
    file.fileName.includes("/packages/ts/database/src/adapters/tables/")
    ? real.name
    : undefined;
}

/** Counts, in one file, what it names of the others, and the tables it names. */
function countUses(
  file: ts.SourceFile,
  checker: ts.TypeChecker,
  byFile: ReadonlyMap<string, Counted<UseNumbers>>,
): void {
  const own = byFile.get(file.fileName);
  const tables = new Set<string>();
  const add = (
    target: string | undefined,
    name: "implementations" | "calls_received",
  ): void => {
    const found = target === undefined ? undefined : byFile.get(target);
    if (found !== undefined) found[name]++;
  };
  const visit = (node: ts.Node): void => {
    const table = tableAt(node, checker);
    if (table !== undefined && own !== undefined) {
      tables.add(table);
      own.table_references++;
    }
    for (const each of implemented(node))
      add(declaredIn(each, checker), "implementations");
    const called = calledAt(node);
    const target =
      called === undefined ? undefined : declaredIn(called, checker);
    if (target !== file.fileName) add(target, "calls_received");
    ts.forEachChild(node, visit);
  };
  visit(file);
  if (own !== undefined) own.tables_used = tables.size;
}

/**
 * One pass over every file: the first two numbers are about a file and are
 * found in the others. `files` maps a path from the root of the repository to
 * its file.
 */
export function measureUses(
  program: ts.Program,
  files: ReadonlyMap<string, ts.SourceFile>,
): readonly UseNumbers[] {
  const checker = program.getTypeChecker();
  const byFile = new Map<string, Counted<UseNumbers>>();
  for (const [path, file] of files)
    byFile.set(file.fileName, {
      path,
      implementations: 0,
      calls_received: 0,
      tables_used: 0,
      table_references: 0,
    });
  for (const file of files.values()) countUses(file, checker, byFile);
  return [...byFile.values()];
}

/**
 * For every table, the domains that name it, the one with the most references first.
 * That domain is likely the table's owner. `files` maps a path such as `packages/ts/traces/src/...` to its file.
 */
export function measureTableUses(
  program: ts.Program,
  files: ReadonlyMap<string, ts.SourceFile>,
): readonly TableUse[] {
  const checker = program.getTypeChecker();
  const uses = new Map<string, Counted<TableUse>>();
  for (const [path, file] of files) {
    const domain = path.split("/")[2] ?? path;
    const visit = (node: ts.Node): void => {
      const table = tableAt(node, checker);
      if (table !== undefined) {
        const use = uses.get(`${table} ${domain}`) ?? {
          table,
          domain,
          references: 0,
        };
        use.references++;
        uses.set(`${table} ${domain}`, use);
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return [...uses.values()].toSorted(
    (one, other) =>
      one.table.localeCompare(other.table) || other.references - one.references,
  );
}
/* oxlint-enable typescript/prefer-readonly-parameter-types */
