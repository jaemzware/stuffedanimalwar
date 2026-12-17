/**
 * EPHEMERAL MEDIA UPLOADS (tempmedia/)
 *
 * Uploaded images/videos are streamed to disk instead of being held in memory as base64.
 * Clients in the room at broadcast time download the file (same origin as the page, so https)
 * and keep it as a blob
 * in their own browser; once every one of them has downloaded it (or disconnected), the
 * server deletes the file. Late joiners never get it.
 *
 * - One upload at a time across ALL rooms. Other uploaders wait in a FIFO queue and are
 *   told their place in line. A slot is requested over the socket; the HTTP upload is only
 *   started once the server grants the slot (with a one-time token).
 * - Uploads are refused when there is not enough free storage for the declared size.
 * - Files are named ROOMNAME-ALIAS-YYYYMMDDHHmmssSSS.ext (America/Los_Angeles time).
 * - When a room's connection count drops to 0, every ROOMNAME-* file is deleted.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const TEMPMEDIA_DIR = path.join(__dirname, 'tempmedia');
const KEEP_FILES = new Set(['TEMPMEDIA.md']);
// Largest file one upload may be: MEDIA_UPLOAD_MAX_MB in .env (default 1024 = 1GB). The page gets the
// same value (template-canvas.html {{MEDIA_UPLOAD_MAX_BYTES}}) so the browser checks it before uploading.
const DEFAULT_MEDIA_UPLOAD_MAX_MB = 1024;
const configuredMaxMb = parseInt(process.env.MEDIA_UPLOAD_MAX_MB, 10);
if (process.env.MEDIA_UPLOAD_MAX_MB && !(configuredMaxMb > 0)) {
    console.warn(`[TEMPMEDIA] Ignoring invalid MEDIA_UPLOAD_MAX_MB="${process.env.MEDIA_UPLOAD_MAX_MB}", using ${DEFAULT_MEDIA_UPLOAD_MAX_MB}`);
}
const MAX_UPLOAD_BYTES = (configuredMaxMb > 0 ? configuredMaxMb : DEFAULT_MEDIA_UPLOAD_MAX_MB) * 1024 * 1024;
const MIN_FREE_BYTES = (parseInt(process.env.TEMPMEDIA_MIN_FREE_MB, 10) || 200) * 1024 * 1024; // always leave this much free
const GRANT_START_TIMEOUT_MS = 30 * 1000;                // granted uploader must start sending within this
const PENDING_SAFETY_TIMEOUT_MS = 60 * 60 * 1000;        // delete even if some client never acknowledged

const MIME_EXTENSIONS = {
    'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp',
    'image/heic': 'heic', 'image/heif': 'heif', 'image/bmp': 'bmp', 'image/svg+xml': 'svg',
    'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm', 'video/x-m4v': 'm4v',
    'video/ogg': 'ogv', 'video/3gpp': '3gp', 'video/x-matroska': 'mkv'
};

let io = null;
let getRoomCount = () => 0;

// Upload queue (all rooms): the active slot plus waiting requests
let activeSlot = null;      // { token, socketId, endpoint, kind, size, started, startTimer }
const waitingQueue = [];    // [{ requestId, socketId, endpoint, kind, size, mimetype }]

// filename -> { endpoint, sockets: Set<socketId>, safetyTimer }
const pendingDownloads = new Map();

function init(options) {
    io = options.io;
    getRoomCount = options.getRoomCount;
    if (!fs.existsSync(TEMPMEDIA_DIR)) fs.mkdirSync(TEMPMEDIA_DIR, { recursive: true });
    // Nobody is connected at startup, so nothing in tempmedia can still be owed to a client
    sweepAll();
    console.log(`[TEMPMEDIA] Max upload size ${formatLimit(MAX_UPLOAD_BYTES)}, keeping ${formatLimit(MIN_FREE_BYTES)} free`);
}

function sweepAll() {
    let removed = 0;
    for (const name of fs.readdirSync(TEMPMEDIA_DIR)) {
        if (KEEP_FILES.has(name)) continue;
        try { fs.unlinkSync(path.join(TEMPMEDIA_DIR, name)); removed++; } catch (e) { /* ignore */ }
    }
    if (removed) console.log(`[TEMPMEDIA] Startup sweep removed ${removed} file(s)`);
}

/* ---------- STORAGE ---------- */
function freeBytes() {
    try {
        const s = fs.statfsSync(TEMPMEDIA_DIR);
        return Number(s.bavail) * Number(s.bsize);
    } catch (e) {
        console.error('[TEMPMEDIA] statfs failed:', e.message);
        return Infinity; // can't tell; don't block uploads on a platform without statfs
    }
}
function formatLimit(bytes) {
    return bytes >= 1024 * 1024 * 1024 ? `${+(bytes / 1024 / 1024 / 1024).toFixed(2)}GB` : `${Math.round(bytes / 1024 / 1024)}MB`;
}
// File size limit and free storage, checked when an upload slot is requested and granted
function storageProblem(size) {
    if (!Number.isFinite(size) || size <= 0) return 'Unknown file size.';
    if (size > MAX_UPLOAD_BYTES) return `File is larger than the ${formatLimit(MAX_UPLOAD_BYTES)} limit.`;
    return freeSpaceProblem(size);
}
// Free storage only (the request body is slightly larger than the file, so no size-limit check here)
function freeSpaceProblem(size) {
    const free = freeBytes();
    if (free - size < MIN_FREE_BYTES) {
        const mb = (n) => (n / 1024 / 1024).toFixed(0);
        return `Not enough storage on the server for this file (${mb(size)}MB needed, ${mb(Math.max(0, free - MIN_FREE_BYTES))}MB available).`;
    }
    return null;
}

/* ---------- NAMING ---------- */
function sanitizeAlias(alias) {
    const cleaned = String(alias || '').replace(/[^A-Za-z0-9_]/g, '').slice(0, 40);
    return cleaned || 'anonymous';
}
function laTimestamp(date) {
    const parts = {};
    new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/Los_Angeles', hourCycle: 'h23',
        year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'
    }).formatToParts(date).forEach(p => { parts[p.type] = p.value; });
    const ms = String(date.getMilliseconds()).padStart(3, '0');
    return `${parts.year}${parts.month}${parts.day}${parts.hour}${parts.minute}${parts.second}${ms}`;
}
function extensionFor(file) {
    const orig = path.extname(file.originalname || '').slice(1).toLowerCase();
    if (/^[a-z0-9]{1,5}$/.test(orig)) return orig;
    return MIME_EXTENSIONS[file.mimetype] || (file.mimetype.startsWith('video/') ? 'mp4' : 'jpg');
}
function makeFilename(endpoint, alias, file) {
    const base = `${endpoint}-${sanitizeAlias(alias)}-`;
    const ext = extensionFor(file);
    let date = new Date();
    let name = `${base}${laTimestamp(date)}.${ext}`;
    // Uploads are serialized, but guard against a same-millisecond collision anyway
    while (fs.existsSync(path.join(TEMPMEDIA_DIR, name))) {
        date = new Date(date.getTime() + 1);
        name = `${base}${laTimestamp(date)}.${ext}`;
    }
    return name;
}

/* ---------- QUEUE ---------- */
function emitQueuePositions() {
    waitingQueue.forEach((req, i) => {
        io.to(req.socketId).emit('mediauploadqueued', {
            requestId: req.requestId,
            position: i + 1,
            message: `server busy processing uploads, you are number ${i + 1} in line`
        });
    });
}

function grantNext() {
    if (activeSlot) return;
    while (waitingQueue.length) {
        const req = waitingQueue.shift();
        const sock = io.sockets.sockets.get(req.socketId);
        if (!sock) continue; // left while waiting
        const problem = storageProblem(req.size);
        if (problem) {
            sock.emit('mediauploadrejected', { requestId: req.requestId, message: problem });
            continue;
        }
        const token = crypto.randomBytes(16).toString('hex');
        activeSlot = { token, socketId: req.socketId, endpoint: req.endpoint, kind: req.kind, size: req.size, started: false };
        activeSlot.startTimer = setTimeout(() => {
            if (activeSlot && activeSlot.token === token && !activeSlot.started) {
                console.log(`[TEMPMEDIA] Upload slot for ${req.socketId} expired before upload started`);
                releaseSlot(token);
            }
        }, GRANT_START_TIMEOUT_MS);
        console.log(`[TEMPMEDIA] Upload slot granted to ${req.socketId} (${req.endpoint}, ${req.kind}, ${req.size} bytes). ${waitingQueue.length} waiting`);
        sock.emit('mediauploadgranted', { requestId: req.requestId, token });
        break;
    }
    emitQueuePositions();
}

function releaseSlot(token) {
    if (!activeSlot || activeSlot.token !== token) return;
    clearTimeout(activeSlot.startTimer);
    activeSlot = null;
    grantNext();
}

// Called on 'mediauploadrequest' from a socket
function requestUpload(socket, endpoint, msg) {
    msg = msg || {};
    const requestId = String(msg.requestId || '');
    const kind = msg.kind === 'video' ? 'video' : (msg.kind === 'image' ? 'image' : null);
    const size = Number(msg.size);
    const mimetype = String(msg.mimetype || '');
    if (!kind || !requestId) return;
    if (!mimetype.startsWith(kind + '/')) {
        socket.emit('mediauploadrejected', { requestId, message: `Please upload a valid ${kind} file.` });
        return;
    }
    const problem = storageProblem(size);
    if (problem) {
        socket.emit('mediauploadrejected', { requestId, message: problem });
        return;
    }
    waitingQueue.push({ requestId, socketId: socket.id, endpoint, kind, size, mimetype });
    if (activeSlot) {
        emitQueuePositions();
    } else {
        grantNext();
    }
}

/* ---------- HTTP UPLOAD ---------- */
// Returns the active slot if the token is valid for this endpoint/kind, else null
function claimSlot(token, endpoint, kind) {
    if (!activeSlot || !token || activeSlot.token !== token) return null;
    if (activeSlot.endpoint !== endpoint || activeSlot.kind !== kind || activeSlot.started) return null;
    activeSlot.started = true;
    clearTimeout(activeSlot.startTimer);
    return activeSlot;
}

// Finalize a stored upload: give it its permanent name and start tracking who must download it.
// Returns { filename, url }.
function finalizeUpload(file, endpoint, alias, uploaderSocketId) {
    const filename = makeFilename(endpoint, alias, file);
    fs.renameSync(file.path, path.join(TEMPMEDIA_DIR, filename));

    // Everyone in the room right now must download it; the uploader already has it locally
    const sockets = new Set();
    io.sockets.sockets.forEach((s) => {
        if (s.handshake.query.endpoint === endpoint && s.id !== uploaderSocketId) sockets.add(s.id);
    });
    const entry = { endpoint, sockets, safetyTimer: null };
    entry.safetyTimer = setTimeout(() => {
        if (pendingDownloads.get(filename) === entry) {
            console.log(`[TEMPMEDIA] ${filename}: ${entry.sockets.size} client(s) never confirmed download; deleting after safety timeout`);
            deleteFile(filename);
        }
    }, PENDING_SAFETY_TIMEOUT_MS);
    pendingDownloads.set(filename, entry);
    console.log(`[TEMPMEDIA] Stored ${filename} (${file.size} bytes). Waiting on ${sockets.size} client download(s)`);
    // Nobody else in the room: the uploader has its own copy, so nothing needs the file
    if (sockets.size === 0) setImmediate(() => maybeDelete(filename));
    return { filename, url: '/tempmedia/' + encodeURIComponent(filename) };
}

function maybeDelete(filename) {
    const e = pendingDownloads.get(filename);
    if (e && e.sockets.size === 0) deleteFile(filename);
}

function deleteFile(filename) {
    const e = pendingDownloads.get(filename);
    if (e) clearTimeout(e.safetyTimer);
    pendingDownloads.delete(filename);
    fs.unlink(path.join(TEMPMEDIA_DIR, filename), (err) => {
        if (err && err.code !== 'ENOENT') console.error(`[TEMPMEDIA] Failed to delete ${filename}:`, err.message);
        else if (!err) console.log(`[TEMPMEDIA] Deleted ${filename}`);
    });
}

/* ---------- CLIENT LIFECYCLE ---------- */
// Client confirms it has the whole file (or gave up on it)
function downloadComplete(socket, filename) {
    const e = pendingDownloads.get(String(filename || ''));
    if (!e || !e.sockets.delete(socket.id)) return;
    console.log(`[TEMPMEDIA] ${filename}: ${socket.id} done, ${e.sockets.size} remaining`);
    maybeDelete(filename);
}

function socketDisconnected(socket, endpoint) {
    // Leaving the queue
    for (let i = waitingQueue.length - 1; i >= 0; i--) {
        if (waitingQueue[i].socketId === socket.id) waitingQueue.splice(i, 1);
    }
    // A granted slot that never started is released; one mid-upload finishes over HTTP
    if (activeSlot && activeSlot.socketId === socket.id && !activeSlot.started) {
        releaseSlot(activeSlot.token);
    } else {
        emitQueuePositions();
    }
    // A client that disconnects counts as finished downloading
    for (const [filename, e] of pendingDownloads) {
        if (e.sockets.delete(socket.id)) maybeDelete(filename);
    }
    // Empty room: remove everything uploaded to it
    if (endpoint && getRoomCount(endpoint) <= 0) deleteRoomFiles(endpoint);
}

function deleteRoomFiles(endpoint) {
    const prefix = endpoint + '-';
    let names = [];
    try { names = fs.readdirSync(TEMPMEDIA_DIR); } catch (e) { return; }
    names.filter(n => n.startsWith(prefix)).forEach(n => {
        console.log(`[TEMPMEDIA] Room ${endpoint} is empty`);
        deleteFile(n);
    });
}

module.exports = {
    TEMPMEDIA_DIR,
    MAX_UPLOAD_BYTES,
    formatLimit,
    init,
    requestUpload,
    claimSlot,
    releaseSlot,
    storageProblem,
    freeSpaceProblem,
    finalizeUpload,
    downloadComplete,
    socketDisconnected
};
