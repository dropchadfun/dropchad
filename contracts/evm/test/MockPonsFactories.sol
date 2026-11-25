// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IPonsV1LaunchFactory, IPonsV2LaunchFactory} from "../src/IPonsLaunchFactories.sol";

/// @notice A Pons V1 factory that answers `getLaunchedToken` from records the test sets.
/// @dev The 13 field V1 record, `deployer` field 2, `exists` field 12.
contract MockPonsV1Factory is IPonsV1LaunchFactory {
    mapping(address => LaunchedToken) internal _records;

    function setRecord(address token, LaunchedToken memory record) external {
        _records[token] = record;
    }

    function getLaunchedToken(address token) external view returns (LaunchedToken memory) {
        return _records[token];
    }
}

/// @notice A Pons V2 factory that answers `getLaunchedToken` from records the test sets.
/// @dev The 15 field V2 record, `deployer` field 3, `exists` field 15.
contract MockPonsV2Factory is IPonsV2LaunchFactory {
    mapping(address => LaunchedToken) internal _records;

    function setRecord(address token, LaunchedToken memory record) external {
        _records[token] = record;
    }

    function getLaunchedToken(address token) external view returns (LaunchedToken memory) {
        return _records[token];
    }
}
