// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";

/// @title AlterEgo registry
/// @notice The Alternet's register of members. Every change carries the
/// signature of the person entitled to make it (the member, the inviter, the
/// Identity Office or the owner). Anyone may submit a signed change, so the
/// AlterEgo server only relays and pays gas; it cannot change the register
/// on its own.
contract AlterEgoRegistry is EIP712 {
    // ---- Constants -------------------------------------------------------

    uint8 public constant STATE_ACTIVE = 1;
    uint8 public constant STATE_SUSPENDED = 2;
    uint8 public constant STATE_REVOKED = 3;

    /// Standing: 1 builder (pre-alpha), 2 citizen, 3 founder. Higher values
    /// are left free for later.
    uint8 public constant STANDING_BUILDER = 1;

    /// Level of assurance: 1 invited, 2 verified (KYC, later).
    uint8 public constant LEVEL_INVITED = 1;

    uint256 public constant MAX_WALLETS = 8;
    uint256 public constant MAX_SOLANA = 4;

    bytes32 private constant INVITE_TYPEHASH =
        keccak256("Invite(uint32 inviter,address invitee,uint256 nonce,uint256 deadline)");
    bytes32 private constant ACCEPT_TYPEHASH =
        keccak256("Accept(address invitee,uint32 inviter,uint256 nonce,uint256 deadline)");
    bytes32 private constant ADMIT_TYPEHASH =
        keccak256("Admit(address invitee,uint32 inviter,uint8 standing,uint256 nonce,uint256 deadline)");
    bytes32 private constant ADD_WALLET_TYPEHASH =
        keccak256("AddWallet(uint32 member,address wallet,uint256 nonce,uint256 deadline)");
    bytes32 private constant REMOVE_WALLET_TYPEHASH =
        keccak256("RemoveWallet(uint32 member,address wallet,uint256 nonce,uint256 deadline)");
    bytes32 private constant LINK_SOLANA_TYPEHASH =
        keccak256("LinkSolana(uint32 member,bytes32 solana,uint256 nonce,uint256 deadline)");
    bytes32 private constant UNLINK_SOLANA_TYPEHASH =
        keccak256("UnlinkSolana(uint32 member,bytes32 solana,uint256 nonce,uint256 deadline)");
    bytes32 private constant SET_STANDING_TYPEHASH =
        keccak256("SetStanding(uint32 member,uint8 standing,uint256 nonce,uint256 deadline)");
    bytes32 private constant SET_STATE_TYPEHASH =
        keccak256("SetState(uint32 member,uint8 state,uint256 nonce,uint256 deadline)");
    bytes32 private constant SET_LEVEL_TYPEHASH =
        keccak256("SetLevel(uint32 member,uint8 level,uint256 nonce,uint256 deadline)");
    bytes32 private constant RECOVER_TYPEHASH =
        keccak256("Recover(uint32 member,address wallet,uint256 nonce,uint256 deadline)");
    bytes32 private constant SET_OFFICE_TYPEHASH =
        keccak256("SetOffice(address account,bool enabled,uint256 nonce,uint256 deadline)");
    bytes32 private constant TRANSFER_OWNER_TYPEHASH =
        keccak256("TransferOwner(address newOwner,uint256 nonce,uint256 deadline)");

    // ---- Storage ---------------------------------------------------------

    struct Member {
        uint8 state;
        uint8 standing;
        uint8 level;
        uint32 invitedBy; // 0 = admitted by the Office directly
        uint64 admittedAt;
        uint64 updatedAt;
    }

    struct Signed {
        address signer;
        bytes signature;
    }

    address public owner;
    uint32 public memberCount;

    mapping(address => bool) public isOffice;
    mapping(uint32 => Member) private _members;
    mapping(uint32 => address[]) private _wallets;
    mapping(uint32 => bytes32[]) private _solana;
    mapping(address => uint32) public memberOf;
    mapping(bytes32 => uint32) public memberOfSolana;
    /// Unordered nonces, so several people can sign parts of one change at
    /// different times.
    mapping(address => mapping(uint256 => bool)) public nonceUsed;

    // ---- Events ----------------------------------------------------------

    event Admitted(uint32 indexed member, uint32 indexed invitedBy, address wallet, uint8 standing, address office);
    event WalletAdded(uint32 indexed member, address wallet);
    event WalletRemoved(uint32 indexed member, address wallet);
    /// The Solana signature can't be checked on-chain; it is published here
    /// so anyone can check it (ed25519 over solanaLinkMessage).
    event SolanaLinked(uint32 indexed member, bytes32 solana, bytes solanaSignature);
    event SolanaUnlinked(uint32 indexed member, bytes32 solana);
    event StandingSet(uint32 indexed member, uint8 standing, address office);
    event StateSet(uint32 indexed member, uint8 state, address office);
    event LevelSet(uint32 indexed member, uint8 level, address office);
    event Recovered(uint32 indexed member, address wallet, address office);
    event OfficeSet(address indexed account, bool enabled);
    event OwnerTransferred(address indexed previousOwner, address indexed newOwner);
    event NonceUsed(address indexed signer, uint256 nonce);

    // ---- Errors ----------------------------------------------------------

    error Expired();
    error NonceAlreadyUsed();
    error BadSignature(address signer);
    error NotOffice(address signer);
    error NotOwner(address signer);
    error NotMemberWallet(address signer, uint32 member);
    error NotActive(uint32 member);
    error NoSuchMember(uint32 member);
    error WalletTaken(address wallet);
    error SolanaTaken(bytes32 solana);
    error TooMany();
    error LastWallet();
    error BadValue();

    constructor(address initialOwner) EIP712("AlterEgo", "1") {
        if (initialOwner == address(0)) revert BadValue();
        owner = initialOwner;
        isOffice[initialOwner] = true;
        emit OwnerTransferred(address(0), initialOwner);
        emit OfficeSet(initialOwner, true);
    }

    // ---- Admission -------------------------------------------------------

    /// @notice Admit a new member. Needs the invitee's acceptance, the
    /// inviter's invitation (unless inviter is 0) and the Office's approval.
    function admit(
        address invitee,
        uint32 inviter,
        uint8 standing,
        uint256[3] calldata nonces, // invite, accept, admit
        uint256 deadline,
        Signed calldata inviteSig,
        Signed calldata acceptSig,
        Signed calldata officeSig
    ) external returns (uint32 id) {
        if (block.timestamp > deadline) revert Expired();
        if (invitee == address(0) || standing == 0) revert BadValue();
        if (memberOf[invitee] != 0) revert WalletTaken(invitee);

        if (inviter != 0) {
            _requireActive(inviter);
            _requireMemberWallet(inviteSig.signer, inviter);
            _check(inviteSig, keccak256(abi.encode(INVITE_TYPEHASH, inviter, invitee, nonces[0], deadline)), nonces[0]);
        }
        if (acceptSig.signer != invitee) revert BadSignature(acceptSig.signer);
        _check(acceptSig, keccak256(abi.encode(ACCEPT_TYPEHASH, invitee, inviter, nonces[1], deadline)), nonces[1]);
        _requireOffice(officeSig.signer);
        _check(officeSig, keccak256(abi.encode(ADMIT_TYPEHASH, invitee, inviter, standing, nonces[2], deadline)), nonces[2]);

        id = ++memberCount;
        _members[id] = Member({
            state: STATE_ACTIVE,
            standing: standing,
            level: LEVEL_INVITED,
            invitedBy: inviter,
            admittedAt: uint64(block.timestamp),
            updatedAt: uint64(block.timestamp)
        });
        _wallets[id].push(invitee);
        memberOf[invitee] = id;
        emit Admitted(id, inviter, invitee, standing, officeSig.signer);
    }

    // ---- Wallets (by the member) ----------------------------------------

    /// @notice Add an EVM wallet. Signed by an existing wallet of the member
    /// and by the new wallet, so nobody can claim someone else's address.
    function addWallet(
        uint32 member,
        address wallet,
        uint256 deadline,
        uint256[2] calldata nonces, // existing, new
        Signed calldata existingSig,
        Signed calldata newSig
    ) external {
        if (block.timestamp > deadline) revert Expired();
        _requireActive(member);
        _requireMemberWallet(existingSig.signer, member);
        if (newSig.signer != wallet) revert BadSignature(newSig.signer);
        if (memberOf[wallet] != 0) revert WalletTaken(wallet);
        if (_wallets[member].length >= MAX_WALLETS) revert TooMany();
        _check(existingSig, keccak256(abi.encode(ADD_WALLET_TYPEHASH, member, wallet, nonces[0], deadline)), nonces[0]);
        _check(newSig, keccak256(abi.encode(ADD_WALLET_TYPEHASH, member, wallet, nonces[1], deadline)), nonces[1]);
        _wallets[member].push(wallet);
        memberOf[wallet] = member;
        _touch(member);
        emit WalletAdded(member, wallet);
    }

    /// @notice Remove an EVM wallet. Signed by any wallet of the member
    /// (including the one being removed). The last wallet can't be removed.
    function removeWallet(uint32 member, address wallet, uint256 nonce, uint256 deadline, Signed calldata sig)
        external
    {
        if (block.timestamp > deadline) revert Expired();
        _requireActive(member);
        _requireMemberWallet(sig.signer, member);
        if (memberOf[wallet] != member) revert NotMemberWallet(wallet, member);
        if (_wallets[member].length == 1) revert LastWallet();
        _check(sig, keccak256(abi.encode(REMOVE_WALLET_TYPEHASH, member, wallet, nonce, deadline)), nonce);
        _dropWallet(member, wallet);
        _touch(member);
        emit WalletRemoved(member, wallet);
    }

    /// @notice Link a Solana wallet. Signed by an EVM wallet of the member;
    /// the Solana signature is published in the event for anyone to check.
    function linkSolana(
        uint32 member,
        bytes32 solana,
        bytes calldata solanaSignature,
        uint256 nonce,
        uint256 deadline,
        Signed calldata sig
    ) external {
        if (block.timestamp > deadline) revert Expired();
        if (solana == bytes32(0) || solanaSignature.length != 64) revert BadValue();
        _requireActive(member);
        _requireMemberWallet(sig.signer, member);
        if (memberOfSolana[solana] != 0) revert SolanaTaken(solana);
        if (_solana[member].length >= MAX_SOLANA) revert TooMany();
        _check(sig, keccak256(abi.encode(LINK_SOLANA_TYPEHASH, member, solana, nonce, deadline)), nonce);
        _solana[member].push(solana);
        memberOfSolana[solana] = member;
        _touch(member);
        emit SolanaLinked(member, solana, solanaSignature);
    }

    /// @notice Unlink a Solana wallet. Signed by an EVM wallet of the member,
    /// or by the Office (to clear a wrongful link).
    function unlinkSolana(uint32 member, bytes32 solana, uint256 nonce, uint256 deadline, Signed calldata sig)
        external
    {
        if (block.timestamp > deadline) revert Expired();
        if (memberOfSolana[solana] != member || member == 0) revert BadValue();
        if (!isOffice[sig.signer]) _requireMemberWallet(sig.signer, member);
        _check(sig, keccak256(abi.encode(UNLINK_SOLANA_TYPEHASH, member, solana, nonce, deadline)), nonce);
        _dropSolana(member, solana);
        _touch(member);
        emit SolanaUnlinked(member, solana);
    }

    // ---- Identity Office -------------------------------------------------

    function setStanding(uint32 member, uint8 standing, uint256 nonce, uint256 deadline, Signed calldata sig)
        external
    {
        if (block.timestamp > deadline) revert Expired();
        _requireExists(member);
        if (standing == 0) revert BadValue();
        _requireOffice(sig.signer);
        _check(sig, keccak256(abi.encode(SET_STANDING_TYPEHASH, member, standing, nonce, deadline)), nonce);
        _members[member].standing = standing;
        _touch(member);
        emit StandingSet(member, standing, sig.signer);
    }

    function setState(uint32 member, uint8 state, uint256 nonce, uint256 deadline, Signed calldata sig) external {
        if (block.timestamp > deadline) revert Expired();
        _requireExists(member);
        if (state < STATE_ACTIVE || state > STATE_REVOKED) revert BadValue();
        _requireOffice(sig.signer);
        _check(sig, keccak256(abi.encode(SET_STATE_TYPEHASH, member, state, nonce, deadline)), nonce);
        _members[member].state = state;
        _touch(member);
        emit StateSet(member, state, sig.signer);
    }

    function setLevel(uint32 member, uint8 level, uint256 nonce, uint256 deadline, Signed calldata sig) external {
        if (block.timestamp > deadline) revert Expired();
        _requireExists(member);
        if (level == 0) revert BadValue();
        _requireOffice(sig.signer);
        _check(sig, keccak256(abi.encode(SET_LEVEL_TYPEHASH, member, level, nonce, deadline)), nonce);
        _members[member].level = level;
        _touch(member);
        emit LevelSet(member, level, sig.signer);
    }

    /// @notice Recover a member who lost their wallets: all EVM wallets and
    /// Solana links are removed and the new wallet added. Signed by the
    /// Office and by the new wallet.
    function recover(
        uint32 member,
        address wallet,
        uint256 deadline,
        uint256[2] calldata nonces, // office, new wallet
        Signed calldata officeSig,
        Signed calldata newSig
    ) external {
        if (block.timestamp > deadline) revert Expired();
        _requireExists(member);
        _requireOffice(officeSig.signer);
        if (newSig.signer != wallet) revert BadSignature(newSig.signer);
        if (memberOf[wallet] != 0 && memberOf[wallet] != member) revert WalletTaken(wallet);
        bytes32 structHash = keccak256(abi.encode(RECOVER_TYPEHASH, member, wallet, nonces[0], deadline));
        _check(officeSig, structHash, nonces[0]);
        _check(newSig, keccak256(abi.encode(RECOVER_TYPEHASH, member, wallet, nonces[1], deadline)), nonces[1]);

        address[] storage ws = _wallets[member];
        while (ws.length > 0) {
            address w = ws[ws.length - 1];
            ws.pop();
            delete memberOf[w];
            emit WalletRemoved(member, w);
        }
        bytes32[] storage ss = _solana[member];
        while (ss.length > 0) {
            bytes32 s = ss[ss.length - 1];
            ss.pop();
            delete memberOfSolana[s];
            emit SolanaUnlinked(member, s);
        }
        ws.push(wallet);
        memberOf[wallet] = member;
        _touch(member);
        emit Recovered(member, wallet, officeSig.signer);
    }

    // ---- Owner -----------------------------------------------------------

    function setOffice(address account, bool enabled, uint256 nonce, uint256 deadline, Signed calldata sig)
        external
    {
        if (block.timestamp > deadline) revert Expired();
        if (account == address(0)) revert BadValue();
        if (sig.signer != owner) revert NotOwner(sig.signer);
        _check(sig, keccak256(abi.encode(SET_OFFICE_TYPEHASH, account, enabled, nonce, deadline)), nonce);
        isOffice[account] = enabled;
        emit OfficeSet(account, enabled);
    }

    /// @notice Hand the registry to a new owner (later a multisig, then the
    /// legislature). Signed by the current owner and the new owner.
    function transferOwner(
        address newOwner,
        uint256 deadline,
        uint256[2] calldata nonces,
        Signed calldata ownerSig,
        Signed calldata newOwnerSig
    ) external {
        if (block.timestamp > deadline) revert Expired();
        if (newOwner == address(0)) revert BadValue();
        if (ownerSig.signer != owner) revert NotOwner(ownerSig.signer);
        if (newOwnerSig.signer != newOwner) revert BadSignature(newOwnerSig.signer);
        _check(ownerSig, keccak256(abi.encode(TRANSFER_OWNER_TYPEHASH, newOwner, nonces[0], deadline)), nonces[0]);
        _check(newOwnerSig, keccak256(abi.encode(TRANSFER_OWNER_TYPEHASH, newOwner, nonces[1], deadline)), nonces[1]);
        emit OwnerTransferred(owner, newOwner);
        owner = newOwner;
    }

    // ---- Views -----------------------------------------------------------

    function getMember(uint32 member)
        external
        view
        returns (Member memory info, address[] memory wallets, bytes32[] memory solana)
    {
        return (_members[member], _wallets[member], _solana[member]);
    }

    /// Convenience for gatekeepers: the member behind an EVM wallet and
    /// whether they are active.
    function lookup(address wallet) external view returns (uint32 member, uint8 state, uint8 standing, uint8 level) {
        member = memberOf[wallet];
        Member storage m = _members[member];
        return (member, m.state, m.standing, m.level);
    }

    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    // ---- Internals -------------------------------------------------------

    function _check(Signed calldata s, bytes32 structHash, uint256 nonce) private {
        if (nonceUsed[s.signer][nonce]) revert NonceAlreadyUsed();
        bytes32 digest = _hashTypedDataV4(structHash);
        if (!SignatureChecker.isValidSignatureNow(s.signer, digest, s.signature)) revert BadSignature(s.signer);
        nonceUsed[s.signer][nonce] = true;
        emit NonceUsed(s.signer, nonce);
    }

    function _requireExists(uint32 member) private view {
        if (member == 0 || member > memberCount) revert NoSuchMember(member);
    }

    function _requireActive(uint32 member) private view {
        _requireExists(member);
        if (_members[member].state != STATE_ACTIVE) revert NotActive(member);
    }

    function _requireMemberWallet(address signer, uint32 member) private view {
        if (memberOf[signer] != member || member == 0) revert NotMemberWallet(signer, member);
    }

    function _requireOffice(address signer) private view {
        if (!isOffice[signer]) revert NotOffice(signer);
    }

    function _touch(uint32 member) private {
        _members[member].updatedAt = uint64(block.timestamp);
    }

    function _dropWallet(uint32 member, address wallet) private {
        address[] storage ws = _wallets[member];
        for (uint256 i = 0; i < ws.length; i++) {
            if (ws[i] == wallet) {
                ws[i] = ws[ws.length - 1];
                ws.pop();
                break;
            }
        }
        delete memberOf[wallet];
    }

    function _dropSolana(uint32 member, bytes32 solana) private {
        bytes32[] storage ss = _solana[member];
        for (uint256 i = 0; i < ss.length; i++) {
            if (ss[i] == solana) {
                ss[i] = ss[ss.length - 1];
                ss.pop();
                break;
            }
        }
        delete memberOfSolana[solana];
    }
}
