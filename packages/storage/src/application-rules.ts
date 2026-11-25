import type { DatabaseSync } from 'node:sqlite';
import type { ModelDocument } from '@xtea/model';
import { RuleExecution } from './application-rule-execution';

export function evaluateLoginScript(db: DatabaseSync, document: ModelDocument, ownerless = false) {
  const rules = ownerless
    ? RuleExecution.forOwnerlessLogin(db, document)
    : new RuleExecution(db, document);
  try {
    rules.run(
      document.scripts.filter(
        (script) => script.event === 'LoginScript' && script.attributes.Hold !== 'T',
      ),
      'LoginScript',
    );
  } finally {
    rules.close();
  }
}
