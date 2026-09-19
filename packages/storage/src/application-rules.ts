import type { DatabaseSync } from 'node:sqlite';
import type { ModelDocument } from '@xtea/model';
import { RuleExecution } from './application-rule-execution';

export function evaluateLoginScript(db: DatabaseSync, document: ModelDocument) {
  const rules = new RuleExecution(db, document);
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
