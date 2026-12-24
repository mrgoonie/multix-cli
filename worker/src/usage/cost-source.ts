/** The part of an account's ledger the media library reads costs from: over RPC, or in the ledger's own object. */

import type { LedgerCoverage, ReceiptPage } from "./cost-receipts.js";

export interface SettledUsage {
  costReceipts(from: number, to: number, cursor: string | null): Promise<ReceiptPage>;
  costReceiptsOf(runIds: string[]): Promise<ReceiptPage>;
  costCoverage(runIds: string[]): Promise<LedgerCoverage>;
}
