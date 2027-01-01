// ── Cauldron wallet capabilities (Phase 2) ───────────────────────
//
// The capabilities the existing mainnet-js wallet does NOT expose but
// Cauldron trade execution needs, built in ONE isolated module that reuses
// the EXISTING wallet key (the WIF) — no second wallet, no new storage, no
// change to the tip-wallet send paths.
//
//   1. deriveSigner(wif)   WIF → { privateKey, publicKey, pkh, address,
//                          lockingBytecode } via libauth (LOCAL signing
//                          material; never leaves the browser).
//   2. fetchSpendableCoins(address, wif)  the address's UTXOs (BCH + token,
//                          via the wallet's mainnet-js Electrum provider)
//                          mapped to CashLab SpendableCoinP2PKH[] carrying
//                          the private key for local unlocking.
//   3. broadcastRawTx(txbin)  submit a signed raw transaction via the same
//                          Electrum provider.
//
// SECURITY:
//   • The WIF is PASSED IN by the caller (obtained from useTipWallet().getWIF()
//     in memory) — this module never reads localStorage, never stores, and
//     NEVER transmits the key. Signing happens in-browser via libauth.
//   • This module does NOT build or sign swap transactions and does NOT call
//     any broadcast on its own. Phase 3 composes it with the Phase-1 router
//     and verifyTradeTx() behind an explicit, user-confirmed action. Until
//     then nothing here can move funds.
//   • Non-custodial end to end: no server ever sees keys, coins, or txs.
//
// Libs are loaded lazily from esm.sh (same mechanism as mainnet-js / the
// Phase-1 router), so nothing is added to the initial bundle.

const LIBAUTH_URL = 'https://esm.sh/@bitauth/libauth@3.1.0-next.3?target=esnext';
const MAINNET_URL = 'https://esm.sh/mainnet-js@4.0.0-next.4?target=esnext';

// SpendableCoinType.P2PKH — the string the enum resolves to in @cashlab/common.
const SPENDABLE_P2PKH = 'P2PKH';

let _la: any = null;
async function libauth(): Promise<any> {
  if (!_la) _la = await import(/* @vite-ignore */ LIBAUTH_URL);
  return _la;
}

let _mn: any = null;
async function mainnet(): Promise<any> {
  if (!_mn) _mn = await import(/* @vite-ignore */ MAINNET_URL);
  return _mn;
}

export interface CauldronSigner {
  /** 32-byte private key (in memory only). */
  privateKey: Uint8Array;
  /** 33-byte compressed public key. */
  publicKey: Uint8Array;
  /** 20-byte public key hash. */
  pkh: Uint8Array;
  /** The wallet's cashaddr (bitcoincash:q…). */
  address: string;
  /** P2PKH locking bytecode for this address. */
  lockingBytecode: Uint8Array;
}

/**
 * Derive local signing material from a WIF using libauth. Pure crypto; no
 * network. The returned privateKey stays in memory and is only used to sign
 * in-browser.
 */
export async function deriveSigner(wif: string): Promise<CauldronSigner> {
  const la = await libauth();
  const decoded = la.decodePrivateKeyWif(wif.trim());
  if (typeof decoded === 'string') throw new Error(`WIF decode failed: ${decoded}`);
  const privateKey: Uint8Array = decoded.privateKey;

  const secp = typeof la.instantiateSecp256k1 === 'function' ? await la.instantiateSecp256k1() : la.secp256k1;
  const publicKey: Uint8Array = secp.derivePublicKeyCompressed(privateKey);

  const sha = typeof la.instantiateSha256 === 'function' ? await la.instantiateSha256() : la.sha256;
  const rmd = typeof la.instantiateRipemd160 === 'function' ? await la.instantiateRipemd160() : la.ripemd160;
  const pkh: Uint8Array = rmd.hash(sha.hash(publicKey));

  const lockingBytecode: Uint8Array = la.encodeLockingBytecodeP2pkh
    ? la.encodeLockingBytecodeP2pkh(pkh)
    : la.publicKeyHashToP2pkhLockingBytecode?.(pkh);

  const addrRes = la.encodeCashAddress({ prefix: 'bitcoincash', type: 'p2pkh', payload: pkh });
  const address = typeof addrRes === 'string' ? addrRes : addrRes.address;

  return { privateKey, publicKey, pkh, address, lockingBytecode };
}

/**
 * Convert a cashaddr (bitcoincash:q…) to its P2PKH/P2SH locking bytecode via
 * libauth. Used to target a fixed payout output (e.g. the BCHNostr fee
 * address). Pure; no network.
 */
export async function cashaddrToLockingBytecode(cashaddr: string): Promise<Uint8Array> {
  const la = await libauth();
  const decoded = la.decodeCashAddress(cashaddr.trim());
  if (typeof decoded === 'string') throw new Error(`cashaddr decode failed: ${decoded}`);
  // decoded.payload is the hash; type tells P2PKH vs P2SH.
  const type = String(decoded.type || '').toLowerCase();
  if (type.includes('p2sh')) {
    return la.encodeLockingBytecodeP2sh20
      ? la.encodeLockingBytecodeP2sh20(decoded.payload)
      : la.encodeLockingBytecodeP2sh(decoded.payload);
  }
  return la.encodeLockingBytecodeP2pkh(decoded.payload);
}

/** A UTXO from mainnet-js' provider (v4 shape). */
interface MnUtxo {
  txid: string;
  vout: number;
  satoshis: bigint | number;
  token?: {
    amount: bigint | number | string;
    category: string;
    nft?: { capability?: string; commitment?: string };
  };
}

/**
 * Fetch the address's UTXOs via the wallet's mainnet-js Electrum provider and
 * map them to CashLab SpendableCoinP2PKH[]. Reuses the existing wallet
 * instance's network provider — no new relay/endpoint.
 *
 * Returns coins carrying the private key so CashLab can unlock them LOCALLY.
 * Read-only w.r.t. the chain (a getUtxos query); signs nothing here.
 */
export async function fetchSpendableCoins(signer: CauldronSigner, wif: string): Promise<unknown[]> {
  const la = await libauth();
  const mn = await mainnet();
  const wallet = await mn.Wallet.fromWIF(wif.trim());

  let raw: MnUtxo[] = [];
  if (wallet.provider && typeof wallet.provider.getUtxos === 'function') {
    raw = await wallet.provider.getUtxos(wallet.getDepositAddress());
  } else if (typeof wallet.getUtxos === 'function') {
    raw = await wallet.getUtxos();
  } else {
    throw new Error('mainnet-js UTXO provider unavailable');
  }

  const coins = (raw || []).map((u): unknown => {
    // Outpoint txhash: plain hexToBin(txid), NOT reversed. CashLab builds pool
    // outpoints this way (cauldronRoute.toPoolV0) and createTradeTx expects the
    // same form for wallet inputs. Reversing here produced byte-swapped
    // outpoints that pointed at nonexistent UTXOs → "Missing inputs" at
    // broadcast. Both paths must use the identical (un-reversed) convention.
    const txhash = la.hexToBin(u.txid);
    const amount = typeof u.satoshis === 'bigint' ? u.satoshis : BigInt(Math.floor(Number(u.satoshis)));
    const output: any = { locking_bytecode: signer.lockingBytecode, amount };
    if (u.token && u.token.category) {
      const tokenAmount = typeof u.token.amount === 'bigint'
        ? u.token.amount : BigInt(String(u.token.amount));
      output.token = { amount: tokenAmount, token_id: u.token.category.toLowerCase() };
      if (u.token.nft) {
        output.token.nft = {
          capability: u.token.nft.capability,
          commitment: u.token.nft.commitment ? la.hexToBin(u.token.nft.commitment) : new Uint8Array(0),
        };
      }
    }
    return {
      type: SPENDABLE_P2PKH,
      key: signer.privateKey,
      outpoint: { txhash, index: u.vout },
      output,
    };
  });

  return coins;
}

/**
 * Broadcast a signed raw transaction (Uint8Array) via the wallet's mainnet-js
 * provider. Returns the txid. This is the ONLY on-chain write primitive here;
 * Phase 3 calls it only after verifyTradeTx() passes and the user confirms.
 */
export async function broadcastRawTx(txbin: Uint8Array, wif: string): Promise<string> {
  const la = await libauth();
  const mn = await mainnet();
  const wallet = await mn.Wallet.fromWIF(wif.trim());
  if (!wallet.provider || typeof wallet.provider.sendRawTransaction !== 'function') {
    throw new Error('mainnet-js broadcast provider unavailable');
  }
  const txHex = la.binToHex(txbin);
  const txid = await wallet.provider.sendRawTransaction(txHex);
  return typeof txid === 'string' ? txid : la.binToHex((la.hashTransactionUiOrder ?? ((x: Uint8Array) => x))(txbin));
}
