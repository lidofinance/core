// SPDX-FileCopyrightText: 2026 Lido <info@lido.fi>
// SPDX-License-Identifier: GPL-3.0

// See contracts/COMPILERS.md
// solhint-disable-next-line lido/fixed-compiler-version
pragma solidity ^0.8.25;

/// @dev The proxy of the staking modules (CSM, CSM 0x02, CMv2). Its `proxy__upgradeToAndCall` has no `forceCall`
///      flag, so the selector differs from the one of the core proxy.
interface IOssifiableProxyV2 {
    function proxy__upgradeToAndCall(address newImplementation, bytes calldata setupCalldata) external;
}
