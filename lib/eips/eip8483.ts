// Test support pinned to ethereum/sys-asm ff99c158 (PR 64): addresses and bytecode.
import { ethers } from "hardhat";

import { impersonate, log } from "lib";

export const EIP8483_ADDRESS = "0x49712d0f0EB49256e45299F9b50F1Df6080A8483";
export const EIP8483_VERIFIER_ADDRESS = "0xF6CC809047689a1aDf3cee4F53D6F1aA980c8483";

const EIP8483_RUNTIME =
  "0x3373fffffffffffffffffffffffffffffffffffffffe1461015a573461021f575f547fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff1461021f573661095a146064573660801861021f5760303561021f575f610113565b6030351561021f577fb9052fef9c1d7bf181bb4b7cc035611927d16315c98efa9cb0ab1b20d9ce53335f524660205260585f60403760985f2060e45263de8f50a160e01b5f52606060045260c0602452610120604452602860645260286030608437602860c4526108d8610124526108d860826101443760205f610a245f73f6cc809047689a1adf3cee4f53d6f1aa980c84835afa153d602018175f516001181761021f5760803560f01c60f01b5b600354806005026004019133178255906001015f3581556001016020358155600101604035815560010160603590553360601b5f5260825f60143760965fa0600101600355005b366101fa57600354600254808203806104001161017657506104005b5f5b8181146101d4578281016005026004018160960281548060601b8252805f1a826095015360011a816094015360140181600101548152602001816002015481526020018160030154815260200190600401549052600101610178565b91018092146101e657906002556101f1565b90505f6002555f6003555b5f5f556096025ff35b7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff5f55005b5f5ffd";

const EIP8483_VERIFIER_RUNTIME =
  "0x345f3560e01c63de8f50a1181736610a2418176004356060181760243560c0181760443561012018176064356028181760c43560281817610124356108d8181760ac3560401c1761010c3560401c17610a1c3560c01c1715605e575f5ffd5b6101443560e01c610148355f526084358060145260601c60601b6098356028527e126c65616e584d53533a3136302d7631000000000000000000000000000000603c5260e435605052610104358260a01b1760705290607c5f208060601c7333333333333333333333333333333333333333338160021c81169116018060041c01730f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f1673010101010101010101010101010101010101010102600c1a60a01461011d575f5f5260205ff35b8160101c83178260f01b815f5280600260b01b176020528160505280600160b01b176070528160a0528060c05261011052620100001760f0525f5f5b828160021c1a8060011c8116918361015c0135836040166101aa578260801661019e57826040166101915760ca528060c553603e60a0205b607a5280607553603e6050205b602a5280602553603e5f205b8461011a0152600101836101700135836010166101f757826020166101eb57826010166101de5760ca528060c553603e60a0205b607a5280607553603e6050205b602a5280602553603e5f205b8461012e0152600101836101840135836004166102445782600816610238578260041661022b5760ca528060c553603e60a0205b607a5280607553603e6050205b602a5280602553603e5f205b84610142015260010183610198013583600116610291578260021661028557826001166102785760ca528060c553603e60a0205b607a5280607553603e6050205b602a5280602553603e5f205b8461015601526001019150509060500190806050186101595750505061066a60f0209162020000175f5260015b8160011c8060b01b8260d01b17602052916001166014029283602a185291603e1882601402610788016014913760525f2091600101806021186102be5750506098351860601c155f5260205ff3";

const ensureContractPresent = async (address: string, runtime: string) => {
  if ((await ethers.provider.getCode(address)) === "0x") {
    log.warning(`EIP8483 contract not found at ${address}`);

    await ethers.provider.send("hardhat_setCode", [address, runtime]);
    log.success("EIP8483 contract is present");
  }

  if ((await ethers.provider.getCode(address)) !== runtime) {
    throw new Error(`Unexpected EIP8483 code at ${address}`);
  }
};

export const ensureEIP8483PQRegistrationRequestContractPresent = async (): Promise<void> => {
  await ensureContractPresent(EIP8483_VERIFIER_ADDRESS, EIP8483_VERIFIER_RUNTIME);
  await ensureContractPresent(EIP8483_ADDRESS, EIP8483_RUNTIME);

  // A fork can hold queued requests, which would be dequeued ahead of those of a test
  for (const slot of [2, 3]) {
    await ethers.provider.send("hardhat_setStorageAt", [EIP8483_ADDRESS, ethers.toBeHex(slot, 32), ethers.ZeroHash]);
  }
};

export type EIP8483PQRegistrationRequest = {
  address: string; // hex string, 0x-prefixed
  blsPubkey: string; // hex string, 0x-prefixed
  pqData: string; // hex string, 0x-prefixed
  sweepThreshold: number;
};

// Dequeues up to the per-block maximum, as the system call at the end of a block does.
export const readPQRegistrationRequests = async (
  requestContract = EIP8483_ADDRESS,
): Promise<EIP8483PQRegistrationRequest[]> => {
  const sysAddress = await impersonate("0xfffffffffffffffffffffffffffffffffffffffe", 999999999999999999999999999n);

  const callResult = await ethers.provider.call({ to: requestContract, from: sysAddress.address, data: "0x" });

  await (await sysAddress.sendTransaction({ to: requestContract })).wait();

  const buf = Buffer.from(callResult.slice(2), "hex");
  const REQUEST_SIZE = 150;
  const requests: EIP8483PQRegistrationRequest[] = [];
  for (let i = 0; i + REQUEST_SIZE <= buf.length; i += REQUEST_SIZE) {
    const chunk = buf.subarray(i, i + REQUEST_SIZE);
    const address = "0x" + chunk.subarray(0, 20).toString("hex");
    const blsPubkey = "0x" + chunk.subarray(20, 68).toString("hex");
    const pqData = "0x" + chunk.subarray(68, 148).toString("hex");
    const sweepThreshold = chunk.readUInt16LE(148);
    requests.push({ address, blsPubkey, pqData, sweepThreshold });
  }

  return requests;
};
