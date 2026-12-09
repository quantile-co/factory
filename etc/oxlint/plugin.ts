// Effective TypeScript (2nd edition) items that no built-in Oxlint rule
// enforces. Node strips the types, so keep this file to erasable syntax.
import type { ESTree, Plugin, Rule, Visitor } from "@oxlint/plugins";

type Report = (node: ESTree.Node) => void;

const rule = (message: string, visit: (report: Report) => Visitor): Rule => ({
  create: (context) => visit((node) => context.report({ node, message })),
});

const nullable = (type: ESTree.TSType): boolean =>
  type.type === "TSNullKeyword" ||
  type.type === "TSUndefinedKeyword" ||
  (type.type === "TSParenthesizedType" && nullable(type.typeAnnotation)) ||
  (type.type === "TSUnionType" && type.types.some(nullable));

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
          const empty =
            init === null ||
            (init.type === "Literal" && init.value === null) ||
            (init.type === "Identifier" && init.name === "undefined");
          if (
            (parent.kind !== "const" && empty && !loop) ||
            (init?.type === "ArrayExpression" && init.elements.length === 0)
          )
            report(node);
        },
      }),
    ),
    // Item 31: the signature already states the types.
    "no-jsdoc-types": {
      create: (context) => ({
        Program() {
          for (const comment of context.sourceCode.getAllComments()) {
            if (
              comment.type === "Block" &&
              comment.value.startsWith("*") &&
              /@(?:param|returns?|type|typedef|property)\s*\{/.test(
                comment.value,
              )
            )
              context.report({
                loc: comment.loc,
                message: "Leave types out of TSDoc; the signature states them.",
              });
          }
        },
      }),
    },
    // Item 9: a type assertion needs a comment saying why it is valid.
    "explain-type-assertions": {
      create: (context) => {
        const commented = new Set<number>();
        const check = (
          node: ESTree.TSAsExpression | ESTree.TSTypeAssertion,
        ) => {
          const type = node.typeAnnotation;
          if (
            type.type === "TSTypeReference" &&
            type.typeName.type === "Identifier" &&
            type.typeName.name === "const"
          )
            return;
          // The comment may sit above the statement or on any line it spans.
          let statement: ESTree.Node = node;
          while (
            statement.parent.type !== "Program" &&
            statement.parent.type !== "BlockStatement" &&
            statement.parent.type !== "SwitchCase"
          )
            statement = statement.parent;
          for (
            let line = statement.loc.start.line - 1;
            line <= node.loc.end.line;
            line++
          )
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
              for (
                let line = comment.loc.start.line;
                line <= comment.loc.end.line;
                line++
              )
                commented.add(line);
          },
          TSAsExpression: check,
          TSTypeAssertion: check,
        };
      },
    },
    // Items 9 and 45: say why a suppressed unsafe assertion or any is valid.
    "require-disable-reason": {
      create: (context) => ({
        Program() {
          for (const comment of context.sourceCode.getAllComments()) {
            if (
              /^\s*(?:oxlint|eslint)-disable/.test(comment.value) &&
              !/\s--\s+\S/.test(comment.value)
            )
              context.report({
                loc: comment.loc,
                message: "Explain the suppression after ` -- `.",
              });
          }
        },
      }),
    },
  },
};

export default plugin;
