let wasm;

const cachedTextDecoder = (typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8', { ignoreBOM: true, fatal: true }) : { decode: () => { throw Error('TextDecoder not available') } } );

if (typeof TextDecoder !== 'undefined') { cachedTextDecoder.decode(); };

let cachedUint8ArrayMemory0 = null;

function getUint8ArrayMemory0() {
    if (cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.byteLength === 0) {
        cachedUint8ArrayMemory0 = new Uint8Array(wasm.memory.buffer);
    }
    return cachedUint8ArrayMemory0;
}

function getStringFromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return cachedTextDecoder.decode(getUint8ArrayMemory0().subarray(ptr, ptr + len));
}

function addToExternrefTable0(obj) {
    const idx = wasm.__externref_table_alloc();
    wasm.__wbindgen_export_2.set(idx, obj);
    return idx;
}

function handleError(f, args) {
    try {
        return f.apply(this, args);
    } catch (e) {
        const idx = addToExternrefTable0(e);
        wasm.__wbindgen_exn_store(idx);
    }
}

let WASM_VECTOR_LEN = 0;

const cachedTextEncoder = (typeof TextEncoder !== 'undefined' ? new TextEncoder('utf-8') : { encode: () => { throw Error('TextEncoder not available') } } );

const encodeString = (typeof cachedTextEncoder.encodeInto === 'function'
    ? function (arg, view) {
    return cachedTextEncoder.encodeInto(arg, view);
}
    : function (arg, view) {
    const buf = cachedTextEncoder.encode(arg);
    view.set(buf);
    return {
        read: arg.length,
        written: buf.length
    };
});

function passStringToWasm0(arg, malloc, realloc) {

    if (realloc === undefined) {
        const buf = cachedTextEncoder.encode(arg);
        const ptr = malloc(buf.length, 1) >>> 0;
        getUint8ArrayMemory0().subarray(ptr, ptr + buf.length).set(buf);
        WASM_VECTOR_LEN = buf.length;
        return ptr;
    }

    let len = arg.length;
    let ptr = malloc(len, 1) >>> 0;

    const mem = getUint8ArrayMemory0();

    let offset = 0;

    for (; offset < len; offset++) {
        const code = arg.charCodeAt(offset);
        if (code > 0x7F) break;
        mem[ptr + offset] = code;
    }

    if (offset !== len) {
        if (offset !== 0) {
            arg = arg.slice(offset);
        }
        ptr = realloc(ptr, len, len = offset + arg.length * 3, 1) >>> 0;
        const view = getUint8ArrayMemory0().subarray(ptr + offset, ptr + len);
        const ret = encodeString(arg, view);

        offset += ret.written;
        ptr = realloc(ptr, len, offset, 1) >>> 0;
    }

    WASM_VECTOR_LEN = offset;
    return ptr;
}

let cachedDataViewMemory0 = null;

function getDataViewMemory0() {
    if (cachedDataViewMemory0 === null || cachedDataViewMemory0.buffer.detached === true || (cachedDataViewMemory0.buffer.detached === undefined && cachedDataViewMemory0.buffer !== wasm.memory.buffer)) {
        cachedDataViewMemory0 = new DataView(wasm.memory.buffer);
    }
    return cachedDataViewMemory0;
}

function isLikeNone(x) {
    return x === undefined || x === null;
}

function getArrayU8FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint8ArrayMemory0().subarray(ptr / 1, ptr / 1 + len);
}

function _assertClass(instance, klass) {
    if (!(instance instanceof klass)) {
        throw new Error(`expected instance of ${klass.name}`);
    }
}

function takeFromExternrefTable0(idx) {
    const value = wasm.__wbindgen_export_2.get(idx);
    wasm.__externref_table_dealloc(idx);
    return value;
}

function passArray8ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 1, 1) >>> 0;
    getUint8ArrayMemory0().set(arg, ptr / 1);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passArrayJsValueToWasm0(array, malloc) {
    const ptr = malloc(array.length * 4, 4) >>> 0;
    for (let i = 0; i < array.length; i++) {
        const add = addToExternrefTable0(array[i]);
        getDataViewMemory0().setUint32(ptr + 4 * i, add, true);
    }
    WASM_VECTOR_LEN = array.length;
    return ptr;
}

let cachedUint32ArrayMemory0 = null;

function getUint32ArrayMemory0() {
    if (cachedUint32ArrayMemory0 === null || cachedUint32ArrayMemory0.byteLength === 0) {
        cachedUint32ArrayMemory0 = new Uint32Array(wasm.memory.buffer);
    }
    return cachedUint32ArrayMemory0;
}

function passArray32ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 4, 4) >>> 0;
    getUint32ArrayMemory0().set(arg, ptr / 4);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}
/**
 * @param {Provider} provider
 * @param {Uint8Array} adk
 * @param {Uint8Array} recipient_recovery_public_key
 * @param {ArchiveKeyWrapInfo} info
 * @returns {HpkeWrappedArchiveDataKey}
 */
export function wrap_archive_data_key(provider, adk, recipient_recovery_public_key, info) {
    _assertClass(provider, Provider);
    const ptr0 = passArray8ToWasm0(adk, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArray8ToWasm0(recipient_recovery_public_key, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    _assertClass(info, ArchiveKeyWrapInfo);
    const ret = wasm.wrap_archive_data_key(provider.__wbg_ptr, ptr0, len0, ptr1, len1, info.__wbg_ptr);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return HpkeWrappedArchiveDataKey.__wrap(ret[0]);
}

/**
 * @param {Provider} provider
 * @param {string} pin
 * @param {Uint8Array} private_key
 * @param {Uint8Array} public_key
 * @param {string} key_id
 * @param {number} ciphersuite
 * @param {number} iterations
 * @returns {WrappedRecoveryKey}
 */
export function wrap_recovery_private_key(provider, pin, private_key, public_key, key_id, ciphersuite, iterations) {
    _assertClass(provider, Provider);
    const ptr0 = passStringToWasm0(pin, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArray8ToWasm0(private_key, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArray8ToWasm0(public_key, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ptr3 = passStringToWasm0(key_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len3 = WASM_VECTOR_LEN;
    const ret = wasm.wrap_recovery_private_key(provider.__wbg_ptr, ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ciphersuite, iterations);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return WrappedRecoveryKey.__wrap(ret[0]);
}

/**
 * @param {Provider} provider
 * @param {string} pin
 * @param {WrappedRecoveryKey} wrapped
 * @returns {Uint8Array}
 */
export function unwrap_recovery_private_key(provider, pin, wrapped) {
    _assertClass(provider, Provider);
    const ptr0 = passStringToWasm0(pin, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    _assertClass(wrapped, WrappedRecoveryKey);
    const ret = wasm.unwrap_recovery_private_key(provider.__wbg_ptr, ptr0, len0, wrapped.__wbg_ptr);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v2 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v2;
}

/**
 * @param {Provider} provider
 * @param {Uint8Array} recovery_private_key
 * @param {Uint8Array} kem_output
 * @param {Uint8Array} ciphertext
 * @param {Uint8Array} hpke_info
 * @returns {Uint8Array}
 */
export function unwrap_archive_data_key_from_parts(provider, recovery_private_key, kem_output, ciphertext, hpke_info) {
    _assertClass(provider, Provider);
    const ptr0 = passArray8ToWasm0(recovery_private_key, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArray8ToWasm0(kem_output, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArray8ToWasm0(ciphertext, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ptr3 = passArray8ToWasm0(hpke_info, wasm.__wbindgen_malloc);
    const len3 = WASM_VECTOR_LEN;
    const ret = wasm.unwrap_archive_data_key_from_parts(provider.__wbg_ptr, ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v5 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v5;
}

/**
 * @param {Provider} provider
 * @param {Uint8Array} adk
 * @param {Uint8Array} ciphertext
 * @param {Uint8Array} nonce
 * @param {Uint8Array} aead_aad
 * @returns {Uint8Array}
 */
export function decrypt_archive_blob(provider, adk, ciphertext, nonce, aead_aad) {
    _assertClass(provider, Provider);
    const ptr0 = passArray8ToWasm0(adk, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArray8ToWasm0(ciphertext, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArray8ToWasm0(nonce, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ptr3 = passArray8ToWasm0(aead_aad, wasm.__wbindgen_malloc);
    const len3 = WASM_VECTOR_LEN;
    const ret = wasm.decrypt_archive_blob(provider.__wbg_ptr, ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v5 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v5;
}

/**
 * @param {Provider} provider
 * @returns {RecoveryKeypair}
 */
export function generate_recovery_keypair(provider) {
    _assertClass(provider, Provider);
    const ret = wasm.generate_recovery_keypair(provider.__wbg_ptr);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return RecoveryKeypair.__wrap(ret[0]);
}

/**
 * @param {Provider} provider
 * @param {Uint8Array} recovery_private_key
 * @param {HpkeWrappedArchiveDataKey} wrapped
 * @returns {Uint8Array}
 */
export function unwrap_archive_data_key(provider, recovery_private_key, wrapped) {
    _assertClass(provider, Provider);
    const ptr0 = passArray8ToWasm0(recovery_private_key, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    _assertClass(wrapped, HpkeWrappedArchiveDataKey);
    const ret = wasm.unwrap_archive_data_key(provider.__wbg_ptr, ptr0, len0, wrapped.__wbg_ptr);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v2 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v2;
}

/**
 * @param {Provider} provider
 * @param {Uint8Array} archive_bytes
 * @param {ArchiveBlobAad} aad
 * @returns {EncryptedArchiveBlob}
 */
export function encrypt_archive_blob(provider, archive_bytes, aad) {
    _assertClass(provider, Provider);
    const ptr0 = passArray8ToWasm0(archive_bytes, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    _assertClass(aad, ArchiveBlobAad);
    const ret = wasm.encrypt_archive_blob(provider.__wbg_ptr, ptr0, len0, aad.__wbg_ptr);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return EncryptedArchiveBlob.__wrap(ret[0]);
}

/**
 * Validate raw key package bytes without constructing a KeyPackage object.
 *
 * Performs full validation: TLS deserialization, signature verification,
 * protocol version check, lifetime check, init_key ≠ encryption_key.
 *
 * # Arguments
 * * `bytes` - TLS-serialized KeyPackage bytes (from server API)
 *
 * # Returns
 * `true` if the KeyPackage is valid, `false` otherwise.
 *
 * # Example
 * ```javascript
 * const isValid = validate_key_package_bytes(kpBytes);
 * if (!isValid) console.warn("Invalid KeyPackage!");
 * ```
 * @param {Uint8Array} bytes
 * @returns {boolean}
 */
export function validate_key_package_bytes(bytes) {
    const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.validate_key_package_bytes(ptr0, len0);
    return ret !== 0;
}

function getArrayJsValueFromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    const mem = getDataViewMemory0();
    const result = [];
    for (let i = ptr; i < ptr + 4 * len; i += 4) {
        result.push(wasm.__wbindgen_export_2.get(mem.getUint32(i, true)));
    }
    wasm.__externref_drop_slice(ptr, len);
    return result;
}
/**
 * Initialize the WASM module
 *
 * Call this once at startup to set up panic hooks for better error messages.
 */
export function init() {
    wasm.init();
}

/**
 * Test function to verify the module is working
 */
export function greet() {
    wasm.greet();
}

/**
 * Compute the deterministic channel_id for E2EE Messaging (DM) channels.
 *
 * Replicates the server-side `hash_channel_id()` in bellboy/src/util/check.rs.
 * Only needed for E2EE DM creation — standard (non-E2EE) Messaging channels
 * have their channel_id computed server-side.
 *
 * Algorithm:
 * 1. Sort user_ids alphabetically
 * 2. Concatenate (no separator)
 * 3. SHA-256 → hex string
 * 4. Truncate to 36 chars
 * 5. Return "{project_id}:{hash36}"
 *
 * # Example
 * ```javascript
 * const channelId = hash_channel_id("proj-uuid", ["alice", "bob"]);
 * const cid = `messaging:${channelId}`;
 * const group = Group.create_with_cid(provider, identity, cid);
 * ```
 * @param {string} project_id
 * @param {string[]} user_ids
 * @returns {string}
 */
export function hash_channel_id(project_id, user_ids) {
    let deferred3_0;
    let deferred3_1;
    try {
        const ptr0 = passStringToWasm0(project_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayJsValueToWasm0(user_ids, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.hash_channel_id(ptr0, len0, ptr1, len1);
        deferred3_0 = ret[0];
        deferred3_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
    }
}

/**
 * Decrypt and verify an MLS private message using a V2 archive + snapshot.
 * @param {Provider} provider
 * @param {Uint8Array} archive
 * @param {Uint8Array} snapshot
 * @param {Uint8Array} ciphertext
 * @param {boolean} allow_own_messages
 * @param {number} max_forward_distance
 * @returns {ArchivedMessage}
 */
export function decrypt_with_epoch_archive_v2(provider, archive, snapshot, ciphertext, allow_own_messages, max_forward_distance) {
    _assertClass(provider, Provider);
    const ptr0 = passArray8ToWasm0(archive, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArray8ToWasm0(snapshot, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArray8ToWasm0(ciphertext, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ret = wasm.decrypt_with_epoch_archive_v2(provider.__wbg_ptr, ptr0, len0, ptr1, len1, ptr2, len2, allow_own_messages, max_forward_distance);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ArchivedMessage.__wrap(ret[0]);
}

/**
 * Decrypt sender data using an archived epoch without consuming the message ratchet.
 * @param {Provider} provider
 * @param {Uint8Array} archive
 * @param {Uint8Array} ciphertext
 * @returns {ArchivedSenderData}
 */
export function peek_sender_data_from_archive(provider, archive, ciphertext) {
    _assertClass(provider, Provider);
    const ptr0 = passArray8ToWasm0(archive, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArray8ToWasm0(ciphertext, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.peek_sender_data_from_archive(provider.__wbg_ptr, ptr0, len0, ptr1, len1);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ArchivedSenderData.__wrap(ret[0]);
}

/**
 * Decrypt and verify an MLS private message using archived epoch state.
 *
 * `max_forward_distance` uses `0` as "use archive default".
 * @param {Provider} provider
 * @param {Uint8Array} archive
 * @param {Uint8Array} ciphertext
 * @param {boolean} allow_own_messages
 * @param {number} max_forward_distance
 * @returns {ArchivedMessage}
 */
export function decrypt_with_epoch_archive(provider, archive, ciphertext, allow_own_messages, max_forward_distance) {
    _assertClass(provider, Provider);
    const ptr0 = passArray8ToWasm0(archive, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArray8ToWasm0(ciphertext, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.decrypt_with_epoch_archive(provider.__wbg_ptr, ptr0, len0, ptr1, len1, allow_own_messages, max_forward_distance);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ArchivedMessage.__wrap(ret[0]);
}

/**
 * Type of processed message
 * @enum {0 | 1 | 2}
 */
export const MessageType = Object.freeze({
    /**
     * Application message (encrypted user content)
     */
    ApplicationMessage: 0, "0": "ApplicationMessage",
    /**
     * Proposal message (add/remove/update)
     */
    Proposal: 1, "1": "Proposal",
    /**
     * Commit message (finalizing proposals)
     */
    Commit: 2, "2": "Commit",
});
/**
 * Error codes for MLS operations
 * @enum {0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16 | 17 | 18 | 19 | 20 | 21 | 22 | 23 | 24 | 25 | 26 | 27}
 */
export const MlsErrorCode = Object.freeze({
    /**
     * Error during serialization
     */
    SerializationError: 0, "0": "SerializationError",
    /**
     * Error during deserialization
     */
    DeserializationError: 1, "1": "DeserializationError",
    /**
     * Group is not in operational state
     */
    GroupNotOperational: 2, "2": "GroupNotOperational",
    /**
     * Member not found in group
     */
    MemberNotFound: 3, "3": "MemberNotFound",
    /**
     * Invalid message format or content
     */
    InvalidMessage: 4, "4": "InvalidMessage",
    /**
     * Welcome message was expected but not generated
     */
    NoWelcome: 5, "5": "NoWelcome",
    /**
     * Invalid CID format
     */
    InvalidCid: 6, "6": "InvalidCid",
    /**
     * Storage operation failed
     */
    StorageError: 7, "7": "StorageError",
    /**
     * Crypto operation failed
     */
    CryptoError: 8, "8": "CryptoError",
    /**
     * Invalid state
     */
    InvalidState: 9, "9": "InvalidState",
    /**
     * External commit failed
     */
    ExternalCommitError: 10, "10": "ExternalCommitError",
    /**
     * A Welcome does not contain a KeyPackage owned by this provider
     */
    NoMatchingKeyPackage: 11, "11": "NoMatchingKeyPackage",
    LifetimeRangeInvalid: 12, "12": "LifetimeRangeInvalid",
    LeafNotYetValid: 13, "13": "LeafNotYetValid",
    KeyPackageExpired: 14, "14": "KeyPackageExpired",
    InvalidClock: 15, "15": "InvalidClock",
    StorageCorruption: 16, "16": "StorageCorruption",
    GroupInfoInvalid: 17, "17": "GroupInfoInvalid",
    EpochConflict: 18, "18": "EpochConflict",
    TransportUnknown: 19, "19": "TransportUnknown",
    AcceptanceMetadataInvalid: 20, "20": "AcceptanceMetadataInvalid",
    MessageAlreadyConsumed: 21, "21": "MessageAlreadyConsumed",
    TooDistantInThePast: 22, "22": "TooDistantInThePast",
    TooDistantInTheFuture: 23, "23": "TooDistantInTheFuture",
    WrongEpoch: 24, "24": "WrongEpoch",
    NoPastEpochData: 25, "25": "NoPastEpochData",
    CannotDecryptOwnMessage: 26, "26": "CannotDecryptOwnMessage",
    AeadDecryptionError: 27, "27": "AeadDecryptionError",
});

const AddMessagesFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_addmessages_free(ptr >>> 0, 1));
/**
 * Messages generated when adding a member (legacy format)
 */
export class AddMessages {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(AddMessages.prototype);
        obj.__wbg_ptr = ptr;
        AddMessagesFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        AddMessagesFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_addmessages_free(ptr, 0);
    }
    /**
     * @returns {Uint8Array | undefined}
     */
    get group_info() {
        const ret = wasm.addmessages_group_info(this.__wbg_ptr);
        let v1;
        if (ret[0] !== 0) {
            v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v1;
    }
    /**
     * @returns {Uint8Array}
     */
    get commit() {
        const ret = wasm.addmessages_commit(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {Uint8Array}
     */
    get welcome() {
        const ret = wasm.addmessages_welcome(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {Uint8Array}
     */
    get proposal() {
        const ret = wasm.addmessages_proposal(this.__wbg_ptr);
        return ret;
    }
}

const ArchiveBlobAadFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_archiveblobaad_free(ptr >>> 0, 1));

export class ArchiveBlobAad {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(ArchiveBlobAad.prototype);
        obj.__wbg_ptr = ptr;
        ArchiveBlobAadFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        ArchiveBlobAadFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_archiveblobaad_free(ptr, 0);
    }
    /**
     * @param {string} cid
     * @param {bigint} group_generation
     * @param {bigint} epoch
     * @param {string} scope
     * @param {string} blob_id
     * @param {string} snapshot_hash
     * @returns {ArchiveBlobAad}
     */
    static forGeneration(cid, group_generation, epoch, scope, blob_id, snapshot_hash) {
        const ptr0 = passStringToWasm0(cid, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(scope, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passStringToWasm0(blob_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passStringToWasm0(snapshot_hash, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len3 = WASM_VECTOR_LEN;
        const ret = wasm.archiveblobaad_forGeneration(ptr0, len0, group_generation, epoch, ptr1, len1, ptr2, len2, ptr3, len3);
        return ArchiveBlobAad.__wrap(ret);
    }
    /**
     * @param {string} cid
     * @param {bigint} epoch
     * @param {string} scope
     * @param {string} blob_id
     * @param {string} snapshot_hash
     */
    constructor(cid, epoch, scope, blob_id, snapshot_hash) {
        const ptr0 = passStringToWasm0(cid, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(scope, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passStringToWasm0(blob_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passStringToWasm0(snapshot_hash, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len3 = WASM_VECTOR_LEN;
        const ret = wasm.archiveblobaad_new(ptr0, len0, epoch, ptr1, len1, ptr2, len2, ptr3, len3);
        this.__wbg_ptr = ret >>> 0;
        ArchiveBlobAadFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * @returns {Uint8Array}
     */
    to_bytes() {
        const ret = wasm.archiveblobaad_to_bytes(this.__wbg_ptr);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
}

const ArchiveKeyWrapInfoFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_archivekeywrapinfo_free(ptr >>> 0, 1));

export class ArchiveKeyWrapInfo {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(ArchiveKeyWrapInfo.prototype);
        obj.__wbg_ptr = ptr;
        ArchiveKeyWrapInfoFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        ArchiveKeyWrapInfoFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_archivekeywrapinfo_free(ptr, 0);
    }
    /**
     * @param {string} channel_id
     * @param {bigint} group_generation
     * @param {bigint} epoch
     * @param {string} scope
     * @param {string} blob_id
     * @param {string} snapshot_hash
     * @param {string} recipient_key_id
     * @returns {ArchiveKeyWrapInfo}
     */
    static forGeneration(channel_id, group_generation, epoch, scope, blob_id, snapshot_hash, recipient_key_id) {
        const ptr0 = passStringToWasm0(channel_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(scope, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passStringToWasm0(blob_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passStringToWasm0(snapshot_hash, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passStringToWasm0(recipient_key_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len4 = WASM_VECTOR_LEN;
        const ret = wasm.archivekeywrapinfo_forGeneration(ptr0, len0, group_generation, epoch, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4);
        return ArchiveKeyWrapInfo.__wrap(ret);
    }
    /**
     * @param {string} channel_id
     * @param {bigint} epoch
     * @param {string} scope
     * @param {string} blob_id
     * @param {string} snapshot_hash
     * @param {string} recipient_key_id
     */
    constructor(channel_id, epoch, scope, blob_id, snapshot_hash, recipient_key_id) {
        const ptr0 = passStringToWasm0(channel_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(scope, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passStringToWasm0(blob_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passStringToWasm0(snapshot_hash, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passStringToWasm0(recipient_key_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len4 = WASM_VECTOR_LEN;
        const ret = wasm.archivekeywrapinfo_new(ptr0, len0, epoch, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4);
        this.__wbg_ptr = ret >>> 0;
        ArchiveKeyWrapInfoFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * @returns {Uint8Array}
     */
    to_bytes() {
        const ret = wasm.archivekeywrapinfo_to_bytes(this.__wbg_ptr);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
}

const ArchivedMessageFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_archivedmessage_free(ptr >>> 0, 1));
/**
 * Application plaintext recovered from an archived epoch.
 */
export class ArchivedMessage {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(ArchivedMessage.prototype);
        obj.__wbg_ptr = ptr;
        ArchivedMessageFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        ArchivedMessageFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_archivedmessage_free(ptr, 0);
    }
    /**
     * Get the sender ratchet generation.
     * @returns {number}
     */
    get generation() {
        const ret = wasm.archivedmessage_generation(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Whether this message was sent by the archive owner's own leaf.
     * @returns {boolean}
     */
    get own_message() {
        const ret = wasm.archivedmessage_own_message(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * Get the sender's leaf index.
     * @returns {number}
     */
    get sender_index() {
        const ret = wasm.archivedmessage_sender_index(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Get the additional authenticated data.
     * @returns {Uint8Array}
     */
    get aad() {
        const ret = wasm.archivedmessage_aad(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * Get the MLS epoch.
     * @returns {bigint}
     */
    get epoch() {
        const ret = wasm.archivedmessage_epoch(this.__wbg_ptr);
        return BigInt.asUintN(64, ret);
    }
    /**
     * Get the decrypted application content.
     * @returns {Uint8Array}
     */
    get content() {
        const ret = wasm.archivedmessage_content(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
}

const ArchivedSenderDataFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_archivedsenderdata_free(ptr >>> 0, 1));
/**
 * Sender data decoded from an archived epoch.
 */
export class ArchivedSenderData {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(ArchivedSenderData.prototype);
        obj.__wbg_ptr = ptr;
        ArchivedSenderDataFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        ArchivedSenderDataFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_archivedsenderdata_free(ptr, 0);
    }
    /**
     * Get the sender ratchet generation.
     * @returns {number}
     */
    get generation() {
        const ret = wasm.archivedsenderdata_generation(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Whether this message was sent by the archive owner's own leaf.
     * @returns {boolean}
     */
    get own_message() {
        const ret = wasm.archivedsenderdata_own_message(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * Get the MLS content type.
     * @returns {string}
     */
    get content_type() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.archivedsenderdata_content_type(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Get the sender's leaf index.
     * @returns {number}
     */
    get sender_index() {
        const ret = wasm.archivedsenderdata_sender_index(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Get the MLS epoch.
     * @returns {bigint}
     */
    get epoch() {
        const ret = wasm.archivedmessage_epoch(this.__wbg_ptr);
        return BigInt.asUintN(64, ret);
    }
}

const BatchDecryptOutputFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_batchdecryptoutput_free(ptr >>> 0, 1));
/**
 * Result of a deferred application-only batch decryption.
 */
export class BatchDecryptOutput {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(BatchDecryptOutput.prototype);
        obj.__wbg_ptr = ptr;
        BatchDecryptOutputFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        BatchDecryptOutputFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_batchdecryptoutput_free(ptr, 0);
    }
    /**
     * Decrypted plaintext bytes for entry `index`.
     * @param {number} index
     * @returns {Uint8Array | undefined}
     */
    content_at(index) {
        const ret = wasm.batchdecryptoutput_content_at(this.__wbg_ptr, index);
        let v1;
        if (ret[0] !== 0) {
            v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v1;
    }
    /**
     * Typed `MlsErrorCode` string for the failing message, if any.
     * @returns {string | undefined}
     */
    get error_code() {
        const ret = wasm.batchdecryptoutput_error_code(this.__wbg_ptr);
        let v1;
        if (ret[0] !== 0) {
            v1 = getStringFromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v1;
    }
    /**
     * Index of the first failing message, if any.
     * @returns {number | undefined}
     */
    get failed_index() {
        const ret = wasm.batchdecryptoutput_failed_index(this.__wbg_ptr);
        return ret === 0x100000001 ? undefined : ret;
    }
    /**
     * Human-readable error message for the failing message, if any.
     * @returns {string | undefined}
     */
    get error_message() {
        const ret = wasm.batchdecryptoutput_error_message(this.__wbg_ptr);
        let v1;
        if (ret[0] !== 0) {
            v1 = getStringFromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v1;
    }
    /**
     * Materialize all decrypted prefix entries as a JS array of plain objects:
     * `{ content: Uint8Array, sender_index: number, epoch: bigint, aad: Uint8Array }`.
     * @returns {Array<any>}
     */
    to_js_messages() {
        const ret = wasm.batchdecryptoutput_to_js_messages(this.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return takeFromExternrefTable0(ret[0]);
    }
    /**
     * Sender leaf index for entry `index`.
     * @param {number} index
     * @returns {number | undefined}
     */
    sender_index_at(index) {
        const ret = wasm.batchdecryptoutput_sender_index_at(this.__wbg_ptr, index);
        return ret === 0x100000001 ? undefined : ret;
    }
    /**
     * Number of decrypted application messages in the healthy prefix.
     * @returns {number}
     */
    len() {
        const ret = wasm.batchdecryptoutput_len(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * AAD bytes for entry `index`.
     * @param {number} index
     * @returns {Uint8Array | undefined}
     */
    aad_at(index) {
        const ret = wasm.batchdecryptoutput_aad_at(this.__wbg_ptr, index);
        let v1;
        if (ret[0] !== 0) {
            v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v1;
    }
    /**
     * MLS epoch for entry `index`.
     * @param {number} index
     * @returns {bigint | undefined}
     */
    epoch_at(index) {
        const ret = wasm.batchdecryptoutput_epoch_at(this.__wbg_ptr, index);
        return ret[0] === 0 ? undefined : BigInt.asUintN(64, ret[1]);
    }
    /**
     * True if no messages were decrypted.
     * @returns {boolean}
     */
    is_empty() {
        const ret = wasm.batchdecryptoutput_is_empty(this.__wbg_ptr);
        return ret !== 0;
    }
}

const CommitBundleFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_commitbundle_free(ptr >>> 0, 1));
/**
 * Bundle containing commit message and optional welcome
 */
export class CommitBundle {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(CommitBundle.prototype);
        obj.__wbg_ptr = ptr;
        CommitBundleFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        CommitBundleFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_commitbundle_free(ptr, 0);
    }
    /**
     * Get the group info bytes
     * @returns {Uint8Array | undefined}
     */
    get group_info() {
        const ret = wasm.commitbundle_group_info(this.__wbg_ptr);
        let v1;
        if (ret[0] !== 0) {
            v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v1;
    }
    /**
     * Check if this commit includes a welcome (new members added)
     * @returns {boolean}
     */
    has_welcome() {
        const ret = wasm.commitbundle_has_welcome(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * Get commit as Uint8Array
     * @returns {Uint8Array}
     */
    commit_as_uint8array() {
        const ret = wasm.commitbundle_commit_as_uint8array(this.__wbg_ptr);
        return ret;
    }
    /**
     * Get welcome as Uint8Array (returns empty if no welcome)
     * @returns {Uint8Array}
     */
    welcome_as_uint8array() {
        const ret = wasm.commitbundle_welcome_as_uint8array(this.__wbg_ptr);
        return ret;
    }
    /**
     * Get the commit message bytes
     * @returns {Uint8Array}
     */
    get commit() {
        const ret = wasm.commitbundle_commit(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * Get the welcome message bytes (if any new members were added)
     * @returns {Uint8Array | undefined}
     */
    get welcome() {
        const ret = wasm.commitbundle_welcome(this.__wbg_ptr);
        let v1;
        if (ret[0] !== 0) {
            v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v1;
    }
}

const EncryptedArchiveBlobFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_encryptedarchiveblob_free(ptr >>> 0, 1));

export class EncryptedArchiveBlob {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(EncryptedArchiveBlob.prototype);
        obj.__wbg_ptr = ptr;
        EncryptedArchiveBlobFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        EncryptedArchiveBlobFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_encryptedarchiveblob_free(ptr, 0);
    }
    /**
     * @returns {Uint8Array}
     */
    get ciphertext() {
        const ret = wasm.encryptedarchiveblob_ciphertext(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @returns {Uint8Array}
     */
    get adk() {
        const ret = wasm.encryptedarchiveblob_adk(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @returns {Uint8Array}
     */
    get nonce() {
        const ret = wasm.encryptedarchiveblob_nonce(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @returns {Uint8Array}
     */
    get aead_aad() {
        const ret = wasm.encryptedarchiveblob_aead_aad(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
}

const ExportedEpochArchiveV2Finalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_exportedepocharchivev2_free(ptr >>> 0, 1));

export class ExportedEpochArchiveV2 {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(ExportedEpochArchiveV2.prototype);
        obj.__wbg_ptr = ptr;
        ExportedEpochArchiveV2Finalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        ExportedEpochArchiveV2Finalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_exportedepocharchivev2_free(ptr, 0);
    }
    /**
     * @returns {Uint8Array}
     */
    get archive_bytes() {
        const ret = wasm.exportedepocharchivev2_archive_bytes(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @returns {Uint8Array}
     */
    get snapshot_hash() {
        const ret = wasm.exportedepocharchivev2_snapshot_hash(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @returns {Uint8Array}
     */
    get snapshot_bytes() {
        const ret = wasm.exportedepocharchivev2_snapshot_bytes(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
}

const ExternalJoinResultFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_externaljoinresult_free(ptr >>> 0, 1));
/**
 * Result of an external join (self-join with GroupInfo)
 */
export class ExternalJoinResult {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(ExternalJoinResult.prototype);
        obj.__wbg_ptr = ptr;
        ExternalJoinResultFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        ExternalJoinResultFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_externaljoinresult_free(ptr, 0);
    }
    /**
     * Get the joined group
     * @returns {Group | undefined}
     */
    get group() {
        const ret = wasm.externaljoinresult_group(this.__wbg_ptr);
        return ret === 0 ? undefined : Group.__wrap(ret);
    }
    /**
     * Get the commit message to broadcast
     * @returns {Uint8Array}
     */
    get commit() {
        const ret = wasm.externaljoinresult_commit(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
}

const GroupFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_group_free(ptr >>> 0, 1));
/**
 * An MLS Group representing an encrypted channel
 */
export class Group {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(Group.prototype);
        obj.__wbg_ptr = ptr;
        GroupFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        GroupFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_group_free(ptr, 0);
    }
    /**
     * Create a new group (legacy API, uses group_id string directly)
     * @param {Provider} provider
     * @param {Identity} founder
     * @param {string} group_id
     * @returns {Group}
     */
    static create_new(provider, founder, group_id) {
        _assertClass(provider, Provider);
        _assertClass(founder, Identity);
        const ptr0 = passStringToWasm0(group_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.group_create_new(provider.__wbg_ptr, founder.__wbg_ptr, ptr0, len0);
        return Group.__wrap(ret);
    }
    /**
     * Persist the group's current state to the Provider's storage.
     *
     * MUST be called after processing application messages (decrypt) to save
     * the updated ratchet/secret tree state. Without this, a Provider restore
     * (e.g., on page reload) will load stale ratchet state, causing
     * SecretReuseError for messages that were already decrypted.
     * @param {Provider} provider
     */
    save_state(provider) {
        _assertClass(provider, Provider);
        const ret = wasm.group_save_state(this.__wbg_ptr, provider.__wbg_ptr);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * Delete this group's persisted OpenMLS state from the Provider storage.
     *
     * Use when the local user leaves or is removed from a channel. This clears
     * the old MLS group state so a later re-add with the same CID can join from
     * a fresh Welcome without colliding with stale provider records.
     * @param {Provider} provider
     */
    delete_state(provider) {
        _assertClass(provider, Provider);
        const ret = wasm.group_delete_state(this.__wbg_ptr, provider.__wbg_ptr);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * Join a group via External Commit
     *
     * This allows a user to join a group without needing a Welcome message,
     * using only the GroupInfo.
     *
     * # Arguments
     * * `provider` - Crypto provider
     * * `identity` - Identity of the joiner
     * * `group_info` - Serialized GroupInfo bytes
     * * `ratchet_tree` - Optional ratchet tree
     *
     * # Returns
     * ExternalJoinResult containing the joined group and commit message to broadcast
     * @param {Provider} provider
     * @param {Identity} identity
     * @param {Uint8Array} group_info
     * @param {RatchetTree | null} [ratchet_tree]
     * @returns {ExternalJoinResult}
     */
    static join_external(provider, identity, group_info, ratchet_tree) {
        _assertClass(provider, Provider);
        _assertClass(identity, Identity);
        const ptr0 = passArray8ToWasm0(group_info, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ptr1 = 0;
        if (!isLikeNone(ratchet_tree)) {
            _assertClass(ratchet_tree, RatchetTree);
            ptr1 = ratchet_tree.__destroy_into_raw();
        }
        const ret = wasm.group_join_external(provider.__wbg_ptr, identity.__wbg_ptr, ptr0, len0, ptr1);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ExternalJoinResult.__wrap(ret[0]);
    }
    /**
     * Create a new group with a CID from Ermis
     *
     * # Arguments
     * * `provider` - Crypto provider
     * * `founder` - Identity of the group creator
     * * `cid` - Channel ID from Ermis (e.g., "team:channel_abc123")
     *
     * # Example
     * ```javascript
     * const group = Group.create_with_cid(provider, identity, "team:my_channel");
     * ```
     * @param {Provider} provider
     * @param {Identity} founder
     * @param {string} cid
     * @returns {Group}
     */
    static create_with_cid(provider, founder, cid) {
        _assertClass(provider, Provider);
        _assertClass(founder, Identity);
        const ptr0 = passStringToWasm0(cid, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.group_create_with_cid(provider.__wbg_ptr, founder.__wbg_ptr, ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Group.__wrap(ret[0]);
    }
    /**
     * Join a group using a Welcome message
     *
     * # Arguments
     * * `provider` - Crypto provider
     * * `welcome` - Serialized Welcome message bytes
     * * `ratchet_tree` - Optional ratchet tree (if not embedded in welcome)
     * @param {Provider} provider
     * @param {Uint8Array} welcome
     * @param {RatchetTree | null} [ratchet_tree]
     * @returns {Group}
     */
    static join_with_welcome(provider, welcome, ratchet_tree) {
        _assertClass(provider, Provider);
        const ptr0 = passArray8ToWasm0(welcome, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ptr1 = 0;
        if (!isLikeNone(ratchet_tree)) {
            _assertClass(ratchet_tree, RatchetTree);
            ptr1 = ratchet_tree.__destroy_into_raw();
        }
        const ret = wasm.group_join_with_welcome(provider.__wbg_ptr, ptr0, len0, ptr1);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Group.__wrap(ret[0]);
    }
    /**
     * Load a generation-aware group using exact MLS GroupId bytes.
     * @param {Provider} provider
     * @param {Uint8Array} group_id_bytes
     * @returns {Group}
     */
    static load_with_group_id(provider, group_id_bytes) {
        _assertClass(provider, Provider);
        const ptr0 = passArray8ToWasm0(group_id_bytes, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.group_load_with_group_id(provider.__wbg_ptr, ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Group.__wrap(ret[0]);
    }
    /**
     * Create a generation-aware group using explicit MLS GroupId bytes.
     * @param {Provider} provider
     * @param {Identity} founder
     * @param {Uint8Array} group_id_bytes
     * @returns {Group}
     */
    static create_with_group_id(provider, founder, group_id_bytes) {
        _assertClass(provider, Provider);
        _assertClass(founder, Identity);
        const ptr0 = passArray8ToWasm0(group_id_bytes, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.group_create_with_group_id(provider.__wbg_ptr, founder.__wbg_ptr, ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Group.__wrap(ret[0]);
    }
    /**
     * Join using a Welcome while preserving a stable typed error. Clients may
     * automatically fall back to external join only for
     * `MlsErrorCode::NoMatchingKeyPackage`; every other error must fail closed.
     * @param {Provider} provider
     * @param {Uint8Array} welcome
     * @param {RatchetTree | null} [ratchet_tree]
     * @returns {Group}
     */
    static join_with_welcome_typed(provider, welcome, ratchet_tree) {
        _assertClass(provider, Provider);
        const ptr0 = passArray8ToWasm0(welcome, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ptr1 = 0;
        if (!isLikeNone(ratchet_tree)) {
            _assertClass(ratchet_tree, RatchetTree);
            ptr1 = ratchet_tree.__destroy_into_raw();
        }
        const ret = wasm.group_join_with_welcome_typed(provider.__wbg_ptr, ptr0, len0, ptr1);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Group.__wrap(ret[0]);
    }
    /**
     * Typed opt-in expiry policy; caller uses a pending isolated provider and
     * waits for durable backend acceptance/checkpoints before publishing Ready.
     * @param {Provider} provider
     * @param {Identity} identity
     * @param {Uint8Array} group_info
     * @param {RatchetTree | null | undefined} ratchet_tree
     * @param {boolean} allow_expired_tree_leaves
     * @returns {ExternalJoinResult}
     */
    static join_external_with_policy(provider, identity, group_info, ratchet_tree, allow_expired_tree_leaves) {
        _assertClass(provider, Provider);
        _assertClass(identity, Identity);
        const ptr0 = passArray8ToWasm0(group_info, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ptr1 = 0;
        if (!isLikeNone(ratchet_tree)) {
            _assertClass(ratchet_tree, RatchetTree);
            ptr1 = ratchet_tree.__destroy_into_raw();
        }
        const ret = wasm.group_join_external_with_policy(provider.__wbg_ptr, identity.__wbg_ptr, ptr0, len0, ptr1, allow_expired_tree_leaves);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ExternalJoinResult.__wrap(ret[0]);
    }
    /**
     * Opt-in checked AllowExpired for a Welcome tree. The caller mutates a
     * candidate provider and persists it before publishing the new group.
     * @param {Provider} provider
     * @param {Uint8Array} welcome
     * @param {RatchetTree | null | undefined} ratchet_tree
     * @param {boolean} allow_expired_tree_leaves
     * @returns {Group}
     */
    static join_with_welcome_with_policy(provider, welcome, ratchet_tree, allow_expired_tree_leaves) {
        _assertClass(provider, Provider);
        const ptr0 = passArray8ToWasm0(welcome, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ptr1 = 0;
        if (!isLikeNone(ratchet_tree)) {
            _assertClass(ratchet_tree, RatchetTree);
            ptr1 = ratchet_tree.__destroy_into_raw();
        }
        const ret = wasm.group_join_with_welcome_with_policy(provider.__wbg_ptr, ptr0, len0, ptr1, allow_expired_tree_leaves);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Group.__wrap(ret[0]);
    }
    /**
     * Join a group using a Welcome (legacy API)
     * @param {Provider} provider
     * @param {Uint8Array} welcome
     * @param {RatchetTree} ratchet_tree
     * @returns {Group}
     */
    static join(provider, welcome, ratchet_tree) {
        _assertClass(provider, Provider);
        const ptr0 = passArray8ToWasm0(welcome, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        _assertClass(ratchet_tree, RatchetTree);
        var ptr1 = ratchet_tree.__destroy_into_raw();
        const ret = wasm.group_join(provider.__wbg_ptr, ptr0, len0, ptr1);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Group.__wrap(ret[0]);
    }
    /**
     * Load a group from the Provider's storage by CID
     *
     * After restoring a Provider from bytes (IndexedDB), call this to reopen
     * a group that was previously created or joined.
     *
     * # Arguments
     * * `provider` - Crypto provider (restored from bytes)
     * * `cid` - Channel ID (e.g., "team:channel_abc123")
     * @param {Provider} provider
     * @param {string} cid
     * @returns {Group}
     */
    static load(provider, cid) {
        _assertClass(provider, Provider);
        const ptr0 = passStringToWasm0(cid, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.group_load(provider.__wbg_ptr, ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Group.__wrap(ret[0]);
    }
    /**
     * Add members and commit immediately (convenience method)
     *
     * Use this when you want to add members without batching.
     * For batch operations, use `propose_add_member` + `commit_pending_proposals`.
     * @param {Provider} provider
     * @param {Identity} sender
     * @param {KeyPackage[]} new_members
     * @returns {CommitBundle}
     */
    add_members(provider, sender, new_members) {
        _assertClass(provider, Provider);
        _assertClass(sender, Identity);
        const ptr0 = passArrayJsValueToWasm0(new_members, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.group_add_members(this.__wbg_ptr, provider.__wbg_ptr, sender.__wbg_ptr, ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return CommitBundle.__wrap(ret[0]);
    }
    /**
     * Remove ALL devices of a user by user_id and commit immediately
     *
     * A user with N devices will have N leaf nodes in the group.
     * This method finds all of them and removes them in a single commit.
     * @param {Provider} provider
     * @param {Identity} sender
     * @param {string} user_id
     * @returns {CommitBundle}
     */
    remove_user(provider, sender, user_id) {
        _assertClass(provider, Provider);
        _assertClass(sender, Identity);
        const ptr0 = passStringToWasm0(user_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.group_remove_user(this.__wbg_ptr, provider.__wbg_ptr, sender.__wbg_ptr, ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return CommitBundle.__wrap(ret[0]);
    }
    /**
     * Key rotation with immediate commit (convenience method)
     * @param {Provider} provider
     * @param {Identity} sender
     * @returns {CommitBundle}
     */
    self_update(provider, sender) {
        _assertClass(provider, Provider);
        _assertClass(sender, Identity);
        const ret = wasm.group_self_update(this.__wbg_ptr, provider.__wbg_ptr, sender.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return CommitBundle.__wrap(ret[0]);
    }
    /**
     * Remove multiple users (all their devices) and commit immediately
     *
     * Each user_id may have multiple leaf nodes (devices).
     * This method finds ALL leaf nodes for ALL specified users
     * and removes them in a single commit.
     * @param {Provider} provider
     * @param {Identity} sender
     * @param {string[]} user_ids
     * @returns {CommitBundle}
     */
    remove_users(provider, sender, user_ids) {
        _assertClass(provider, Provider);
        _assertClass(sender, Identity);
        const ptr0 = passArrayJsValueToWasm0(user_ids, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.group_remove_users(this.__wbg_ptr, provider.__wbg_ptr, sender.__wbg_ptr, ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return CommitBundle.__wrap(ret[0]);
    }
    /**
     * Remove members and commit immediately (convenience method)
     * @param {Provider} provider
     * @param {Identity} sender
     * @param {Uint32Array} member_indices
     * @returns {CommitBundle}
     */
    remove_members(provider, sender, member_indices) {
        _assertClass(provider, Provider);
        _assertClass(sender, Identity);
        const ptr0 = passArray32ToWasm0(member_indices, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.group_remove_members(this.__wbg_ptr, provider.__wbg_ptr, sender.__wbg_ptr, ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return CommitBundle.__wrap(ret[0]);
    }
    /**
     * Discard the pending commit (rollback)
     * @param {Provider} provider
     */
    clear_pending_commit(provider) {
        _assertClass(provider, Provider);
        const ret = wasm.group_clear_pending_commit(this.__wbg_ptr, provider.__wbg_ptr);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * Create one inline commit containing removals, adds, and/or a self-update.
     *
     * This API uses `commit_builder().consume_proposal_store(false)` so the
     * resulting commit contains only the changes requested by this call. The
     * remove/add proposals are owned by the commit and encoded by value, which
     * avoids receivers depending on standalone proposal messages being delivered
     * before the commit.
     * @param {Provider} provider
     * @param {Identity} sender
     * @param {string[]} remove_user_ids
     * @param {KeyPackage[]} add_members
     * @param {boolean} force_self_update
     * @returns {CommitBundle}
     */
    commit_group_changes(provider, sender, remove_user_ids, add_members, force_self_update) {
        _assertClass(provider, Provider);
        _assertClass(sender, Identity);
        const ptr0 = passArrayJsValueToWasm0(remove_user_ids, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayJsValueToWasm0(add_members, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.group_commit_group_changes(this.__wbg_ptr, provider.__wbg_ptr, sender.__wbg_ptr, ptr0, len0, ptr1, len1, force_self_update);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return CommitBundle.__wrap(ret[0]);
    }
    /**
     * Merge the pending commit after DS confirmation
     * @param {Provider} provider
     */
    merge_pending_commit(provider) {
        _assertClass(provider, Provider);
        const ret = wasm.group_merge_pending_commit(this.__wbg_ptr, provider.__wbg_ptr);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * Create one inline commit that removes one or more members.
     * @param {Provider} provider
     * @param {Identity} sender
     * @param {string[]} remove_user_ids
     * @returns {CommitBundle}
     */
    commit_member_removals(provider, sender, remove_user_ids) {
        _assertClass(provider, Provider);
        _assertClass(sender, Identity);
        const ptr0 = passArrayJsValueToWasm0(remove_user_ids, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.group_commit_member_removals(this.__wbg_ptr, provider.__wbg_ptr, sender.__wbg_ptr, ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return CommitBundle.__wrap(ret[0]);
    }
    /**
     * Combined propose and commit for adding a single member
     * This is kept for backwards compatibility with demo code
     * @param {Provider} provider
     * @param {Identity} sender
     * @param {KeyPackage} new_member
     * @returns {AddMessages}
     */
    propose_and_commit_add(provider, sender, new_member) {
        _assertClass(provider, Provider);
        _assertClass(sender, Identity);
        _assertClass(new_member, KeyPackage);
        const ret = wasm.group_propose_and_commit_add(this.__wbg_ptr, provider.__wbg_ptr, sender.__wbg_ptr, new_member.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return AddMessages.__wrap(ret[0]);
    }
    /**
     * Commit all pending proposals
     *
     * This creates a commit message that includes all queued proposals.
     * Use `merge_pending_commit` after the DS confirms the commit.
     * @param {Provider} provider
     * @param {Identity} sender
     * @returns {CommitBundle}
     */
    commit_pending_proposals(provider, sender) {
        _assertClass(provider, Provider);
        _assertClass(sender, Identity);
        const ret = wasm.group_commit_pending_proposals(this.__wbg_ptr, provider.__wbg_ptr, sender.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return CommitBundle.__wrap(ret[0]);
    }
    /**
     * Create one inline commit that removes stale members and adds new members.
     *
     * This is an intent-specific wrapper for SDK callsites. It intentionally
     * shares the implementation of `commit_group_changes` so duplicate
     * add/remove validation cannot drift.
     * @param {Provider} provider
     * @param {Identity} sender
     * @param {string[]} remove_user_ids
     * @param {KeyPackage[]} add_members
     * @returns {CommitBundle}
     */
    commit_member_add_with_removals(provider, sender, remove_user_ids, add_members) {
        _assertClass(provider, Provider);
        _assertClass(sender, Identity);
        const ptr0 = passArrayJsValueToWasm0(remove_user_ids, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayJsValueToWasm0(add_members, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.group_commit_member_add_with_removals(this.__wbg_ptr, provider.__wbg_ptr, sender.__wbg_ptr, ptr0, len0, ptr1, len1);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return CommitBundle.__wrap(ret[0]);
    }
    /**
     * Create one inline commit that removes stale members and rotates the sender leaf.
     * @param {Provider} provider
     * @param {Identity} sender
     * @param {string[]} remove_user_ids
     * @returns {CommitBundle}
     */
    commit_self_update_with_removals(provider, sender, remove_user_ids) {
        _assertClass(provider, Provider);
        _assertClass(sender, Identity);
        const ptr0 = passArrayJsValueToWasm0(remove_user_ids, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.group_commit_self_update_with_removals(this.__wbg_ptr, provider.__wbg_ptr, sender.__wbg_ptr, ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return CommitBundle.__wrap(ret[0]);
    }
    /**
     * Add a user with multiple devices and commit immediately
     *
     * Each KeyPackage represents one device of the same user.
     * All devices are added in a single commit.
     * @param {Provider} provider
     * @param {Identity} sender
     * @param {KeyPackage[]} device_key_packages
     * @returns {CommitBundle}
     */
    add_user(provider, sender, device_key_packages) {
        _assertClass(provider, Provider);
        _assertClass(sender, Identity);
        const ptr0 = passArrayJsValueToWasm0(device_key_packages, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.group_add_user(this.__wbg_ptr, provider.__wbg_ptr, sender.__wbg_ptr, ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return CommitBundle.__wrap(ret[0]);
    }
    /**
     * Same signature/tree/lifetime checks as production external join, with
     * explicit policy and no commit build/finalize, storage writes or KP use.
     * Embedded ratchet tree and external_pub are required by that boundary.
     * @param {Provider} provider
     * @param {Identity} identity
     * @param {Uint8Array} group_info
     * @param {boolean} allow_expired_tree_leaves
     * @returns {GroupInfoValidation}
     */
    static validate_group_info_with_policy(provider, identity, group_info, allow_expired_tree_leaves) {
        _assertClass(provider, Provider);
        _assertClass(identity, Identity);
        const ptr0 = passArray8ToWasm0(group_info, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.group_validate_group_info_with_policy(provider.__wbg_ptr, identity.__wbg_ptr, ptr0, len0, allow_expired_tree_leaves);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return GroupInfoValidation.__wrap(ret[0]);
    }
    /**
     * Export a secret key derived from the group state
     *
     * Useful for deriving encryption keys for media streams, etc.
     * @param {Provider} provider
     * @param {string} label
     * @param {Uint8Array} context
     * @param {number} key_length
     * @returns {Uint8Array}
     */
    export_key(provider, label, context, key_length) {
        _assertClass(provider, Provider);
        const ptr0 = passStringToWasm0(label, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArray8ToWasm0(context, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.group_export_key(this.__wbg_ptr, provider.__wbg_ptr, ptr0, len0, ptr1, len1, key_length);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v3 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v3;
    }
    /**
     * Check if the group is in operational state
     *
     * Returns false if there's a pending commit or the group is inactive
     * @returns {boolean}
     */
    is_operational() {
        const ret = wasm.group_is_operational(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * Get the local member's leaf index
     * @returns {number}
     */
    own_leaf_index() {
        const ret = wasm.group_own_leaf_index(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Export V2 archive bytes plus canonical member snapshot.
     * @returns {ExportedEpochArchiveV2}
     */
    archive_epoch_v2() {
        const ret = wasm.group_archive_epoch_v2(this.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ExportedEpochArchiveV2.__wrap(ret[0]);
    }
    /**
     * Export group info for external commits
     *
     * # Arguments
     * * `with_ratchet_tree` - Whether to include the ratchet tree in the group info
     * @param {Provider} provider
     * @param {Identity} sender
     * @param {boolean} with_ratchet_tree
     * @returns {Uint8Array}
     */
    export_group_info(provider, sender, with_ratchet_tree) {
        _assertClass(provider, Provider);
        _assertClass(sender, Identity);
        const ret = wasm.group_export_group_info(this.__wbg_ptr, provider.__wbg_ptr, sender.__wbg_ptr, with_ratchet_tree);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * Get a member by user_id (returns first match)
     * @param {string} user_id
     * @returns {MemberInfo | undefined}
     */
    member_by_user_id(user_id) {
        const ptr0 = passStringToWasm0(user_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.group_member_by_user_id(this.__wbg_ptr, ptr0, len0);
        return ret === 0 ? undefined : MemberInfo.__wrap(ret);
    }
    /**
     * Check if there's a pending commit that hasn't been merged
     * @returns {boolean}
     */
    has_pending_commit() {
        const ret = wasm.group_has_pending_commit(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * Get ALL members (leaf nodes) for a given user_id
     *
     * A user with N devices will have N entries in the group.
     * Use this to find all leaf indices for a multi-device user.
     * @param {string} user_id
     * @returns {MemberInfo[]}
     */
    members_by_user_id(user_id) {
        const ptr0 = passStringToWasm0(user_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.group_members_by_user_id(this.__wbg_ptr, ptr0, len0);
        var v2 = getArrayJsValueFromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v2;
    }
    /**
     * Export the ratchet tree for sharing with new members
     * @returns {RatchetTree}
     */
    export_ratchet_tree() {
        const ret = wasm.group_export_ratchet_tree(this.__wbg_ptr);
        return RatchetTree.__wrap(ret);
    }
    /**
     * Export the current epoch archive for historical message recovery.
     *
     * The returned bytes contain MLS secret material. Applications must encrypt
     * them with their PIN/vault key before uploading or persisting outside the
     * local device.
     * @returns {Uint8Array}
     */
    archive_current_epoch() {
        const ret = wasm.group_archive_current_epoch(this.__wbg_ptr);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * Get the CID (group_id as string)
     *
     * This returns the original cid string used to create the group,
     * matching the Ermis channel cid format (e.g., "team:channel_abc123")
     * @returns {string}
     */
    cid() {
        let deferred2_0;
        let deferred2_1;
        try {
            const ret = wasm.group_cid(this.__wbg_ptr);
            var ptr1 = ret[0];
            var len1 = ret[1];
            if (ret[3]) {
                ptr1 = 0; len1 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred2_0 = ptr1;
            deferred2_1 = len1;
            return getStringFromWasm0(ptr1, len1);
        } finally {
            wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
        }
    }
    /**
     * Get current epoch number
     *
     * Epoch increases with each commit
     * @returns {bigint}
     */
    epoch() {
        const ret = wasm.group_epoch(this.__wbg_ptr);
        return BigInt.asUintN(64, ret);
    }
    /**
     * Get all members in the group
     * @returns {MemberInfo[]}
     */
    members() {
        const ret = wasm.group_members(this.__wbg_ptr);
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * Get the raw group_id bytes
     * @returns {Uint8Array}
     */
    group_id() {
        const ret = wasm.group_group_id(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * Leave the group by creating a self-remove proposal
     *
     * Creates a Remove Proposal for the caller's own leaf node.
     * This proposal must be sent to the server and committed by another member.
     * The caller should NOT commit this proposal themselves.
     *
     * Returns the serialized proposal message bytes.
     * @param {Provider} provider
     * @param {Identity} sender
     * @returns {Uint8Array}
     */
    leave_group(provider, sender) {
        _assertClass(provider, Provider);
        _assertClass(sender, Identity);
        const ret = wasm.group_leave_group(this.__wbg_ptr, provider.__wbg_ptr, sender.__wbg_ptr);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * Propose adding a user with multiple devices (does NOT commit immediately)
     *
     * Each KeyPackage represents one device. Creates one add proposal
     * per device, all queued as pending proposals.
     * Call `commit_pending_proposals` to batch them into a single commit.
     * @param {Provider} provider
     * @param {Identity} sender
     * @param {KeyPackage[]} device_key_packages
     * @returns {ProposalMessage[]}
     */
    propose_add_user(provider, sender, device_key_packages) {
        _assertClass(provider, Provider);
        _assertClass(sender, Identity);
        const ptr0 = passArrayJsValueToWasm0(device_key_packages, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.group_propose_add_user(this.__wbg_ptr, provider.__wbg_ptr, sender.__wbg_ptr, ptr0, len0);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v2 = getArrayJsValueFromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v2;
    }
    /**
     * Propose adding a new member (does NOT commit immediately)
     *
     * Use this when you want to batch multiple proposals before committing.
     * Call `commit_pending_proposals` after queuing all proposals.
     * @param {Provider} provider
     * @param {Identity} sender
     * @param {KeyPackage} new_member
     * @returns {ProposalMessage}
     */
    propose_add_member(provider, sender, new_member) {
        _assertClass(provider, Provider);
        _assertClass(sender, Identity);
        _assertClass(new_member, KeyPackage);
        const ret = wasm.group_propose_add_member(this.__wbg_ptr, provider.__wbg_ptr, sender.__wbg_ptr, new_member.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ProposalMessage.__wrap(ret[0]);
    }
    /**
     * Propose removing ALL devices of a user by user_id
     *
     * A user with N devices will have N leaf nodes. This creates
     * one remove proposal per device. Call `commit_pending_proposals`
     * after this to finalize all removals in a single commit.
     * @param {Provider} provider
     * @param {Identity} sender
     * @param {string} user_id
     * @returns {ProposalMessage[]}
     */
    propose_remove_user(provider, sender, user_id) {
        _assertClass(provider, Provider);
        _assertClass(sender, Identity);
        const ptr0 = passStringToWasm0(user_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.group_propose_remove_user(this.__wbg_ptr, provider.__wbg_ptr, sender.__wbg_ptr, ptr0, len0);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v2 = getArrayJsValueFromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v2;
    }
    /**
     * Propose a self-update (key rotation for forward secrecy)
     * @param {Provider} provider
     * @param {Identity} sender
     * @returns {ProposalMessage}
     */
    propose_self_update(provider, sender) {
        _assertClass(provider, Provider);
        _assertClass(sender, Identity);
        const ret = wasm.group_propose_self_update(this.__wbg_ptr, provider.__wbg_ptr, sender.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ProposalMessage.__wrap(ret[0]);
    }
    /**
     * Propose removing a member by leaf index
     *
     * Use `member_by_user_id` to get the leaf index from a user_id.
     * @param {Provider} provider
     * @param {Identity} sender
     * @param {number} member_index
     * @returns {ProposalMessage}
     */
    propose_remove_member(provider, sender, member_index) {
        _assertClass(provider, Provider);
        _assertClass(sender, Identity);
        const ret = wasm.group_propose_remove_member(this.__wbg_ptr, provider.__wbg_ptr, sender.__wbg_ptr, member_index);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ProposalMessage.__wrap(ret[0]);
    }
    /**
     * Clear all pending proposals without committing
     * @param {Provider} provider
     */
    clear_pending_proposals(provider) {
        _assertClass(provider, Provider);
        const ret = wasm.group_clear_pending_proposals(this.__wbg_ptr, provider.__wbg_ptr);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * Get the number of pending proposals
     * @returns {number}
     */
    pending_proposals_count() {
        const ret = wasm.group_pending_proposals_count(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Propose removing a member by user_id
     *
     * This is a convenience method that finds the member by credential
     * and proposes their removal.
     * Note: This only removes ONE leaf node. For multi-device users,
     * use `propose_remove_user` instead.
     * @param {Provider} provider
     * @param {Identity} sender
     * @param {string} user_id
     * @returns {ProposalMessage}
     */
    propose_remove_member_by_user_id(provider, sender, user_id) {
        _assertClass(provider, Provider);
        _assertClass(sender, Identity);
        const ptr0 = passStringToWasm0(user_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.group_propose_remove_member_by_user_id(this.__wbg_ptr, provider.__wbg_ptr, sender.__wbg_ptr, ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ProposalMessage.__wrap(ret[0]);
    }
    /**
     * Create an encrypted message
     *
     * # Arguments
     * * `provider` - Crypto provider
     * * `sender` - Identity of the sender
     * * `plaintext` - The message content to encrypt
     * 1
     * # Returns
     * Serialized encrypted MLS message
     * @param {Provider} provider
     * @param {Identity} sender
     * @param {Uint8Array} plaintext
     * @returns {Uint8Array}
     */
    create_message(provider, sender, plaintext) {
        _assertClass(provider, Provider);
        _assertClass(sender, Identity);
        const ptr0 = passArray8ToWasm0(plaintext, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.group_create_message(this.__wbg_ptr, provider.__wbg_ptr, sender.__wbg_ptr, ptr0, len0);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v2 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v2;
    }
    /**
     * Process an incoming message (decrypt or handle proposal/commit)
     *
     * This method handles all MLS message types:
     * - ApplicationMessage: Returns decrypted content
     * - Proposal: Stores as pending proposal, returns empty content
     * - Commit: Merges the staged commit, returns empty content
     * @param {Provider} provider
     * @param {Uint8Array} msg
     * @returns {ProcessedMessage}
     */
    process_message(provider, msg) {
        _assertClass(provider, Provider);
        const ptr0 = passArray8ToWasm0(msg, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.group_process_message(this.__wbg_ptr, provider.__wbg_ptr, ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ProcessedMessage.__wrap(ret[0]);
    }
    /**
     * Process a durable handshake event using the trusted Bellboy acceptance
     * timestamp. Application messages must continue to use `process_message`.
     * @param {Provider} provider
     * @param {Uint8Array} msg
     * @param {bigint} server_accepted_at_seconds
     * @returns {ProcessedMessage}
     */
    process_message_at(provider, msg, server_accepted_at_seconds) {
        _assertClass(provider, Provider);
        const ptr0 = passArray8ToWasm0(msg, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.group_process_message_at(this.__wbg_ptr, provider.__wbg_ptr, ptr0, len0, server_accepted_at_seconds);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ProcessedMessage.__wrap(ret[0]);
    }
    /**
     * Process message and return raw bytes (legacy API, for backwards compatibility)
     *
     * Returns decrypted bytes for application messages, empty for proposals/commits.
     * @param {Provider} provider
     * @param {Uint8Array} msg
     * @returns {Uint8Array}
     */
    process_message_raw(provider, msg) {
        _assertClass(provider, Provider);
        const ptr0 = passArray8ToWasm0(msg, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.group_process_message_raw(this.__wbg_ptr, provider.__wbg_ptr, ptr0, len0);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v2 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v2;
    }
    /**
     * Create an encrypted message with AAD in one call
     *
     * This is a convenience method that sets AAD and creates the message.
     *
     * # Arguments
     * * `provider` - Crypto provider
     * * `sender` - Identity of the sender
     * * `plaintext` - The message content to encrypt
     * * `aad` - Additional authenticated data (metadata to bind to ciphertext)
     * @param {Provider} provider
     * @param {Identity} sender
     * @param {Uint8Array} plaintext
     * @param {Uint8Array} aad
     * @returns {Uint8Array}
     */
    create_message_with_aad(provider, sender, plaintext, aad) {
        _assertClass(provider, Provider);
        _assertClass(sender, Identity);
        const ptr0 = passArray8ToWasm0(plaintext, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArray8ToWasm0(aad, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.group_create_message_with_aad(this.__wbg_ptr, provider.__wbg_ptr, sender.__wbg_ptr, ptr0, len0, ptr1, len1);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v3 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v3;
    }
    /**
     * Application-only deferred validation: contextual AAD must pass before
     * durable ratchet mutation. Any rejection reloads the previous durable group.
     * @param {Provider} provider
     * @param {Uint8Array} msg
     * @param {Uint8Array | null} [expected_aad]
     * @returns {ProcessedMessage}
     */
    process_application_message(provider, msg, expected_aad) {
        _assertClass(provider, Provider);
        const ptr0 = passArray8ToWasm0(msg, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        var ptr1 = isLikeNone(expected_aad) ? 0 : passArray8ToWasm0(expected_aad, wasm.__wbindgen_malloc);
        var len1 = WASM_VECTOR_LEN;
        const ret = wasm.group_process_application_message(this.__wbg_ptr, provider.__wbg_ptr, ptr0, len0, ptr1, len1);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ProcessedMessage.__wrap(ret[0]);
    }
    /**
     * Context-verified handshake processing for both live and history lanes.
     * @param {Provider} provider
     * @param {Uint8Array} msg
     * @param {string} context_json
     * @param {string} event_id
     * @param {string} cid
     * @param {bigint} group_generation
     * @param {bigint} event_epoch
     * @param {boolean} defer_secret_persistence
     * @returns {ProcessedMessage}
     */
    process_message_with_context(provider, msg, context_json, event_id, cid, group_generation, event_epoch, defer_secret_persistence) {
        _assertClass(provider, Provider);
        const ptr0 = passArray8ToWasm0(msg, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(context_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passStringToWasm0(event_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passStringToWasm0(cid, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len3 = WASM_VECTOR_LEN;
        const ret = wasm.group_process_message_with_context(this.__wbg_ptr, provider.__wbg_ptr, ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, group_generation, event_epoch, defer_secret_persistence);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ProcessedMessage.__wrap(ret[0]);
    }
    /**
     * Decrypt a contiguous batch of encrypted application messages in RAM without
     * persisting message secrets after every item. Caller must commit decrypted
     * plaintexts and persist `group.save_state(provider)` durably before publishing.
     *
     * Non-application messages (Commit/Proposal/PublicMessage) are rejected BEFORE
     * touching MLS state, returning the healthy prefix decrypted so far.
     * @param {Provider} provider
     * @param {Array<any>} ciphertexts
     * @returns {BatchDecryptOutput}
     */
    decrypt_application_batch_deferred(provider, ciphertexts) {
        _assertClass(provider, Provider);
        const ret = wasm.group_decrypt_application_batch_deferred(this.__wbg_ptr, provider.__wbg_ptr, ciphertexts);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return BatchDecryptOutput.__wrap(ret[0]);
    }
    /**
     * Set Additional Authenticated Data (AAD) for the next outgoing message
     *
     * AAD is authenticated but NOT encrypted - use for metadata that needs
     * to be bound cryptographically to the ciphertext (e.g., sender_id, channel_id).
     * AAD is automatically reset after create_message() is called.
     *
     * # Arguments
     * * `aad` - Bytes to use as AAD (typically JSON-serialized metadata)
     * @param {Uint8Array} aad
     */
    set_aad(aad) {
        const ptr0 = passArray8ToWasm0(aad, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.group_set_aad(this.__wbg_ptr, ptr0, len0);
    }
}

const GroupInfoValidationFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_groupinfovalidation_free(ptr >>> 0, 1));

export class GroupInfoValidation {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(GroupInfoValidation.prototype);
        obj.__wbg_ptr = ptr;
        GroupInfoValidationFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        GroupInfoValidationFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_groupinfovalidation_free(ptr, 0);
    }
    /**
     * @returns {Uint8Array}
     */
    get ratchet_tree_sha256() {
        const ret = wasm.groupinfovalidation_ratchet_tree_sha256(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @returns {bigint}
     */
    get epoch() {
        const ret = wasm.groupinfovalidation_epoch(this.__wbg_ptr);
        return BigInt.asUintN(64, ret);
    }
    /**
     * @returns {Uint8Array}
     */
    get group_id() {
        const ret = wasm.groupinfovalidation_group_id(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
}

const HpkeWrappedArchiveDataKeyFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_hpkewrappedarchivedatakey_free(ptr >>> 0, 1));

export class HpkeWrappedArchiveDataKey {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(HpkeWrappedArchiveDataKey.prototype);
        obj.__wbg_ptr = ptr;
        HpkeWrappedArchiveDataKeyFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        HpkeWrappedArchiveDataKeyFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_hpkewrappedarchivedatakey_free(ptr, 0);
    }
    /**
     * @returns {Uint8Array}
     */
    get ciphertext() {
        const ret = wasm.hpkewrappedarchivedatakey_ciphertext(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @param {Uint8Array} bytes
     * @returns {HpkeWrappedArchiveDataKey}
     */
    static from_bytes(bytes) {
        const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.hpkewrappedarchivedatakey_from_bytes(ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return HpkeWrappedArchiveDataKey.__wrap(ret[0]);
    }
    /**
     * @returns {Uint8Array}
     */
    get kem_output() {
        const ret = wasm.hpkewrappedarchivedatakey_kem_output(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @returns {number}
     */
    get ciphersuite() {
        const ret = wasm.hpkewrappedarchivedatakey_ciphersuite(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {Uint8Array}
     */
    to_bytes() {
        const ret = wasm.hpkewrappedarchivedatakey_to_bytes(this.__wbg_ptr);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @returns {Uint8Array}
     */
    get hpke_info() {
        const ret = wasm.hpkewrappedarchivedatakey_hpke_info(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
}

const IdentityFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_identity_free(ptr >>> 0, 1));
/**
 * Represents a user's MLS identity with credentials and signing keys
 */
export class Identity {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(Identity.prototype);
        obj.__wbg_ptr = ptr;
        IdentityFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        IdentityFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_identity_free(ptr, 0);
    }
    /**
     * Restore identity from bytes
     * @param {Provider} provider
     * @param {Uint8Array} bytes
     * @returns {Identity}
     */
    static from_bytes(provider, bytes) {
        _assertClass(provider, Provider);
        const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.identity_from_bytes(provider.__wbg_ptr, ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Identity.__wrap(ret[0]);
    }
    /**
     * Generate a single key package for this identity
     * @param {Provider} provider
     * @returns {KeyPackage}
     */
    key_package(provider) {
        _assertClass(provider, Provider);
        const ret = wasm.identity_key_package(this.__wbg_ptr, provider.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return KeyPackage.__wrap(ret[0]);
    }
    /**
     * Generate multiple key packages for multi-device support
     *
     * # Arguments
     * * `provider` - The crypto provider
     * * `count` - Number of key packages to generate
     * @param {Provider} provider
     * @param {number} count
     * @returns {KeyPackage[]}
     */
    key_packages(provider, count) {
        _assertClass(provider, Provider);
        const ret = wasm.identity_key_packages(this.__wbg_ptr, provider.__wbg_ptr, count);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * Typed fallible generation for durable SDK candidate operations.
     * @param {Provider} provider
     * @returns {KeyPackage}
     */
    key_package_typed(provider) {
        _assertClass(provider, Provider);
        const ret = wasm.identity_key_package_typed(this.__wbg_ptr, provider.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return KeyPackage.__wrap(ret[0]);
    }
    /**
     * The SDK bounds the batch and persists candidate/private keys before upload.
     * @param {Provider} provider
     * @param {number} count
     * @returns {KeyPackage[]}
     */
    key_packages_typed(provider, count) {
        _assertClass(provider, Provider);
        const ret = wasm.identity_key_packages_typed(this.__wbg_ptr, provider.__wbg_ptr, count);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * Read-only private-bundle ownership probe for selective pool reconciliation.
     * @param {Provider} provider
     * @param {Uint8Array} reference
     * @returns {boolean}
     */
    owns_key_package_ref(provider, reference) {
        _assertClass(provider, Provider);
        const ptr0 = passArray8ToWasm0(reference, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.identity_owns_key_package_ref(this.__wbg_ptr, provider.__wbg_ptr, ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0] !== 0;
    }
    /**
     * @returns {Uint8Array}
     */
    signature_public_key() {
        const ret = wasm.identity_signature_public_key(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * Signs only a validated, domain-separated LOR control request.
     * @param {string} context_json
     * @returns {Uint8Array}
     */
    lor_request_signature(context_json) {
        const ptr0 = passStringToWasm0(context_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.identity_lor_request_signature(this.__wbg_ptr, ptr0, len0);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v2 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v2;
    }
    /**
     * @param {string} device_id
     * @param {string} project_id
     * @param {bigint} issued_at
     * @returns {Uint8Array}
     */
    device_registration_signature(device_id, project_id, issued_at) {
        const ptr0 = passStringToWasm0(device_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(project_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.identity_device_registration_signature(this.__wbg_ptr, ptr0, len0, ptr1, len1, issued_at);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v3 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v3;
    }
    /**
     * Create a new identity for a user
     *
     * # Arguments
     * * `provider` - The crypto provider
     * * `user_id` - Unique identifier for the user (e.g., from Ermis user system)
     * @param {Provider} provider
     * @param {string} user_id
     */
    constructor(provider, user_id) {
        _assertClass(provider, Provider);
        const ptr0 = passStringToWasm0(user_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.identity_new(provider.__wbg_ptr, ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0] >>> 0;
        IdentityFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * Get the user_id from this identity
     * @returns {string}
     */
    get user_id() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.identity_user_id(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Serialize identity for storage
     * Note: This only exports the keypair, credential will be reconstructed
     * @returns {Uint8Array}
     */
    to_bytes() {
        const ret = wasm.identity_to_bytes(this.__wbg_ptr);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
}

const KeyPackageFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_keypackage_free(ptr >>> 0, 1));
/**
 * A KeyPackage for joining groups
 */
export class KeyPackage {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(KeyPackage.prototype);
        obj.__wbg_ptr = ptr;
        KeyPackageFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    static __unwrap(jsValue) {
        if (!(jsValue instanceof KeyPackage)) {
            return 0;
        }
        return jsValue.__destroy_into_raw();
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        KeyPackageFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_keypackage_free(ptr, 0);
    }
    /**
     * Deserialize a KeyPackage from bytes
     * @param {Uint8Array} bytes
     * @returns {KeyPackage}
     */
    static from_bytes(bytes) {
        const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.keypackage_from_bytes(ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return KeyPackage.__wrap(ret[0]);
    }
    /**
     * Get the hash reference of this key package
     * @param {Provider} provider
     * @returns {Uint8Array}
     */
    hash_ref(provider) {
        _assertClass(provider, Provider);
        const ret = wasm.keypackage_hash_ref(this.__wbg_ptr, provider.__wbg_ptr);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * Serialize this KeyPackage to bytes
     * @returns {Uint8Array}
     */
    to_bytes() {
        const ret = wasm.keypackage_to_bytes(this.__wbg_ptr);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
}

const MemberInfoFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_memberinfo_free(ptr >>> 0, 1));
/**
 * Information about a group member
 */
export class MemberInfo {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(MemberInfo.prototype);
        obj.__wbg_ptr = ptr;
        MemberInfoFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        MemberInfoFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_memberinfo_free(ptr, 0);
    }
    /**
     * Get the member's signature key
     * @returns {Uint8Array}
     */
    get signature_key() {
        const ret = wasm.memberinfo_signature_key(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * Get the member's encryption key
     * @returns {Uint8Array}
     */
    get encryption_key() {
        const ret = wasm.memberinfo_encryption_key(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * Get the member's leaf index
     * @returns {number}
     */
    get index() {
        const ret = wasm.memberinfo_index(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Get the member's user_id
     * @returns {string}
     */
    get user_id() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.memberinfo_user_id(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
}

const MlsErrorFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_mlserror_free(ptr >>> 0, 1));
/**
 * Custom error type for MLS operations
 */
export class MlsError {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(MlsError.prototype);
        obj.__wbg_ptr = ptr;
        MlsErrorFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        MlsErrorFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_mlserror_free(ptr, 0);
    }
    /**
     * Create a new MlsError
     * @param {MlsErrorCode} code
     * @param {string} message
     */
    constructor(code, message) {
        const ptr0 = passStringToWasm0(message, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.mlserror_new(code, ptr0, len0);
        this.__wbg_ptr = ret >>> 0;
        MlsErrorFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * Get error code
     * @returns {MlsErrorCode}
     */
    get code() {
        const ret = wasm.mlserror_code(this.__wbg_ptr);
        return ret;
    }
    /**
     * Get error message
     * @returns {string}
     */
    get message() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.mlserror_message(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Stable string representation for clients that cannot safely depend on
     * wasm-bindgen's numeric enum layout.
     * @returns {string}
     */
    get code_name() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.mlserror_code_name(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
}

const ProcessedMessageFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_processedmessage_free(ptr >>> 0, 1));
/**
 * Result of processing an incoming message
 */
export class ProcessedMessage {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(ProcessedMessage.prototype);
        obj.__wbg_ptr = ptr;
        ProcessedMessageFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        ProcessedMessageFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_processedmessage_free(ptr, 0);
    }
    /**
     * Check if this is a proposal
     * @returns {boolean}
     */
    is_proposal() {
        const ret = wasm.processedmessage_is_proposal(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * Get the type of message
     * @returns {MessageType}
     */
    get message_type() {
        const ret = wasm.processedmessage_message_type(this.__wbg_ptr);
        return ret;
    }
    /**
     * Get the sender's leaf index
     * @returns {number}
     */
    get sender_index() {
        const ret = wasm.archivedmessage_sender_index(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Check if this is an application message
     * @returns {boolean}
     */
    is_application_message() {
        const ret = wasm.processedmessage_is_application_message(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * Get the Additional Authenticated Data (AAD) from the message
     * This is the metadata that was bound to the ciphertext during encryption
     * @returns {Uint8Array}
     */
    get aad() {
        const ret = wasm.processedmessage_aad(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * Get the epoch this message belongs to
     * @returns {bigint}
     */
    get epoch() {
        const ret = wasm.archivedmessage_epoch(this.__wbg_ptr);
        return BigInt.asUintN(64, ret);
    }
    /**
     * Get the decrypted content (only for ApplicationMessage)
     * @returns {Uint8Array | undefined}
     */
    get content() {
        const ret = wasm.processedmessage_content(this.__wbg_ptr);
        let v1;
        if (ret[0] !== 0) {
            v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v1;
    }
    /**
     * Check if this is a commit
     * @returns {boolean}
     */
    is_commit() {
        const ret = wasm.processedmessage_is_commit(this.__wbg_ptr);
        return ret !== 0;
    }
}

const ProposalMessageFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_proposalmessage_free(ptr >>> 0, 1));
/**
 * A proposal message that can be sent to other group members
 */
export class ProposalMessage {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(ProposalMessage.prototype);
        obj.__wbg_ptr = ptr;
        ProposalMessageFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        ProposalMessageFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_proposalmessage_free(ptr, 0);
    }
    /**
     * Get the proposal reference for tracking
     * @returns {Uint8Array}
     */
    get proposal_ref() {
        const ret = wasm.proposalmessage_proposal_ref(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * Get bytes as Uint8Array for JavaScript
     * @returns {Uint8Array}
     */
    bytes_as_uint8array() {
        const ret = wasm.proposalmessage_bytes_as_uint8array(this.__wbg_ptr);
        return ret;
    }
    /**
     * Get the serialized proposal message bytes
     * @returns {Uint8Array}
     */
    get bytes() {
        const ret = wasm.proposalmessage_bytes(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
}

const ProviderFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_provider_free(ptr >>> 0, 1));
/**
 * Crypto provider for MLS operations
 */
export class Provider {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(Provider.prototype);
        obj.__wbg_ptr = ptr;
        ProviderFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        ProviderFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_provider_free(ptr, 0);
    }
    /**
     * Rebase a private candidate after HTTP/restart without losing unrelated
     * current writes. This returns an isolated provider, never mutates active,
     * and proves neither backend acceptance nor durable client activation.
     * @param {Uint8Array} base
     * @param {Uint8Array} candidate
     * @returns {Provider}
     */
    rebase_candidate(base, candidate) {
        const ptr0 = passArray8ToWasm0(base, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArray8ToWasm0(candidate, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.provider_rebase_candidate(this.__wbg_ptr, ptr0, len0, ptr1, len1);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Provider.__wrap(ret[0]);
    }
    /**
     * Delete all storage keys belonging to `group_id`, returning the removed key count.
     * @param {Uint8Array} group_id
     * @returns {number}
     */
    delete_group_bundle(group_id) {
        const ptr0 = passArray8ToWasm0(group_id, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.provider_delete_group_bundle(this.__wbg_ptr, ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0] >>> 0;
    }
    /**
     * Export all 15 group-scoped storage key classes belonging to `group_id`.
     * Returns `StorageError` if no keys exist for `group_id`.
     * @param {Uint8Array} group_id
     * @returns {Uint8Array}
     */
    export_group_bundle(group_id) {
        const ptr0 = passArray8ToWasm0(group_id, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.provider_export_group_bundle(this.__wbg_ptr, ptr0, len0);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v2 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v2;
    }
    /**
     * Atomically replace all storage keys scoped to `group_id` with `bundle`.
     * Rejects corrupt bundles and cross-group or account-key injection.
     * @param {Uint8Array} group_id
     * @param {Uint8Array} bundle
     */
    import_group_bundle(group_id, bundle) {
        const ptr0 = passArray8ToWasm0(group_id, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArray8ToWasm0(bundle, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.provider_import_group_bundle(this.__wbg_ptr, ptr0, len0, ptr1, len1);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * Reconstruct a `Provider` from an account bundle and an array of per-group bundles.
     * @param {Uint8Array} account_bundle
     * @param {Array<any>} group_bundles
     * @returns {Provider}
     */
    static from_sharded_bundles(account_bundle, group_bundles) {
        const ptr0 = passArray8ToWasm0(account_bundle, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.provider_from_sharded_bundles(ptr0, len0, group_bundles);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Provider.__wrap(ret[0]);
    }
    /**
     * Export only the 4 account-scoped storage key classes (`KeyPackage`, `Psk`,
     * `EncryptionKeyPair`, `SignatureKeyPair`) as a deterministic binary bundle.
     * @returns {Uint8Array}
     */
    export_account_bundle() {
        const ret = wasm.provider_export_account_bundle(this.__wbg_ptr);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * List all unique group IDs currently persisted in `MemoryStorage` as `Uint8Array[]`.
     * @returns {Array<any>}
     */
    list_stored_group_ids() {
        const ret = wasm.provider_list_stored_group_ids(this.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return takeFromExternrefTable0(ret[0]);
    }
    /**
     * Restore a Provider from previously serialized bytes
     *
     * The crypto provider (RNG) is always fresh; only the key store
     * (private keys, group state, etc.) is restored from bytes.
     * @param {Uint8Array} bytes
     * @returns {Provider}
     */
    static from_bytes(bytes) {
        const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.provider_from_bytes(ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Provider.__wrap(ret[0]);
    }
    constructor() {
        const ret = wasm.provider_new();
        this.__wbg_ptr = ret >>> 0;
        ProviderFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * Serialize the key store to bytes for persistence (e.g. IndexedDB)
     *
     * Returns the serialized key store as a byte array.
     * Use `Provider.from_bytes()` to restore.
     * @returns {Uint8Array}
     */
    to_bytes() {
        const ret = wasm.provider_to_bytes(this.__wbg_ptr);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
}

const RatchetTreeFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_ratchettree_free(ptr >>> 0, 1));
/**
 * Ratchet tree for group state synchronization
 */
export class RatchetTree {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(RatchetTree.prototype);
        obj.__wbg_ptr = ptr;
        RatchetTreeFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        RatchetTreeFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_ratchettree_free(ptr, 0);
    }
    /**
     * Deserialize a RatchetTree from bytes
     * @param {Uint8Array} bytes
     * @returns {RatchetTree}
     */
    static from_bytes(bytes) {
        const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.ratchettree_from_bytes(ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return RatchetTree.__wrap(ret[0]);
    }
    /**
     * Serialize this RatchetTree to bytes
     * @returns {Uint8Array}
     */
    to_bytes() {
        const ret = wasm.ratchettree_to_bytes(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
}

const RecoveryKeypairFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_recoverykeypair_free(ptr >>> 0, 1));

export class RecoveryKeypair {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(RecoveryKeypair.prototype);
        obj.__wbg_ptr = ptr;
        RecoveryKeypairFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        RecoveryKeypairFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_recoverykeypair_free(ptr, 0);
    }
    /**
     * @returns {Uint8Array}
     */
    get public_key() {
        const ret = wasm.recoverykeypair_public_key(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @returns {number}
     */
    get ciphersuite() {
        const ret = wasm.hpkewrappedarchivedatakey_ciphersuite(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {Uint8Array}
     */
    get private_key() {
        const ret = wasm.recoverykeypair_private_key(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @returns {string}
     */
    get key_id() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.recoverykeypair_key_id(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
}

const WelcomeCandidateFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_welcomecandidate_free(ptr >>> 0, 1));

export class WelcomeCandidate {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(WelcomeCandidate.prototype);
        obj.__wbg_ptr = ptr;
        WelcomeCandidateFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        WelcomeCandidateFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_welcomecandidate_free(ptr, 0);
    }
    /**
     * Private snapshot: persist in the same durable scope, never log/upload.
     * @returns {Uint8Array}
     */
    provider_bytes() {
        const ret = wasm.welcomecandidate_provider_bytes(this.__wbg_ptr);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * Public candidate identity for validating the checkpoint before activation.
     * @returns {string}
     */
    cid() {
        let deferred2_0;
        let deferred2_1;
        try {
            const ret = wasm.welcomecandidate_cid(this.__wbg_ptr);
            var ptr1 = ret[0];
            var len1 = ret[1];
            if (ret[3]) {
                ptr1 = 0; len1 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred2_0 = ptr1;
            deferred2_1 = len1;
            return getStringFromWasm0(ptr1, len1);
        } finally {
            wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
        }
    }
    /**
     * Candidate epoch for the durable group marker.
     * @returns {bigint}
     */
    epoch() {
        const ret = wasm.welcomecandidate_epoch(this.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return BigInt.asUintN(64, ret[0]);
    }
    /**
     * The caller holds the one provider-wide SDK lock across create, save,
     * readback, activate, checkpoint publication and active-group publication.
     * @param {Provider} active
     * @param {Uint8Array} welcome
     * @param {RatchetTree | null | undefined} ratchet_tree
     * @param {boolean} allow_expired_tree_leaves
     * @returns {WelcomeCandidate}
     */
    static create(active, welcome, ratchet_tree, allow_expired_tree_leaves) {
        _assertClass(active, Provider);
        const ptr0 = passArray8ToWasm0(welcome, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ptr1 = 0;
        if (!isLikeNone(ratchet_tree)) {
            _assertClass(ratchet_tree, RatchetTree);
            ptr1 = ratchet_tree.__destroy_into_raw();
        }
        const ret = wasm.welcomecandidate_create(active.__wbg_ptr, ptr0, len0, ptr1, allow_expired_tree_leaves);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return WelcomeCandidate.__wrap(ret[0]);
    }
    /**
     * Call only after the durable transaction commits and readback succeeds.
     * Readback mismatch/save failure keeps active provider and candidate intact.
     * The base check additionally prevents overwriting an intervening mutation.
     * @param {Provider} active
     * @param {Uint8Array} persisted_readback
     * @returns {Group}
     */
    activate(active, persisted_readback) {
        _assertClass(active, Provider);
        const ptr0 = passArray8ToWasm0(persisted_readback, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.welcomecandidate_activate(this.__wbg_ptr, active.__wbg_ptr, ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Group.__wrap(ret[0]);
    }
    /**
     * Public cryptographic group identity; does not publish a usable Group.
     * @returns {Uint8Array}
     */
    group_id() {
        const ret = wasm.welcomecandidate_group_id(this.__wbg_ptr);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
}

const WrappedRecoveryKeyFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_wrappedrecoverykey_free(ptr >>> 0, 1));

export class WrappedRecoveryKey {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(WrappedRecoveryKey.prototype);
        obj.__wbg_ptr = ptr;
        WrappedRecoveryKeyFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        WrappedRecoveryKeyFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_wrappedrecoverykey_free(ptr, 0);
    }
    /**
     * @param {Uint8Array} bytes
     * @returns {WrappedRecoveryKey}
     */
    static from_bytes(bytes) {
        const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.wrappedrecoverykey_from_bytes(ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return WrappedRecoveryKey.__wrap(ret[0]);
    }
    /**
     * @returns {Uint8Array}
     */
    get public_key() {
        const ret = wasm.wrappedrecoverykey_public_key(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @returns {number}
     */
    get ciphersuite() {
        const ret = wasm.wrappedrecoverykey_ciphersuite(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {string}
     */
    get key_id() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.wrappedrecoverykey_key_id(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {Uint8Array}
     */
    to_bytes() {
        const ret = wasm.wrappedrecoverykey_to_bytes(this.__wbg_ptr);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
}

async function __wbg_load(module, imports) {
    if (typeof Response === 'function' && module instanceof Response) {
        if (typeof WebAssembly.instantiateStreaming === 'function') {
            try {
                return await WebAssembly.instantiateStreaming(module, imports);

            } catch (e) {
                if (module.headers.get('Content-Type') != 'application/wasm') {
                    console.warn("`WebAssembly.instantiateStreaming` failed because your server does not serve Wasm with `application/wasm` MIME type. Falling back to `WebAssembly.instantiate` which is slower. Original error:\n", e);

                } else {
                    throw e;
                }
            }
        }

        const bytes = await module.arrayBuffer();
        return await WebAssembly.instantiate(bytes, imports);

    } else {
        const instance = await WebAssembly.instantiate(module, imports);

        if (instance instanceof WebAssembly.Instance) {
            return { instance, module };

        } else {
            return instance;
        }
    }
}

function __wbg_get_imports() {
    const imports = {};
    imports.wbg = {};
    imports.wbg.__wbg_alert_28f254ad01ccf9c4 = function(arg0, arg1) {
        alert(getStringFromWasm0(arg0, arg1));
    };
    imports.wbg.__wbg_buffer_609cc3eee51ed158 = function(arg0) {
        const ret = arg0.buffer;
        return ret;
    };
    imports.wbg.__wbg_call_672a4d21634d4a24 = function() { return handleError(function (arg0, arg1) {
        const ret = arg0.call(arg1);
        return ret;
    }, arguments) };
    imports.wbg.__wbg_call_7cccdd69e0791ae2 = function() { return handleError(function (arg0, arg1, arg2) {
        const ret = arg0.call(arg1, arg2);
        return ret;
    }, arguments) };
    imports.wbg.__wbg_crypto_574e78ad8b13b65f = function(arg0) {
        const ret = arg0.crypto;
        return ret;
    };
    imports.wbg.__wbg_error_7534b8e9a36f1ab4 = function(arg0, arg1) {
        let deferred0_0;
        let deferred0_1;
        try {
            deferred0_0 = arg0;
            deferred0_1 = arg1;
            console.error(getStringFromWasm0(arg0, arg1));
        } finally {
            wasm.__wbindgen_free(deferred0_0, deferred0_1, 1);
        }
    };
    imports.wbg.__wbg_getRandomValues_b8f5dbd5f3995a9e = function() { return handleError(function (arg0, arg1) {
        arg0.getRandomValues(arg1);
    }, arguments) };
    imports.wbg.__wbg_get_b9b93047fe3cf45b = function(arg0, arg1) {
        const ret = arg0[arg1 >>> 0];
        return ret;
    };
    imports.wbg.__wbg_instanceof_Uint8Array_17156bcf118086a9 = function(arg0) {
        let result;
        try {
            result = arg0 instanceof Uint8Array;
        } catch (_) {
            result = false;
        }
        const ret = result;
        return ret;
    };
    imports.wbg.__wbg_keypackage_new = function(arg0) {
        const ret = KeyPackage.__wrap(arg0);
        return ret;
    };
    imports.wbg.__wbg_keypackage_unwrap = function(arg0) {
        const ret = KeyPackage.__unwrap(arg0);
        return ret;
    };
    imports.wbg.__wbg_length_a446193dc22c12f8 = function(arg0) {
        const ret = arg0.length;
        return ret;
    };
    imports.wbg.__wbg_length_e2d2a49132c1b256 = function(arg0) {
        const ret = arg0.length;
        return ret;
    };
    imports.wbg.__wbg_memberinfo_new = function(arg0) {
        const ret = MemberInfo.__wrap(arg0);
        return ret;
    };
    imports.wbg.__wbg_mlserror_new = function(arg0) {
        const ret = MlsError.__wrap(arg0);
        return ret;
    };
    imports.wbg.__wbg_msCrypto_a61aeb35a24c1329 = function(arg0) {
        const ret = arg0.msCrypto;
        return ret;
    };
    imports.wbg.__wbg_new_405e22f390576ce2 = function() {
        const ret = new Object();
        return ret;
    };
    imports.wbg.__wbg_new_8a6f238a6ece86ea = function() {
        const ret = new Error();
        return ret;
    };
    imports.wbg.__wbg_new_a12002a7f91c75be = function(arg0) {
        const ret = new Uint8Array(arg0);
        return ret;
    };
    imports.wbg.__wbg_newnoargs_105ed471475aaf50 = function(arg0, arg1) {
        const ret = new Function(getStringFromWasm0(arg0, arg1));
        return ret;
    };
    imports.wbg.__wbg_newwithbyteoffsetandlength_d97e637ebe145a9a = function(arg0, arg1, arg2) {
        const ret = new Uint8Array(arg0, arg1 >>> 0, arg2 >>> 0);
        return ret;
    };
    imports.wbg.__wbg_newwithlength_a381634e90c276d4 = function(arg0) {
        const ret = new Uint8Array(arg0 >>> 0);
        return ret;
    };
    imports.wbg.__wbg_newwithlength_c4c419ef0bc8a1f8 = function(arg0) {
        const ret = new Array(arg0 >>> 0);
        return ret;
    };
    imports.wbg.__wbg_node_905d3e251edff8a2 = function(arg0) {
        const ret = arg0.node;
        return ret;
    };
    imports.wbg.__wbg_now_807e54c39636c349 = function() {
        const ret = Date.now();
        return ret;
    };
    imports.wbg.__wbg_process_dc0fbacc7c1c06f7 = function(arg0) {
        const ret = arg0.process;
        return ret;
    };
    imports.wbg.__wbg_proposalmessage_new = function(arg0) {
        const ret = ProposalMessage.__wrap(arg0);
        return ret;
    };
    imports.wbg.__wbg_randomFillSync_ac0988aba3254290 = function() { return handleError(function (arg0, arg1) {
        arg0.randomFillSync(arg1);
    }, arguments) };
    imports.wbg.__wbg_require_60cc747a6bc5215a = function() { return handleError(function () {
        const ret = module.require;
        return ret;
    }, arguments) };
    imports.wbg.__wbg_set_37837023f3d740e8 = function(arg0, arg1, arg2) {
        arg0[arg1 >>> 0] = arg2;
    };
    imports.wbg.__wbg_set_65595bdd868b3009 = function(arg0, arg1, arg2) {
        arg0.set(arg1, arg2 >>> 0);
    };
    imports.wbg.__wbg_set_bb8cecf6a62b9f46 = function() { return handleError(function (arg0, arg1, arg2) {
        const ret = Reflect.set(arg0, arg1, arg2);
        return ret;
    }, arguments) };
    imports.wbg.__wbg_stack_0ed75d68575b0f3c = function(arg0, arg1) {
        const ret = arg1.stack;
        const ptr1 = passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        getDataViewMemory0().setInt32(arg0 + 4 * 1, len1, true);
        getDataViewMemory0().setInt32(arg0 + 4 * 0, ptr1, true);
    };
    imports.wbg.__wbg_static_accessor_GLOBAL_88a902d13a557d07 = function() {
        const ret = typeof global === 'undefined' ? null : global;
        return isLikeNone(ret) ? 0 : addToExternrefTable0(ret);
    };
    imports.wbg.__wbg_static_accessor_GLOBAL_THIS_56578be7e9f832b0 = function() {
        const ret = typeof globalThis === 'undefined' ? null : globalThis;
        return isLikeNone(ret) ? 0 : addToExternrefTable0(ret);
    };
    imports.wbg.__wbg_static_accessor_SELF_37c5d418e4bf5819 = function() {
        const ret = typeof self === 'undefined' ? null : self;
        return isLikeNone(ret) ? 0 : addToExternrefTable0(ret);
    };
    imports.wbg.__wbg_static_accessor_WINDOW_5de37043a91a9c40 = function() {
        const ret = typeof window === 'undefined' ? null : window;
        return isLikeNone(ret) ? 0 : addToExternrefTable0(ret);
    };
    imports.wbg.__wbg_subarray_aa9065fa9dc5df96 = function(arg0, arg1, arg2) {
        const ret = arg0.subarray(arg1 >>> 0, arg2 >>> 0);
        return ret;
    };
    imports.wbg.__wbg_versions_c01dfd4722a88165 = function(arg0) {
        const ret = arg0.versions;
        return ret;
    };
    imports.wbg.__wbindgen_bigint_from_u64 = function(arg0) {
        const ret = BigInt.asUintN(64, arg0);
        return ret;
    };
    imports.wbg.__wbindgen_error_new = function(arg0, arg1) {
        const ret = new Error(getStringFromWasm0(arg0, arg1));
        return ret;
    };
    imports.wbg.__wbindgen_init_externref_table = function() {
        const table = wasm.__wbindgen_export_2;
        const offset = table.grow(4);
        table.set(0, undefined);
        table.set(offset + 0, undefined);
        table.set(offset + 1, null);
        table.set(offset + 2, true);
        table.set(offset + 3, false);
        ;
    };
    imports.wbg.__wbindgen_is_function = function(arg0) {
        const ret = typeof(arg0) === 'function';
        return ret;
    };
    imports.wbg.__wbindgen_is_object = function(arg0) {
        const val = arg0;
        const ret = typeof(val) === 'object' && val !== null;
        return ret;
    };
    imports.wbg.__wbindgen_is_string = function(arg0) {
        const ret = typeof(arg0) === 'string';
        return ret;
    };
    imports.wbg.__wbindgen_is_undefined = function(arg0) {
        const ret = arg0 === undefined;
        return ret;
    };
    imports.wbg.__wbindgen_memory = function() {
        const ret = wasm.memory;
        return ret;
    };
    imports.wbg.__wbindgen_number_new = function(arg0) {
        const ret = arg0;
        return ret;
    };
    imports.wbg.__wbindgen_string_get = function(arg0, arg1) {
        const obj = arg1;
        const ret = typeof(obj) === 'string' ? obj : undefined;
        var ptr1 = isLikeNone(ret) ? 0 : passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        var len1 = WASM_VECTOR_LEN;
        getDataViewMemory0().setInt32(arg0 + 4 * 1, len1, true);
        getDataViewMemory0().setInt32(arg0 + 4 * 0, ptr1, true);
    };
    imports.wbg.__wbindgen_string_new = function(arg0, arg1) {
        const ret = getStringFromWasm0(arg0, arg1);
        return ret;
    };
    imports.wbg.__wbindgen_throw = function(arg0, arg1) {
        throw new Error(getStringFromWasm0(arg0, arg1));
    };

    return imports;
}

function __wbg_init_memory(imports, memory) {

}

function __wbg_finalize_init(instance, module) {
    wasm = instance.exports;
    __wbg_init.__wbindgen_wasm_module = module;
    cachedDataViewMemory0 = null;
    cachedUint32ArrayMemory0 = null;
    cachedUint8ArrayMemory0 = null;


    wasm.__wbindgen_start();
    return wasm;
}

function initSync(module) {
    if (wasm !== undefined) return wasm;


    if (typeof module !== 'undefined') {
        if (Object.getPrototypeOf(module) === Object.prototype) {
            ({module} = module)
        } else {
            console.warn('using deprecated parameters for `initSync()`; pass a single object instead')
        }
    }

    const imports = __wbg_get_imports();

    __wbg_init_memory(imports);

    if (!(module instanceof WebAssembly.Module)) {
        module = new WebAssembly.Module(module);
    }

    const instance = new WebAssembly.Instance(module, imports);

    return __wbg_finalize_init(instance, module);
}

async function __wbg_init(module_or_path) {
    if (wasm !== undefined) return wasm;


    if (typeof module_or_path !== 'undefined') {
        if (Object.getPrototypeOf(module_or_path) === Object.prototype) {
            ({module_or_path} = module_or_path)
        } else {
            console.warn('using deprecated parameters for the initialization function; pass a single object instead')
        }
    }

    if (typeof module_or_path === 'undefined') {
        module_or_path = new URL('openmls_wasm_bg.wasm', import.meta.url);
    }
    const imports = __wbg_get_imports();

    if (typeof module_or_path === 'string' || (typeof Request === 'function' && module_or_path instanceof Request) || (typeof URL === 'function' && module_or_path instanceof URL)) {
        module_or_path = fetch(module_or_path);
    }

    __wbg_init_memory(imports);

    const { instance, module } = await __wbg_load(await module_or_path, imports);

    return __wbg_finalize_init(instance, module);
}

export { initSync };
export default __wbg_init;
