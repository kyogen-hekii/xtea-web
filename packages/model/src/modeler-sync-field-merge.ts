import type { ModelField } from './application';

/** Merge independent prose groups without splitting canonical and mirrored XML
 * attributes. Treat everything else (including type/domain) as one unit. */
export function mergeIndependentFieldEdits(
  local: ModelField,
  candidate: ModelField,
  upstream: ModelField,
  localBase: ModelField,
  upstreamBase: ModelField,
  same: (a: unknown, b: unknown) => boolean,
): ModelField | undefined {
  function parts(field: ModelField) {
    const {
      name,
      description,
      attributes: { Name, Descriptions, ...attributes },
      ...rest
    } = field;
    return {
      name: { name, Name },
      description: { description, Descriptions },
      shape: { ...rest, attributes },
    };
  }
  const l = parts(local),
    n = parts(candidate),
    u = parts(upstream),
    lb = parts(localBase),
    ub = parts(upstreamBase);
  const sides = new Map<keyof typeof l, boolean>();
  for (const key of ['name', 'description', 'shape'] as const) {
    const localEdit = !same(l[key], lb[key]);
    const upstreamEdit = !same(u[key], ub[key]);
    if (localEdit && upstreamEdit && !same(l[key], n[key])) return;
    sides.set(key, upstreamEdit);
  }
  const { name, Name } = sides.get('name') ? n.name : l.name;
  const { description, Descriptions } = sides.get('description') ? n.description : l.description;
  const shape = sides.get('shape') ? n.shape : l.shape;
  return {
    ...shape,
    name,
    description,
    attributes: {
      ...shape.attributes,
      ...(Name !== undefined ? { Name } : {}),
      ...(Descriptions !== undefined ? { Descriptions } : {}),
    },
  };
}
