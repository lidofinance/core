import { TransactionReceipt } from "ethers";
import { ethers } from "hardhat";

/**
 * Returns the execution gas of a mined transaction.
 *
 * From Amsterdam the receipt also counts state gas (EIP-8037), and the EIP-7825 cap of 2^24 bounds execution
 * gas only. A node that splits the two reports `executionGasUsed` in the call tracer. Without the split the
 * receipt is returned: before Amsterdam it holds execution gas only.
 */
export async function getExecutionGasUsed(receipt: Pick<TransactionReceipt, "hash" | "gasUsed">): Promise<bigint> {
  try {
    const trace = await ethers.provider.send("debug_traceTransaction", [
      receipt.hash,
      { tracer: "callTracer", tracerConfig: { onlyTopCall: true } },
    ]);
    if (trace?.executionGasUsed !== undefined) {
      return BigInt(trace.executionGasUsed);
    }
  } catch {
    // The node has no call tracer, as Hardhat before 2.30.0
  }
  return receipt.gasUsed;
}
