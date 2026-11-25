// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";

import {IPonsV1LaunchFactory, IPonsV2LaunchFactory} from "../src/IPonsLaunchFactories.sol";
import {ITokenFactoryAdapter} from "../src/ITokenFactoryAdapter.sol";
import {PonsV1Adapter} from "../src/PonsV1Adapter.sol";
import {PonsV2Adapter} from "../src/PonsV2Adapter.sol";
import {MockPonsV1Factory, MockPonsV2Factory} from "./MockPonsFactories.sol";

/// @title PonsAdapters
/// @notice Unit tests for `PonsV1Adapter` and `PonsV2Adapter`.
///         Mock factories return the two record shapes; every other field is set to a
///         value that is not the answer, so a wrong field position fails.
contract PonsAdapters is Test {
    MockPonsV1Factory internal v1Factory;
    MockPonsV2Factory internal v2Factory;
    PonsV1Adapter internal v1;
    PonsV2Adapter internal v2;

    address internal tokenA = makeAddr("token a");
    address internal tokenB = makeAddr("token b");
    address internal creator = makeAddr("creator");
    address internal feeWallet = makeAddr("fee wallet");
    address internal other = makeAddr("other");

    function setUp() public {
        v1Factory = new MockPonsV1Factory();
        v2Factory = new MockPonsV2Factory();
        v1 = new PonsV1Adapter(address(v1Factory));
        v2 = new PonsV2Adapter(address(v2Factory));
    }

    // -----------------------------------------------------------------------
    // V2
    // -----------------------------------------------------------------------

    function test_V2_TrueForItsOwnToken() public {
        v2Factory.setRecord(tokenA, _v2Record(tokenA, true));
        assertTrue(v2.isTokenFromFactory(tokenA));
    }

    function test_V2_FalseForAnUnknownToken_NoRevert() public view {
        assertFalse(v2.isTokenFromFactory(tokenB));
    }

    function test_V2_FalseWhenExistsIsFalse_EveryOtherFieldSet() public {
        v2Factory.setRecord(tokenA, _v2Record(tokenA, false));
        assertFalse(v2.isTokenFromFactory(tokenA));
    }

    function test_V2_DeployerIsTheLaunchDeployer_NeverTheFeeRecipient() public {
        v2Factory.setRecord(tokenA, _v2Record(tokenA, true));
        assertEq(v2.getTokenDeployer(tokenA), creator);
    }

    function test_V2_DeployerReverts_WhenNotFromFactory() public {
        vm.expectRevert(abi.encodeWithSelector(PonsV2Adapter.NotFromFactory.selector, tokenB));
        v2.getTokenDeployer(tokenB);
    }

    function test_V2_FactoryIsTheConstructorArgument() public view {
        assertEq(address(v2.FACTORY()), address(v2Factory));
    }

    function test_V2_ZeroFactoryReverts() public {
        vm.expectRevert(PonsV2Adapter.ZeroAddress.selector);
        new PonsV2Adapter(address(0));
    }

    function test_V2_RefusesEth() public {
        vm.deal(other, 1 ether);
        vm.prank(other);
        (bool ok,) = address(v2).call{value: 1}("");
        assertFalse(ok, "no receive");
    }

    function test_V2_IsAnAdapter() public view {
        ITokenFactoryAdapter a = ITokenFactoryAdapter(address(v2));
        assertFalse(a.isTokenFromFactory(tokenB));
    }

    // -----------------------------------------------------------------------
    // V1
    // -----------------------------------------------------------------------

    function test_V1_TrueForItsOwnToken() public {
        v1Factory.setRecord(tokenA, _v1Record(tokenA, true));
        assertTrue(v1.isTokenFromFactory(tokenA));
    }

    function test_V1_FalseForAnUnknownToken_NoRevert() public view {
        assertFalse(v1.isTokenFromFactory(tokenB));
    }

    function test_V1_FalseWhenExistsIsFalse_EveryOtherFieldSet() public {
        v1Factory.setRecord(tokenA, _v1Record(tokenA, false));
        assertFalse(v1.isTokenFromFactory(tokenA));
    }

    function test_V1_DeployerIsTheLaunchDeployer() public {
        v1Factory.setRecord(tokenA, _v1Record(tokenA, true));
        assertEq(v1.getTokenDeployer(tokenA), creator);
    }

    function test_V1_DeployerReverts_WhenNotFromFactory() public {
        vm.expectRevert(abi.encodeWithSelector(PonsV1Adapter.NotFromFactory.selector, tokenB));
        v1.getTokenDeployer(tokenB);
    }

    function test_V1_FactoryIsTheConstructorArgument() public view {
        assertEq(address(v1.FACTORY()), address(v1Factory));
    }

    function test_V1_ZeroFactoryReverts() public {
        vm.expectRevert(PonsV1Adapter.ZeroAddress.selector);
        new PonsV1Adapter(address(0));
    }

    function test_V1_RefusesEth() public {
        vm.deal(other, 1 ether);
        vm.prank(other);
        (bool ok,) = address(v1).call{value: 1}("");
        assertFalse(ok, "no receive");
    }

    // -----------------------------------------------------------------------
    // membership is per factory
    // -----------------------------------------------------------------------

    function test_PerFactory_AV2TokenIsFalseOnTheV1Adapter() public {
        v2Factory.setRecord(tokenA, _v2Record(tokenA, true));
        assertTrue(v2.isTokenFromFactory(tokenA));
        assertFalse(v1.isTokenFromFactory(tokenA));
    }

    function test_PerFactory_AV1TokenIsFalseOnTheV2Adapter() public {
        v1Factory.setRecord(tokenA, _v1Record(tokenA, true));
        assertTrue(v1.isTokenFromFactory(tokenA));
        assertFalse(v2.isTokenFromFactory(tokenA));
    }

    // -----------------------------------------------------------------------
    // records
    // -----------------------------------------------------------------------

    function _v2Record(address token, bool exists) internal view returns (IPonsV2LaunchFactory.LaunchedToken memory) {
        return IPonsV2LaunchFactory.LaunchedToken({
            token: token,
            curve: other,
            deployer: creator,
            creatorFeeRecipient: feeWallet,
            pairToken: other,
            graduationThreshold: 4.2 ether,
            poolFee: 10_000,
            tickSpacing: 200,
            creatorTaxBps: 300,
            buybackEnabled: true,
            phase: 2,
            sweptQuote: 1,
            sweptTokens: 2,
            sweptAt: 3,
            exists: exists
        });
    }

    function _v1Record(address token, bool exists) internal view returns (IPonsV1LaunchFactory.LaunchedToken memory) {
        return IPonsV1LaunchFactory.LaunchedToken({
            token: token,
            deployer: creator,
            pairedToken: other,
            positionManager: feeWallet,
            positionId: 7,
            dexId: 1,
            launchConfigId: 2,
            restrictionsEndBlock: 99,
            supply: 1e27,
            isToken0: true,
            poolFee: 10_000,
            exists: exists,
            initialBuyAmount: 5
        });
    }
}
