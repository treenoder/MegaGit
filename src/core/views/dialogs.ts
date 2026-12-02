import { DialogResult, DialogSpec } from '../host';

/**
 * Queue of preview dialogs. The IDE side only decides where a dialog is shown
 * (inside the Log view when it is big enough, otherwise in its own tab).
 */
export class DialogService {
  private seq = 0;
  private open = new Map<number, { spec: DialogSpec; resolve: (r: DialogResult | undefined) => void }>();

  constructor(private readonly present: (id: number, spec: DialogSpec) => void) {}

  show(spec: DialogSpec): Promise<DialogResult | undefined> {
    // Only one dialog at a time: a new one cancels the previous.
    for (const id of [...this.open.keys()]) this.result(id, undefined);
    const id = ++this.seq;
    return new Promise(resolve => {
      this.open.set(id, { spec, resolve });
      this.present(id, spec);
    });
  }

  /** The dialog that is waiting for an answer, if any. */
  current(): { id: number; spec: DialogSpec } | undefined {
    for (const [id, d] of this.open) return { id, spec: d.spec };
    return undefined;
  }

  result(id: number, result: DialogResult | undefined): void {
    const d = this.open.get(id);
    if (!d) return;
    this.open.delete(id);
    d.resolve(result ?? undefined);
  }

  cancelAll(): void {
    for (const id of [...this.open.keys()]) this.result(id, undefined);
  }
}
