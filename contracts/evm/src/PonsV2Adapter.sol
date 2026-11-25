// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IPonsV2LaunchFactory} from "./IPonsLaunchFactories.sol";
import {ITokenFactoryAdapter} from "./ITokenFactoryAdapter.sol";

/// @title PonsV2Adapter
/// @notice Tells `DropFactoryV7` whether a token was launched by the Pons V2 factory.
///         `docs/SPEC.md` R12.1 to R12.7 and R12.27.
/// @dev Read only. No owner, no storage, no `receive`, no funds, R12.4. The factory is fixed at
///      deploy. A yes is enough because the factory writes `exists` only for a token it has just
///      created from its fixed token code, R12.28.
contract PonsV2Adapter is ITokenFactoryAdapter {
    /// @dev R12.27. The constructor got the zero address.
    error ZeroAddress();
    /// @dev R12.7. `getTokenDeployer` for a token this factory did not launch.
    error NotFromFactory(address token);

    /// @notice The wrapped Pons V2 factory.
    IPonsV2LaunchFactory public immutable FACTORY;

    /// @param factory_ the Pons V2 factory.
    constructor(address factory_) {
        if (factory_ == address(0)) revert ZeroAddress();
        FACTORY = IPonsV2LaunchFactory(factory_);
    }

    /// @inheritdoc ITokenFactoryAdapter
    /// @dev R12.27. False for an unknown token, never a revert.
    function isTokenFromFactory(address token) external view returns (bool) {
        return FACTORY.getLaunchedToken(token).exists;
    }

    /// @inheritdoc ITokenFactoryAdapter
    /// @dev R12.5 and R12.7. The launch deployer, never the fee recipient.
    function getTokenDeployer(address token) external view returns (address) {
        IPonsV2LaunchFactory.LaunchedToken memory record = FACTORY.getLaunchedToken(token);
        if (!record.exists) revert NotFromFactory(token);
        return record.deployer;
    }
}
