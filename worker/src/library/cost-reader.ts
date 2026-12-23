/** Reads the ledger's receipts of some runs and divides them between the files of the library. */

import { type CostReceipt, MAX_RECEIPT_PAGE, type ReceiptPage } from "../usage/cost-receipts.js";
import type { SettledUsage } from "../usage/cost-source.js";
import type { AccountLibraryStub } from "./account-library.js";
import { type CostPart, allocate } from "./cost-allocation.js";
import { LibraryError } from "./library-errors.js";

/** Runs one report reads; a longer period says that it is cut off. */
const MAX_RECEIPTS = 10 * MAX_RECEIPT_PAGE;

export interface Costs {
  parts: CostPart[];
  receipts: CostReceipt[];
  /** The project a part counts for: that of the file, or the one the run was labelled with. */
  projectOf(part: CostPart): string | null;
  truncated: boolean;
}

export class CostReader {
  constructor(
    private readonly index: Pick<AccountLibraryStub, "costFiles">,
    /** The account's ledger; undefined on a server without one. */
    private readonly source: SettledUsage | undefined,
  ) {}

  get ledger(): SettledUsage {
    if (this.source) return this.source;
    throw new LibraryError("unavailable", "This server keeps no usage records, so no costs");
  }

  get available(): boolean {
    return this.source !== undefined;
  }

  private async allocated(pages: ReceiptPage[], truncated: boolean): Promise<Costs> {
    const receipts = pages.flatMap((page) => page.receipts);
    const runs = pages.flatMap((page) => page.runs);
    const labels = [...new Set(receipts.flatMap(({ project }) => (project ? [project] : [])))];
    const ids = [...new Set(runs.map(({ id }) => id))];
    const found = await this.index.costFiles(ids, labels);
    return {
      parts: allocate(receipts, runs, found.runs),
      receipts,
      projectOf: ({ file, receipt: { project } }) =>
        file ? file.projectId : ((project && found.labels[project]) ?? null) || null,
      truncated,
    };
  }

  async period(from: number, to: number): Promise<Costs> {
    const { ledger } = this;
    const pages: ReceiptPage[] = [];
    let cursor: string | null = null;
    do {
      const page: ReceiptPage = await ledger.costReceipts(from, to, cursor);
      pages.push(page);
      cursor = page.next;
    } while (cursor && pages.length * MAX_RECEIPT_PAGE < MAX_RECEIPTS);
    return this.allocated(pages, cursor !== null);
  }

  async ofRuns(ids: string[]): Promise<Costs> {
    return this.allocated([await this.ledger.costReceiptsOf(ids)], false);
  }
}
