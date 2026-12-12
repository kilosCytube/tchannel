// src/modules/driveLinks.js
// Google Drive videos without a userscript.
//
// CyTube's own Drive support ("gd:") is broken: Google removed the lookup it
// uses. Instead, Drive links added to the playlist are turned into a custom
// media link on our proxy, which describes the video (title, duration, Drive's
// public download link) and CyTube plays it with its normal player.

const MANIFEST_BASE = "https://img-upload.tchannel-tv.workers.dev/drive/";
const ID = /^[A-Za-z0-9_-]{25,64}$/;
const DRIVE_HOSTS = ["drive.google.com", "docs.google.com", "drive.usercontent.google.com"];

/** The Drive file ID in a link, or null if it isn't a Drive file link. */
export function driveIdFrom(link) {
    if (typeof link !== "string") return null;
    const text = link.trim();
    const short = /^gd:([A-Za-z0-9_-]+)$/.exec(text);
    if (short) return ID.test(short[1]) ? short[1] : null;

    let url;
    try { url = new URL(text); } catch (e) { return null; }
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (!DRIVE_HOSTS.includes(url.hostname)) return null;

    const path = /^\/file\/d\/([^/]+)/.exec(url.pathname);
    let id = path ? path[1] : null;
    if (!id && ["/open", "/uc", "/download"].includes(url.pathname)) id = url.searchParams.get("id");
    return id && ID.test(id) ? id : null;
}

export function manifestUrl(id) {
    return MANIFEST_BASE + id + ".json";
}

function init() {
    const original = window.parseMediaLink;
    if (typeof original !== "function" || original.__tchDrive) return;
    const wrapped = function (link) {
        const id = driveIdFrom(link);
        if (id) return { type: "cm", id: manifestUrl(id) };
        return original.apply(this, arguments);
    };
    wrapped.__tchDrive = true;
    window.parseMediaLink = wrapped;
}

export default { init };
