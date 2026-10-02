import { newFunction, type ApplicationDefinition } from '@xtea/model';
import { sessionFixture } from './session';

/** The document/function IDs are fixture data, never runtime dispatch keys. */
export function sessionOffsetFixture(prefix = 'OFFSET'): ApplicationDefinition {
  const definition = sessionFixture(prefix);
  const doc = definition.documents[0]!;
  doc.scripts[0]!.text = `session.setAttribute('Cutoff', session.getOffsetDateTime('2028-02-28', 2359, 2).slice(0,10));`;
  const launch = newFunction(prefix + '_RUN', doc.tables[0]!, 'XF000');
  launch.name = '日時を計算';
  launch.scripts = [
    {
      id: 'offset-execute',
      name: '日時の加算',
      event: 'execute',
      phase: '',
      attributes: { UnknownImportedOption: 'keep' },
      text: `session.setAttribute('OffsetResult', session.getOffsetDateTime('2028-02-28', '23:59', 2));`,
    },
  ];
  doc.functions.push(launch);
  return definition;
}
