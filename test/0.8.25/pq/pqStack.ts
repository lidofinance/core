import { ethers } from "hardhat";

import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

import { ensureEIP8483PQRegistrationRequestContractPresent } from "lib";

import { deployPQVault } from "test/0.8.9/withdrawalVault/pqRegistrations";
import { deployLidoLocator, updateLidoLocatorImplementation } from "test/deploy";

export const deployPQStack = async (admin: HardhatEthersSigner) => {
  await ensureEIP8483PQRegistrationRequestContractPresent();

  const locator = await deployLidoLocator();
  const gateway = await ethers.deployContract("PQRequestGateway", [admin, locator]);
  const vault = await deployPQVault(await gateway.getAddress());
  await updateLidoLocatorImplementation(await locator.getAddress(), { withdrawalVault: await vault.getAddress() });

  return { locator, gateway, vault };
};
