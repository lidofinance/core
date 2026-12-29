import { TransactionReceipt } from "ethers";
import { ethers } from "hardhat";

import { log } from "lib/log";

export type GasUsage = {
  // The receipt gas: from Amsterdam it is execution gas plus state gas
  total: bigint;
  // The gas that the EIP-7825 cap of 2^24 bounds
  execution: bigint;
  // The state gas of EIP-8037, when the node reports the split
  state?: bigint;
};

type CallTrace = {
  executionGasUsed?: string | number;
  regularGasUsed?: string | number;
  stateGasUsed?: string | number;
};

// Hardhat before 2.30.0 supports only the default tracer, and it runs no Amsterdam rules
const NO_CALL_TRACER = "only supports the default tracer";

/**
 * Returns the gas of a mined transaction split into execution gas and state gas.
 *
 * From Amsterdam the receipt also counts state gas (EIP-8037), and the EIP-7825 cap of 2^24 bounds execution
 * gas only. The call tracer reports the split as `executionGasUsed` (EDR, reth) or `regularGasUsed` (geth),
 * with `stateGasUsed`. Before Amsterdam it reports no split, and the receipt holds execution gas only.
 */
export async function getGasUsage(receipt: Pick<TransactionReceipt, "hash" | "gasUsed">): Promise<GasUsage> {
  let trace: CallTrace | undefined;
  try {
    trace = await ethers.provider.send("debug_traceTransaction", [
      receipt.hash,
      { tracer: "callTracer", tracerConfig: { onlyTopCall: true } },
    ]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.includes(NO_CALL_TRACER)) {
      log.warning(`No call trace for ${receipt.hash}, so its gas is taken from the receipt:`, message);
    }
  }

  const execution = trace?.executionGasUsed ?? trace?.regularGasUsed;
  if (execution === undefined) {
    return { total: receipt.gasUsed, execution: receipt.gasUsed };
  }
  return {
    total: receipt.gasUsed,
    execution: BigInt(execution),
    state: trace?.stateGasUsed === undefined ? undefined : BigInt(trace.stateGasUsed),
  };
}

/**
 * Returns the execution gas of a mined transaction, see `getGasUsage`.
 */
export async function getExecutionGasUsed(receipt: Pick<TransactionReceipt, "hash" | "gasUsed">): Promise<bigint> {
  return (await getGasUsage(receipt)).execution;
}
