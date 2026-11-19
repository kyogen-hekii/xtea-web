import type { CheckListDialog } from '@xtea/model';
import { terminalHostError } from './errors';

/** Session-owned dialog data, separate from rollbackable business/session attributes. */
export class CheckList {
  private rows = new Map<string, string>();
  private initial = new Set<string>();
  private selected = '';
  private direction = 0;
  private displayedCount = 0;
  private width = 300;

  clear() {
    this.rows.clear();
    this.initial.clear();
  }

  operation(method: string, args: unknown[]): unknown {
    const text = (index: number, limit = 1000) => {
      const value = args[index];
      if (typeof value !== 'string' || value.length > limit)
        throw terminalHostError(new Error('チェックリストの文字列・長さを確認してください。'));
      return value;
    };
    switch (method) {
      case 'clear':
        this.clear();
        return null;
      case 'addRow': {
        // Java String.trim strips U+0000..U+0020, not all Unicode whitespace.
        // eslint-disable-next-line no-control-regex -- Match the original Java trim contract.
        const key = text(0, 128).replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, '');
        const label = text(1);
        if (![...this.rows.values()].includes(key)) {
          this.rows.set(label, key);
          if (args[2]) this.initial.add(key);
        }
        return null;
      }
      case 'sortList':
        this.direction = args[0] === false ? -1 : 1;
        return null;
      case 'setWidth': {
        const width = args[0];
        if (
          typeof width !== 'number' ||
          !Number.isInteger(width) ||
          width <= 0 ||
          width > 2147483647
        )
          throw terminalHostError(new Error('チェックリストの幅は正の整数で指定してください。'));
        this.width = width;
        return null;
      }
      case 'getRowCount':
        // Distributed 1.3.36 counts the last displayed list; pinned 1.3.34 counts pending rows.
        return this.displayedCount;
      case 'setListSelected':
        this.initial = new Set(text(0, Infinity).split(';').filter(Boolean));
        return null;
      case 'getListSelected':
        return this.selected;
      case 'isSelected':
        return this.selected.split(';').filter(Boolean).includes(text(0, 128));
      default:
        throw terminalHostError(new Error('未対応のCheckListDialog APIです: ' + method));
    }
  }

  request(title: unknown): CheckListDialog {
    if (typeof title !== 'string' || title.length > 1000)
      throw terminalHostError(new Error('チェックリストのタイトルを確認してください。'));
    this.selected = '';
    const entries = [...this.rows];
    if (this.direction) entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0) * this.direction);
    this.displayedCount = entries.length;
    return {
      kind: 'checklist',
      title,
      width: this.width,
      message: '',
      options: [],
      fields: [],
      rows: entries.map(([label, key]) => ({ key, label, selected: this.initial.has(key) })),
    };
  }

  accept(dialog: CheckListDialog, checked: string[], cancel: boolean) {
    if (!cancel) {
      // Original returns display order and only inserts ';' after a nonempty prefix.
      const keys = new Set(checked);
      for (const row of dialog.rows)
        if (keys.has(row.key)) this.selected += (this.selected ? ';' : '') + row.key;
    }
    this.clear();
    return this.selected ? 0 : -1;
  }
}
