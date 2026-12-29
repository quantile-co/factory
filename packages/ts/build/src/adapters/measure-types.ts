// What the types in one file say, for the rules that the syntax alone cannot
// answer. The TypeScript compiler works out every type; this only asks it.
// The Python side writes the same columns, except the last, which is about
// routes.
import ts from "@typescript/typescript6";

export interface TypedNumbers {
  readonly path: string;
  /** Types an exported function returns that come from an adapter, the database or a library. A plain model is ours and lives in `types`. */
  readonly outer_types_returned: number;
  /** The same, for the arguments of an exported function. */
  readonly outer_types_accepted: number;
  /** Calls of a method on an adapter, written out here. Passing a method to a service, `(x) => adapter.save(x)`, is not counted. */
  readonly adapter_methods_called: number;
  /** `Response.json(x)` where x is one of our inner types and not the answer of a schema. */
  readonly inner_types_answered: number;
}

/** Numbers that are still being counted. */
export type Counted<Numbers> = {
  -readonly [Name in keyof Numbers]: Numbers[Name];
};
type Place = "adapter" | "database" | "library" | "inner" | "other";

/** Where a type is declared decides what it is. */
function placeOf(file: string): Place {
  if (file.includes("/node_modules/")) {
    return /\/node_modules\/(typescript|@types\/node|undici-types)\//.test(file)
      ? "other"
      : "library";
  }
  if (file.includes("/packages/ts/database/")) return "database";
  if (file.includes("/src/adapters/")) return "adapter";
  if (file.includes("/src/types/") || file.includes("/packages/ts/utils/"))
    return "inner";
  return "other";
}

/** How deep into a type's parts the search for named types goes. */
const deepest = 3;
/** How many properties of a shape without a name are looked at. */
const mostProperties = 30;

/* oxlint-disable typescript/prefer-readonly-parameter-types -- TypeScript owns Program, TypeChecker, Type and Node, whose members are mutable, and the counts and sets are what each function adds to. */

/** The files that declare what a symbol stands for. */
export const filesOf = (symbol: ts.Symbol | undefined): readonly string[] =>
  symbol?.declarations?.map((each) => each.getSourceFile().fileName) ?? [];

/** The types inside a type: its type arguments and the parts of a union. */
function partsOf(type: ts.Type, checker: ts.TypeChecker): ts.Type[] {
  return [
    ...(type.aliasTypeArguments ?? []),
    ...(type.isUnionOrIntersection() ? type.types : []),
    // getTypeArguments answers with nothing for a type that is no reference.
    ...checker.getTypeArguments(type as ts.TypeReference),
  ];
}

/** The places of every named type inside a type: its own name, its type arguments, the parts of a union, its properties. */
function placesIn(
  type: ts.Type,
  checker: ts.TypeChecker,
  depth = 0,
  seen = new Set<ts.Type>(),
): ReadonlySet<Place> {
  const places = new Set<Place>();
  if (seen.has(type) || depth > deepest) return places;
  seen.add(type);
  // A shape without a name, such as what z.infer gives, is a plain object: only its parts are looked at.
  for (const symbol of [type.aliasSymbol, type.getSymbol()]) {
    if (symbol === undefined || symbol.name.startsWith("__")) continue;
    for (const file of filesOf(symbol)) places.add(placeOf(file));
  }
  const inside = partsOf(type, checker);
  if (places.size === 0) {
    for (const property of type.getProperties().slice(0, mostProperties))
      inside.push(checker.getTypeOfSymbol(property));
  }
  for (const part of inside)
    for (const place of placesIn(part, checker, depth + 1, seen))
      places.add(place);
  return places;
}

const outer = (places: ReadonlySet<Place>) =>
  places.has("adapter") || places.has("database") || places.has("library");

function isExported(node: ts.Node): boolean {
  const holder = ts.isVariableDeclaration(node) ? node.parent.parent : node;
  return (
    ts.canHaveModifiers(holder) &&
    (ts
      .getModifiers(holder)
      ?.some((each) => each.kind === ts.SyntaxKind.ExportKeyword) ??
      false)
  );
}

/** An exported function, written as `export function f` or as `export const f = () =>`. */
function exportedFunction(node: ts.Node): ts.SignatureDeclaration | undefined {
  if (ts.isFunctionDeclaration(node) && isExported(node)) return node;
  if (
    ts.isVariableDeclaration(node) &&
    isExported(node) &&
    node.initializer !== undefined &&
    (ts.isArrowFunction(node.initializer) ||
      ts.isFunctionExpression(node.initializer))
  )
    return node.initializer;
  return undefined;
}

function countSignature(
  declaration: ts.SignatureDeclaration,
  checker: ts.TypeChecker,
  numbers: Counted<TypedNumbers>,
): void {
  const signature = checker.getSignatureFromDeclaration(declaration);
  if (signature === undefined) return;
  if (outer(placesIn(checker.getReturnTypeOfSignature(signature), checker)))
    numbers.outer_types_returned++;
  for (const parameter of signature.getParameters()) {
    const type = checker.getTypeOfSymbolAtLocation(parameter, declaration);
    if (outer(placesIn(type, checker))) numbers.outer_types_accepted++;
  }
}

function countCall(
  call: ts.CallExpression,
  checker: ts.TypeChecker,
  numbers: Counted<TypedNumbers>,
): void {
  if (!ts.isPropertyAccessExpression(call.expression)) return;
  const [answer] = call.arguments;
  if (
    /^(Next)?Response\.json$/.test(call.expression.getText()) &&
    answer !== undefined
  ) {
    if (placesIn(checker.getTypeAtLocation(answer), checker).has("inner"))
      numbers.inner_types_answered++;
    return;
  }
  const passedOn = ts.isArrowFunction(call.parent) && call.parent.body === call;
  const receiver = checker.getTypeAtLocation(call.expression.expression);
  const declaredIn = filesOf(receiver.getSymbol()).map(placeOf);
  if (!passedOn && declaredIn.includes("adapter"))
    numbers.adapter_methods_called++;
}

/** The numbers of one file of the program. `path` is from the root of the repository. */
export function measureTypes(
  program: ts.Program,
  file: ts.SourceFile,
  path: string,
): TypedNumbers {
  const checker = program.getTypeChecker();
  const numbers: Counted<TypedNumbers> = {
    path,
    outer_types_returned: 0,
    outer_types_accepted: 0,
    adapter_methods_called: 0,
    inner_types_answered: 0,
  };
  const visit = (node: ts.Node): void => {
    const declaration = exportedFunction(node);
    if (declaration !== undefined)
      countSignature(declaration, checker, numbers);
    if (ts.isCallExpression(node)) countCall(node, checker, numbers);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return numbers;
}

/* oxlint-enable typescript/prefer-readonly-parameter-types */
