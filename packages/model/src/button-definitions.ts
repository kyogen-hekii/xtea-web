import {
  modelButtonSchema,
  type ModelButton,
  type ModelDocument,
  type ModelFunction,
} from './application';
import type { XmlNode } from './legacy';

let previousTree = '';
let previousRoot: XmlNode | undefined;

/** Older Web projections kept the XML but omitted button metadata. Recover unchanged entries only. */
export function buttonDefinitions(
  document: ModelDocument,
  fn: ModelFunction,
  detailIndex?: number,
): ModelButton[] {
  const buttons = detailIndex === undefined ? fn.buttons : fn.details[detailIndex]!.buttons;
  if (
    !document.sourceTree ||
    buttons.every(
      (button) => button.attributes || button.number !== undefined || button.position !== undefined,
    )
  )
    return buttons;
  try {
    if (previousTree !== document.sourceTree) {
      previousTree = document.sourceTree;
      previousRoot = undefined;
      previousRoot = JSON.parse(document.sourceTree) as XmlNode;
    }
    let node = previousRoot?.children?.find(
      (node) => node.name === 'Function' && node.attributes.ID === fn.id,
    );
    if (detailIndex !== undefined)
      node = node?.children?.find(
        (node) => node.name === 'Detail' && node.id === fn.details[detailIndex]!.id,
      );
    const originals =
      node?.children
        ?.filter((node) => node.name === 'Button')
        .sort((a, b) => Number(a.attributes.Order ?? 0) - Number(b.attributes.Order ?? 0)) ?? [];
    return buttons.map((button, index) => {
      if (button.attributes || button.number !== undefined || button.position !== undefined)
        return button;
      const source = originals[index]?.attributes;
      if (
        !source ||
        button.caption !== (source.Caption ?? '') ||
        button.action !== (source.Action ?? '')
      )
        return button;
      const position =
        source.Position === undefined
          ? undefined
          : source.Position.trim()
            ? Number(source.Position)
            : NaN;
      if (position !== undefined && (!Number.isInteger(position) || position < 0 || position > 6))
        return button;
      const restored = modelButtonSchema.safeParse({
        ...button,
        ...(source.Number === undefined ? {} : { number: source.Number }),
        ...(position === undefined ? {} : { position }),
        attributes: { ...source },
      });
      return restored.success ? restored.data : button;
    });
  } catch {
    return buttons;
  }
}
