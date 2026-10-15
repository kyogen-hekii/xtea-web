import type { DefinitionIssue, ModelDocument } from "./application";
import { classifyModelRelation } from "./model-relations";

/** Shared Modeler diagnostics, not another type inference implementation. M10 owns classification.
 * Defect identities describe independent constraints/members. Display wording and other members'
 * bindings must never determine whether an imported defect has survived an incremental repair.
 */
export function relationshipDefinitionProblems(
  document: ModelDocument,
): DefinitionIssue[] {
  if (document.kind !== "design") return [];
  const issues: DefinitionIssue[] = [];
  for (const relation of document.relationships) {
    const endpoints = [
      relation.from,
      relation.attributes.TableKey1ID ?? "",
      relation.to,
      relation.attributes.TableKey2ID ?? "",
    ];
    const issue = (
      rule: string,
      message: string,
      member: string[] = [],
      severity: "error" | "warning" = "error",
    ) =>
      issues.push({
        document: document.id,
        target: relation.id,
        severity,
        message,
        constraint: {
          kind: "relationship",
          identity: [document.id, relation.id, ...endpoints, rule, ...member],
        },
      });
    if (!["FAMILY", "REFFER", "SUBTYPE"].includes(relation.type)) {
      issue(
        "unsupported-type",
        `関連の未対応種別を保持しています: ${relation.type}`,
        [relation.type],
        "warning",
      );
      continue;
    }
    const context = `関連 ${relation.from} #${relation.attributes.TableKey1ID ?? ""} → ${relation.to} #${relation.attributes.TableKey2ID ?? ""}: `;
    if (
      document.relationships.filter((item) => item.id === relation.id)
        .length !== 1
    )
      issue(
        "duplicate-id",
        "関連IDが重複しています。関連IDを一意にしてください。",
      );
    const classified = classifyModelRelation(
      { ...document, relationships: [] },
      relation.from,
      relation.attributes.TableKey1ID ?? "",
      relation.to,
      relation.attributes.TableKey2ID ?? "",
    );
    if (!classified.type) {
      for (const problem of classified.problems) {
        const member = [
          String(problem.side ?? ""),
          problem.field ?? "",
          problem.domain ?? "",
        ];
        const detail = problem.side
          ? `端点${problem.side}${problem.field ? ` 項目 ${problem.field}` : ""}${problem.domain ? ` (${problem.domain})` : ""}: `
          : "";
        issue(
          problem.rule,
          context +
            detail +
            problem.message +
            " 端点キー・項目数・データタイプの対応を確認してください。",
          member,
        );
      }
      continue;
    }
    if (classified.type !== relation.type)
      issue(
        "declared-type",
        context +
          `種別 ${relation.type} とキー構成が一致しません（${classified.type}）。キーまたは関連定義を確認してください。`,
        [relation.type, classified.type],
      );
    if (
      classified.endpoints?.from !== relation.from ||
      classified.endpoints?.to !== relation.to
    )
      issue(
        "declared-direction",
        context + "保存された関連の方向が端点キーの意味と一致しません。",
      );
    const expectedPairs =
      classified.endpoints?.from === relation.from
        ? classified.pairs
        : classified.pairs.map((pair) => ({
            ...pair,
            from: pair.to,
            to: pair.from,
          }));
    const pairs = relation.mapping?.pairs;
    if (
      pairs &&
      (pairs.length !== classified.pairs.length ||
        expectedPairs.some(
          (expected) =>
            pairs.filter(
              (pair) =>
                pair.from === expected.from &&
                pair.to === expected.to &&
                pair.domainId === expected.domainId,
            ).length !== 1,
        ))
    )
      issue(
        "stored-mapping",
        context +
          "保存済み項目対応がキー・データタイプと一致しません。対応を確認してください。",
      );
    const source = document.tables.find((table) => table.id === relation.from)!;
    const target = document.tables.find((table) => table.id === relation.to)!;
    for (const pair of expectedPairs) {
      const a = source.fields.find((field) => field.id === pair.from)!;
      const b = target.fields.find((field) => field.id === pair.to)!;
      for (const property of ["type", "size", "scale"] as const)
        if (a[property] !== b[property])
          issue(
            `physical-${property}`,
            context +
              `項目 ${a.id} → ${b.id}: 型・桁・小数が一致しません (${a.type}/${a.size}/${a.scale} → ${b.type}/${b.size}/${b.scale})。共有データタイプと項目を確認してください。`,
            [a.id, b.id, pair.domainId],
          );
    }
  }
  return issues;
}

/** Existing imported defects may remain or be repaired, but cannot exempt a different member,
 * domain or relationship. Match the multiset of structured identities, never display messages.
 */
export function relationshipWriteProblems(
  previous: ModelDocument | undefined,
  next: ModelDocument,
): string[] {
  const before = previous
    ? relationshipDefinitionProblems(previous).filter(
        (issue) => issue.severity === "error",
      )
    : [];
  return relationshipDefinitionProblems(next)
    .filter((issue) => {
      if (issue.severity !== "error") return false;
      const index = before.findIndex(
        (old) =>
          JSON.stringify(old.constraint) === JSON.stringify(issue.constraint),
      );
      if (index < 0) return true;
      before.splice(index, 1);
      return false;
    })
    .map((issue) => `${issue.target}: ${issue.message}`);
}
