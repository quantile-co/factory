export default {
  meta: { name: "factory" },
  rules: {
    "no-enum": {
      create(context) {
        return {
          TSEnumDeclaration(node) {
            context.report({
              node,
              message: "Use a literal union instead of an enum.",
            });
          },
        };
      },
    },
    "no-literal-type-assertions": {
      create(context) {
        return {
          "TSAsExpression, TSTypeAssertion"(node) {
            const type = node.typeAnnotation;
            if (
              type.type === "TSTypeReference" &&
              type.typeName.name === "const"
            )
              return;
            if (
              ["ObjectExpression", "ArrayExpression"].includes(
                node.expression.type,
              )
            ) {
              context.report({
                node,
                message: "Use an annotation or satisfies for this literal.",
              });
            }
          },
        };
      },
    },
  },
};
