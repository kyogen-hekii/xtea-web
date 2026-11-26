import type { DatabaseSync } from 'node:sqlite';
import type { ModelDocument } from '@xtea/model';
import { RuleExecution } from './application-rule-execution';

export function loginScriptSources(document: ModelDocument) {
  return document.scripts.filter(
    (script) => script.event === 'LoginScript' && script.attributes.Hold !== 'T',
  );
}

export function evaluateLoginScript(
  db: DatabaseSync,
  document: ModelDocument,
  ownerless = false,
  independent?: Parameters<RuleExecution['bindIndependentOperators']>[0],
) {
  const rules = ownerless
    ? RuleExecution.forOwnerlessLogin(db, document)
    : new RuleExecution(db, document);
  if (independent) rules.bindIndependentOperators(independent);
  try {
    rules.run(loginScriptSources(document), 'LoginScript');
  } finally {
    rules.close();
  }
}
