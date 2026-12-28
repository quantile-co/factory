// Effective TypeScript (2nd edition) items that no built-in Oxlint rule
// enforces. Node strips the types, so keep this file to erasable syntax.
import type { ESTree, Plugin, Rule, Visitor } from "@oxlint/plugins";

type Report = (node: ESTree.Node) => void;

const rule = (message: string, visit: (report: Report) => Visitor): Rule => ({
  create: (context) => visit((node) => context.report({ node, message })),
});

/** A rule that reports every comment `matches` accepts. */
const commentRule = (
  message: string,
  matches: (comment: ESTree.Comment) => boolean,
): Rule => ({
  create: (context) => ({
    Program() {
      for (const comment of context.sourceCode.getAllComments())
        if (matches(comment)) context.report({ loc: comment.loc, message });
    },
  }),
});

const nullable = (type: ESTree.TSType): boolean =>
  type.type === "TSNullKeyword" ||
  type.type === "TSUndefinedKeyword" ||
  (type.type === "TSParenthesizedType" && nullable(type.typeAnnotation)) ||
  (type.type === "TSUnionType" && type.types.some(nullable));

// A declaration with no value yet: no initializer, null or undefined.
const empty = (init: ESTree.Expression | null): boolean =>
  init === null ||
  (init.type === "Literal" && init.value === null) ||
  (init.type === "Identifier" && init.name === "undefined");

const constAssertion = (type: ESTree.TSType): boolean =>
  type.type === "TSTypeReference" &&
  type.typeName.type === "Identifier" &&
  type.typeName.name === "const";

const blocks = new Set(["Program", "BlockStatement", "SwitchCase"]);

/** The statement `node` is part of. */
function statementOf(node: ESTree.Node): ESTree.Node {
  let statement = node;
  for (
    let { parent } = node;
    parent !== null && !blocks.has(parent.type);
    { parent } = parent
  )
    statement = parent;
  return statement;
}

/** Every line a comment spans. */
function linesOf(comment: ESTree.Comment): number[] {
  const { start, end } = comment.loc;
  return Array.from(
    { length: end.line - start.line + 1 },
    (_, index) => start.line + index,
  );
}

const plugin: Plugin = {
  meta: { name: "factory" },
  rules: {
    // Item 72: enums are a TypeScript-only runtime feature.
    "no-enum": rule(
      "Use a union of literals or an `as const` object instead of an enum.",
      (report) => ({ TSEnumDeclaration: report }),
    ),
    // Item 72: ECMAScript #private replaces TypeScript visibility modifiers.
    "no-accessibility-modifiers": rule(
      "Use an ECMAScript #private member instead of a visibility modifier.",
      (report) => {
        const check = (
          node:
            | ESTree.MethodDefinition
            | ESTree.PropertyDefinition
            | ESTree.AccessorProperty
            | ESTree.TSParameterProperty,
        ) => {
          if (node.accessibility != null) report(node);
        };
        return {
          MethodDefinition: check,
          PropertyDefinition: check,
          AccessorProperty: check,
          TSParameterProperty: check,
        };
      },
    ),
    // Item 17: arrays, tuples, ArrayLike or Iterable model numeric keys.
    "no-numeric-index-signature": rule(
      "Use an array, tuple, ArrayLike or Iterable instead of a numeric index signature.",
      (report) => ({
        TSIndexSignature(node) {
          if (
            node.parameters.some(
              ({ typeAnnotation }) =>
                typeAnnotation.typeAnnotation.type === "TSNumberKeyword",
            )
          )
            report(node);
        },
      }),
    ),
    // Item 32: add null where a value can be missing, not to the alias.
    "no-nullable-type-alias": rule(
      "Keep null and undefined out of type aliases.",
      (report) => ({
        TSTypeAliasDeclaration(node) {
          if (nullable(node.typeAnnotation)) report(node);
        },
      }),
    ),
    // Item 25: annotate rather than let null, undefined or [] evolve from any.
    "no-evolving-types": rule(
      "Annotate this variable instead of letting its type evolve.",
      (report) => ({
        VariableDeclarator(node) {
          const { id, init, parent } = node;
          if (id.type !== "Identifier" || id.typeAnnotation != null) return;
          if (parent.type !== "VariableDeclaration" || parent.declare === true)
            return;
          const loop =
            parent.parent.type === "ForInStatement" ||
            parent.parent.type === "ForOfStatement";
          if (
            (parent.kind !== "const" && empty(init) && !loop) ||
            (init?.type === "ArrayExpression" && init.elements.length === 0)
          )
            report(node);
        },
      }),
    ),
    // Item 31: the signature already states the types.
    "no-jsdoc-types": commentRule(
      "Leave types out of TSDoc; the signature states them.",
      ({ type, value }) =>
        type === "Block" &&
        value.startsWith("*") &&
        /@(?:param|returns?|type|typedef|property)\s*\{/.test(value),
    ),
    // Item 9: a type assertion needs a comment saying why it is valid.
    "explain-type-assertions": {
      create: (context) => {
        const commented = new Set<number>();
        const check = (
          node: ESTree.TSAsExpression | ESTree.TSTypeAssertion,
        ) => {
          if (constAssertion(node.typeAnnotation)) return;
          // The comment may sit above the statement or on any line it spans.
          const first = statementOf(node).loc.start.line - 1;
          for (let line = first; line <= node.loc.end.line; line++)
            if (commented.has(line)) return;
          context.report({
            node,
            message: "Explain in a comment why this type assertion is valid.",
          });
        };
        return {
          Program() {
            commented.clear();
            for (const comment of context.sourceCode.getAllComments())
              for (const line of linesOf(comment)) commented.add(line);
          },
          TSAsExpression: check,
          TSTypeAssertion: check,
        };
      },
    },
    // Items 9 and 45: say why a suppressed unsafe assertion or any is valid.
    "require-disable-reason": commentRule(
      "Explain the suppression after ` -- `.",
      ({ value }) =>
        /^\s*(?:oxlint|eslint)-disable/.test(value) && !/\s--\s+\S/.test(value),
    ),
  },
};

export default plugin;
