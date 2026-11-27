// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {LocalDomainEncryption} from "../../src/demo/LocalDomainEncryption.sol";

/// @dev The two spoke views the stand-in reads.
contract KeyHoldingSpoke {
    uint64 public immutable DOMAIN_CHAIN_ID;
    mapping(uint64 => bytes32) public viewingKeys;

    constructor(uint64 domainChainId) {
        DOMAIN_CHAIN_ID = domainChainId;
    }

    function setKey(uint64 chainId, bytes32 key) external {
        viewingKeys[chainId] = key;
    }

    function seal(LocalDomainEncryption encryption, uint64 destination, uint256 nonce, bytes calldata plaintext)
        external
        view
        returns (bytes memory)
    {
        return encryption.sealMessage(destination, nonce, plaintext);
    }
}

/// @notice The local backend's stand-in for the encryption precompile. The fixed vector below
/// is shared with demo/operator/test/fake-node.test.ts, which opens it with the fake node's
/// `openSealed`: the two sides must keep agreeing on the format.
contract LocalDomainEncryptionTest is Test {
    uint64 internal constant SOURCE = 216751;
    uint64 internal constant DESTINATION = 282287;
    bytes32 internal constant KEY = 0x1111111111111111111111111111111111111111111111111111111111111111;
    address internal constant SENDER = 0x2222222222222222222222222222222222222222;
    address internal constant TARGET = 0x3333333333333333333333333333333333333333;
    uint256 internal constant NONCE = 7;

    LocalDomainEncryption internal encryption = new LocalDomainEncryption();
    KeyHoldingSpoke internal spoke = new KeyHoldingSpoke(SOURCE);

    function setUp() public {
        spoke.setKey(DESTINATION, KEY);
    }

    function _plaintext() internal pure returns (bytes memory) {
        return abi.encode(SENDER, TARGET, bytes("hello, domain B"));
    }

    function test_sealsOneByteLongerWithAVersionPrefix() public view {
        bytes memory plaintext = _plaintext();
        bytes memory sealed_ = spoke.seal(encryption, DESTINATION, NONCE, plaintext);
        assertEq(sealed_.length, plaintext.length + 1);
        assertEq(uint8(sealed_[0]), 1);
        assertTrue(keccak256(sealed_) != keccak256(abi.encodePacked(uint8(1), plaintext)), "masked");
    }

    function test_unmasksToThePlaintext() public view {
        bytes memory plaintext = _plaintext();
        bytes memory sealed_ = spoke.seal(encryption, DESTINATION, NONCE, plaintext);
        for (uint256 i = 0; i < plaintext.length; i++) {
            bytes32 pad = keccak256(abi.encode(KEY, SOURCE, DESTINATION, NONCE, i / 32));
            assertEq(sealed_[i + 1] ^ pad[i % 32], plaintext[i]);
        }
    }

    function test_bindsTheNonce() public view {
        bytes memory a = spoke.seal(encryption, DESTINATION, NONCE, _plaintext());
        bytes memory b = spoke.seal(encryption, DESTINATION, NONCE + 1, _plaintext());
        assertTrue(keccak256(a) != keccak256(b));
    }

    function test_refusesAnUnknownDestination() public {
        vm.expectRevert(bytes("LocalDomainEncryption: unknown viewing key"));
        spoke.seal(encryption, DESTINATION + 1, NONCE, _plaintext());
    }

    /// @dev The vector fake-node.test.ts opens.
    function test_sharedVector() public view {
        bytes memory sealed_ = spoke.seal(encryption, DESTINATION, NONCE, _plaintext());
        assertEq(keccak256(sealed_), keccak256(VECTOR));
    }

    bytes internal constant VECTOR =
        hex"014d95b5955d5ea5f898454bc2f1cf46d30d6d7dfc5e13791d2cce6f6061604593e3886f2ab1bd87cafcb2926b3c5a2431ac2b44e97f04128b98e23fadb61edb394209e19b857863d97a1d8c628092b17245f58245a2b70ad82942b380db12264b02d58b4342f00e4fb284a349a632d8c07be51a01a855c81b61292726e8d4d1be7fb20dbbbdc798a43d4e6fb5e1c1e755b236b18544e339654e1a041a68c3aeb7";
}
