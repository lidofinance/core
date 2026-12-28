import { ethers } from "hardhat";

async function findDevelopmentClient(): Promise<string | undefined> {
  const clientVersion = await ethers.provider.send("web3_clientVersion");

  if (typeof clientVersion !== "string") {
    throw new Error("Failed to retrieve client version!");
  }

  return ["hardhat", "anvil"].find((client) => clientVersion.toLowerCase().includes(client));
}

/** Hardhat and Anvil can impersonate accounts, a live network cannot. */
export async function isDevelopmentNode(): Promise<boolean> {
  return (await findDevelopmentClient()) !== undefined;
}

export async function getNetworkName(): Promise<string> {
  const client = await findDevelopmentClient();
  if (!client) throw new Error("Unexpected client!");
  return client;
}
