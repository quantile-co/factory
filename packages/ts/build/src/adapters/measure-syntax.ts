// What the syntax tree of one file says, for the rules of Clean Architecture
// that no tool measures. Nothing is run and no types are worked out. The
// Python side writes the same columns.
//
// This is an adapter because it reads the code with the TypeScript compiler,
// a library.
import ts from "@typescript/typescript6";

export interface SyntaxNumbers {
  readonly path: string;
  /** Interfaces and abstract classes declared here. */
  readonly abstract_types: number;
  /** Classes declared here that can be created. */
  readonly concrete_types: number;
  /** Names this file shares with other files. */
  readonly exported_names: number;
  /** Reads of process.env. They belong in the config domain. */
  readonly environment_reads: number;
  /** Asking for the time or for chance: Date.now(), new Date(), Math.random(), crypto.randomUUID(). */
  readonly clock_and_random_calls: number;
  /** `new X()` where X was imported from an adapters folder. That belongs in an entry point. */
  readonly adapters_built: number;
  /** Numbers written into the code without a name. 0, 1, -1 and 2 are not counted, nor is `const NAME = 5`. */
  readonly magic_numbers: number;
  /** Methods of the interface with the most methods. A small interface is named by one role. */
  readonly interface_methods: number;
  /** Named functions whose whole body is one call that passes on exactly their own arguments. */
  readonly pass_through_functions: number;
}

type Counts = { -readonly [Name in keyof Omit<SyntaxNumbers, "path">]: number };

const plainNumbers = new Set(["0", "1", "2"]);
const clockAndRandom = new Set([
  "Date.now",
  "Math.random",
  "crypto.randomUUID",
  "performance.now",
]);

/* oxlint-disable typescript/prefer-readonly-parameter-types -- TypeScript owns Node and its kinds, whose members are mutable, and counts is the tally each function adds to. */
const has = (node: ts.Node, kind: ts.SyntaxKind) =>
  ts.canHaveModifiers(node) &&
  (ts.getModifiers(node)?.some((modifier) => modifier.kind === kind) ?? false);

/** The names an import statement brings in from an adapters folder. */
function adaptersOf(statement: ts.Statement): readonly string[] {
  const bindings =
    ts.isImportDeclaration(statement) &&
    ts.isStringLiteral(statement.moduleSpecifier) &&
    statement.moduleSpecifier.text.includes("/adapters/")
      ? statement.importClause?.namedBindings
      : undefined;
  return bindings !== undefined && ts.isNamedImports(bindings)
    ? bindings.elements.map((element) => element.name.text)
    : [];
}

function countDeclarations(node: ts.Node, counts: Counts): void {
  if (ts.isInterfaceDeclaration(node)) counts.abstract_types++;
  if (ts.isClassDeclaration(node)) {
    if (has(node, ts.SyntaxKind.AbstractKeyword)) counts.abstract_types++;
    else counts.concrete_types++;
  }
  if (has(node, ts.SyntaxKind.ExportKeyword)) {
    counts.exported_names += ts.isVariableStatement(node)
      ? node.declarationList.declarations.length
      : 1;
  }
  if (
    ts.isExportDeclaration(node) &&
    node.exportClause !== undefined &&
    ts.isNamedExports(node.exportClause)
  ) {
    counts.exported_names += node.exportClause.elements.length;
  }
}

/** Methods of an interface: `find(id): Order` and `find: (id) => Order` both count. */
function methodsOf(node: ts.InterfaceDeclaration): number {
  const isMethod = (member: ts.TypeElement) =>
    ts.isMethodSignature(member) ||
    (ts.isPropertySignature(member) &&
      member.type !== undefined &&
      ts.isFunctionTypeNode(member.type));
  return node.members.filter(isMethod).length;
}

/** The one expression a function comes down to, if it has no other statement. */
function onlyExpression(
  body: ts.ConciseBody | undefined,
): ts.Expression | undefined {
  if (body === undefined) return undefined;
  if (!ts.isBlock(body)) return body;
  const [statement, ...rest] = body.statements;
  if (statement === undefined || rest.length > 0) return undefined;
  return ts.isReturnStatement(statement) || ts.isExpressionStatement(statement)
    ? statement.expression
    : undefined;
}

/** A function with a name: `function f`, a method, or `const f = () =>`. A callback written in place has none. */
function namedFunction(node: ts.Node): ts.FunctionLikeDeclaration | undefined {
  if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node))
    return node;
  if (
    ts.isVariableDeclaration(node) &&
    node.initializer !== undefined &&
    ts.isArrowFunction(node.initializer)
  )
    return node.initializer;
  return undefined;
}

function isPassThrough(declaration: ts.FunctionLikeDeclaration): boolean {
  const expression = onlyExpression(declaration.body);
  const call =
    expression !== undefined && ts.isAwaitExpression(expression)
      ? expression.expression
      : expression;
  if (
    call === undefined ||
    !ts.isCallExpression(call) ||
    declaration.parameters.length === 0
  )
    return false;
  const own = declaration.parameters.map((parameter) =>
    parameter.name.getText(),
  );
  const passedOn = call.arguments.map((argument) => argument.getText());
  return (
    passedOn.length === own.length &&
    own.every((name) => passedOn.includes(name))
  );
}

function countShapes(node: ts.Node, counts: Counts): void {
  if (ts.isInterfaceDeclaration(node))
    counts.interface_methods = Math.max(
      counts.interface_methods,
      methodsOf(node),
    );
  const declaration = namedFunction(node);
  if (declaration !== undefined && isPassThrough(declaration))
    counts.pass_through_functions++;
}

/** A number is named when it is the whole value of a `const`, or stands in a type. */
function isNamed(literal: ts.NumericLiteral): boolean {
  const holder = ts.isPrefixUnaryExpression(literal.parent)
    ? literal.parent.parent
    : literal.parent;
  if (ts.isLiteralTypeNode(holder) || ts.isEnumMember(holder)) return true;
  return (
    ts.isVariableDeclaration(holder) &&
    (holder.parent.flags & ts.NodeFlags.Const) !== 0
  );
}

function countReadsAndCalls(
  node: ts.Node,
  counts: Counts,
  adapters: ReadonlySet<string>,
): void {
  if (ts.isPropertyAccessExpression(node) && node.getText() === "process.env")
    counts.environment_reads++;
  if (
    ts.isCallExpression(node) &&
    clockAndRandom.has(node.expression.getText())
  )
    counts.clock_and_random_calls++;
  if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) {
    const name = node.expression.text;
    if (name === "Date" && (node.arguments?.length ?? 0) === 0)
      counts.clock_and_random_calls++;
    if (adapters.has(name)) counts.adapters_built++;
  }
  if (
    ts.isNumericLiteral(node) &&
    !plainNumbers.has(node.text) &&
    !isNamed(node)
  )
    counts.magic_numbers++;
}
/* oxlint-enable typescript/prefer-readonly-parameter-types */

/** The counts of the file at `path`, from the root of the repository, with this text. */
export function measureSyntax(path: string, text: string): SyntaxNumbers {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const adapters = new Set(file.statements.flatMap(adaptersOf));
  const counts: Counts = {
    abstract_types: 0,
    concrete_types: 0,
    exported_names: 0,
    environment_reads: 0,
    clock_and_random_calls: 0,
    adapters_built: 0,
    magic_numbers: 0,
    interface_methods: 0,
    pass_through_functions: 0,
  };
  const visit = (node: ts.Node): void => {
    countDeclarations(node, counts);
    countReadsAndCalls(node, counts, adapters);
    countShapes(node, counts);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return { path, ...counts };
}
