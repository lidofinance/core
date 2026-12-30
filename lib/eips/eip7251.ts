import { ethers } from "hardhat";

import { EIP7251MaxEffectiveBalanceRequest__Mock } from "typechain-types";

import { impersonate, log } from "lib";

// https://github.com/ethereum/EIPs/blob/master/EIPS/eip-7251.md#execution-layer
export const EIP7251_ADDRESS = "0x0000BBdDc7CE488642fb579F8B00f3a590007251";
export const EIP7251_MIN_CONSOLIDATION_FEE = 1n;

const EIP7251_RUNTIME_BYTECODE =
  "0x3373fffffffffffffffffffffffffffffffffffffffe1460d35760115f54807fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff1461019a57600182026001905f5b5f82111560685781019083028483029004916001019190604d565b9093900492505050366060146088573661019a573461019a575f5260205ff35b341061019a57600154600101600155600354806004026004013381556001015f358155600101602035815560010160403590553360601b5f5260605f60143760745fa0600101600355005b6003546002548082038060021160e7575060025b5f5b8181146101295782810160040260040181607402815460601b815260140181600101548152602001816002015481526020019060030154905260010160e9565b910180921461013b5790600255610146565b90505f6002555f6003555b5f54807fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff141561017357505f5b6001546001828201116101885750505f61018e565b01600190035b5f555f6001556074025ff35b5f5ffd";

export const deployEIP7251ConsolidationRequestContract = async (): Promise<void> => {
  // Inject the byte-code directly at the fixed address.
  await ethers.provider.send("hardhat_setCode", [EIP7251_ADDRESS, EIP7251_RUNTIME_BYTECODE]);
};

export const deployEIP7251MaxEffectiveBalanceRequestContract = async (
  fee: bigint,
): Promise<EIP7251MaxEffectiveBalanceRequest__Mock> => {
  const eip7251Mock = await ethers.deployContract("EIP7251MaxEffectiveBalanceRequest__Mock");
  const eip7251MockAddress = await eip7251Mock.getAddress();

  await ethers.provider.send("hardhat_setCode", [EIP7251_ADDRESS, await ethers.provider.getCode(eip7251MockAddress)]);

  const contract = await ethers.getContractAt("EIP7251MaxEffectiveBalanceRequest__Mock", EIP7251_ADDRESS);
  await contract.mock__setFee(fee);

  return contract;
};

/**
 * Normalize the EIP-7251 system contract fee state on a fork.
 *
 * The excess counter (storage slot 0) frozen at the fork block sets an arbitrary
 * exponential consolidation fee. Zeroing it makes the fee deterministic (1 wei).
 */
export const normalizeEIP7251Excess = async (): Promise<void> => {
  await ethers.provider.send("hardhat_setStorageAt", [EIP7251_ADDRESS, ethers.toBeHex(0, 32), ethers.ZeroHash]);
};

export const ensureEIP7251MaxEffectiveBalanceRequestContractPresent = async (): Promise<void> => {
  const code = await ethers.provider.getCode(EIP7251_ADDRESS);

  if (code === "0x") {
    log.warning(`EIP7251 max effective balance request contract not found at ${EIP7251_ADDRESS}`);

    await deployEIP7251MaxEffectiveBalanceRequestContract(EIP7251_MIN_CONSOLIDATION_FEE);
    log.success("EIP7251 max effective balance request contract is present");
  }
};

export type EIP7251ConsolidationRequest = {
  address: string; // hex string, 0x-prefixed
  sourcePubkey: string; // hex string, 0x-prefixed
  targetPubkey: string; // hex string, 0x-prefixed
};

// Pop consolidation requests from queue, update fee accumulator.
// Reads as many requests as available from the queue, until the max consolidation request per
// block is reached. The requests are returned as a contiguous array of bytes
export const readConsolidationRequests = async (): Promise<EIP7251ConsolidationRequest[]> => {
  const sysAddress = await impersonate("0xfffffffffffffffffffffffffffffffffffffffe", 999999999999999999999999999n);

  // Use a call to get the return data (simulate the transaction)
  const callResult: string = await ethers.provider.call({
    to: EIP7251_ADDRESS,
    from: await sysAddress.getAddress(),
    value: 0,
    data: "0x",
  });

  // Send a transaction
  await sysAddress.sendTransaction({
    to: EIP7251_ADDRESS,
    value: 0,
  });

  if (!callResult || callResult === "0x") return [];

  const buf = Buffer.from(callResult.slice(2), "hex");
  const REQUEST_SIZE = 116;
  const requests: EIP7251ConsolidationRequest[] = [];
  for (let i = 0; i + REQUEST_SIZE <= buf.length; i += REQUEST_SIZE) {
    const chunk = buf.subarray(i, i + REQUEST_SIZE);
    const address = "0x" + chunk.subarray(0, 20).toString("hex");
    const sourcePubkey = "0x" + chunk.subarray(20, 68).toString("hex");
    const targetPubkey = "0x" + chunk.subarray(68, 116).toString("hex");
    requests.push({ address, sourcePubkey, targetPubkey });
  }

  return requests;
};
