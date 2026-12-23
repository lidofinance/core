import { ethers } from "hardhat";

import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

import {
  certainAddress,
  EIP7002_ADDRESS,
  EIP7251_ADDRESS,
  EIP8483_ADDRESS,
  ensureEIP8483PQRegistrationRequestContractPresent,
  proxify,
} from "lib";

import { deployLidoLocator, updateLidoLocatorImplementation } from "test/deploy";

const deployPQVault = async (admin: HardhatEthersSigner, gateway: string) => {
  const impl = await ethers.deployContract("WithdrawalVault", [
    certainAddress("lido"),
    certainAddress("treasury"),
    certainAddress("triggerableWithdrawalsGateway"),
    certainAddress("consolidationGateway"),
    EIP7002_ADDRESS,
    EIP7251_ADDRESS,
    gateway,
    EIP8483_ADDRESS,
  ]);
  const [vault] = await proxify({ impl, admin });
  await vault.initialize();
  return vault;
};

export const deployPQStack = async (admin: HardhatEthersSigner, pauser: HardhatEthersSigner) => {
  await ensureEIP8483PQRegistrationRequestContractPresent();

  const locator = await deployLidoLocator();
  const gateway = await ethers.deployContract("PQRequestGateway", [admin, locator]);
  const vault = await deployPQVault(admin, await gateway.getAddress());
  await updateLidoLocatorImplementation(await locator.getAddress(), { withdrawalVault: await vault.getAddress() });

  await gateway.grantRole(await gateway.PAUSE_ROLE(), pauser);
  await gateway.grantRole(await gateway.RESUME_ROLE(), admin);

  return { locator, gateway, vault };
};
