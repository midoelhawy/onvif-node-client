import crypto from "node:crypto";
import net from "node:net";
import { URL } from "node:url";
export interface RtspBackchannelProbeOptions {
    timeoutMs?: number;
}
export interface RtspBackchannelProbeResult {
    rtspUrl: string;
    sdpSuggestsAudioBackchannel: boolean;
    rtspStatusLine?: string;
    unsupportedFeatureTags?: string;
    sdpPreview?: string;
    notes: string[];
}
export async function probeRtspBackchannelDescribe(rtspUrl: string, opts?: RtspBackchannelProbeOptions): Promise<RtspBackchannelProbeResult> {
    const timeoutMs = opts?.timeoutMs ?? 8000;
    const first = await probeRtspBackchannelDescribeOnce(rtspUrl, timeoutMs);
    if (!shouldRetryAlternateRtspPort(first, rtspUrl))
        return first;
    const alternate = withRtspPort(rtspUrl, 8554);
    const second = await probeRtspBackchannelDescribeOnce(alternate, timeoutMs);
    if (second.sdpSuggestsAudioBackchannel || !isConnectionRefused(second)) {
        second.notes.unshift(`RTSP port 554 refused the connection; retried ${alternate}.`);
        return second;
    }
    first.notes.push(...second.notes.map((n) => `Also tried port 8554: ${n}`));
    return first;
}
async function probeRtspBackchannelDescribeOnce(rtspUrl: string, timeoutMs: number): Promise<RtspBackchannelProbeResult> {
    const notes: string[] = [];
    let u: URL;
    try {
        u = new URL(rtspUrl);
    }
    catch {
        return {
            rtspUrl,
            sdpSuggestsAudioBackchannel: false,
            notes: ["Invalid RTSP URL."]
        };
    }
    if (u.protocol !== "rtsp:" && u.protocol !== "rtsps:") {
        return { rtspUrl, sdpSuggestsAudioBackchannel: false, notes: ["URL is not rtsp:// or rtsps://"] };
    }
    if (u.protocol === "rtsps:") {
        notes.push("rtsps:// is not implemented in this probe; use rtsp:// or extend with TLS.");
        return { rtspUrl, sdpSuggestsAudioBackchannel: false, notes };
    }
    const host = u.hostname;
    const port = u.port ? Number(u.port) : 554;
    const describeUri = (() => {
        const x = new URL(rtspUrl);
        x.username = "";
        x.password = "";
        return x.href;
    })();
    const user = decodeURIComponent(u.username);
    const pass = decodeURIComponent(u.password);
    const hasCreds = Boolean(user || pass);
    let raw: string;
    let digestRetried = false;
    try {
        const exchanged = await describeBackchannel(host, port, describeUri, timeoutMs, hasCreds ? { user, pass } : undefined);
        raw = exchanged.raw;
        digestRetried = exchanged.digestRetried;
    }
    catch (e) {
        notes.push(String((e as Error).message));
        return { rtspUrl, sdpSuggestsAudioBackchannel: false, notes };
    }
    const { statusLine, headers, body } = parseRtspMessage(raw);
    const unsupported = headers["unsupported"] ?? headers["www.onvif.org/ver20/backchannel"];
    if (unsupported) {
        notes.push(`Unsupported / limitation header: ${unsupported}`);
    }
    if (statusLine?.includes("401")) {
        if (!hasCreds) {
            notes.push("RTSP 401 — add credentials to the RTSP URL (rtsp://user:pass@host:port/...) if the device requires RTSP auth.");
        }
        else if (digestRetried) {
            notes.push("RTSP 401 after Digest — the device rejected these credentials.");
        }
        else {
            notes.push("RTSP 401 — Basic was rejected and the device did not offer a Digest challenge.");
        }
    }
    if (statusLine?.includes("404")) {
        notes.push("RTSP 404 — stream path invalid for this probe; try another profile / GetStreamUri.");
    }
    const sdpPreview = body ? body.slice(0, 600).replace(/\r\n/g, "\n") : undefined;
    const sdpSuggests = body ? sdpHasAudioSendonlyBackchannel(body) : false;
    const result: RtspBackchannelProbeResult = {
        rtspUrl,
        sdpSuggestsAudioBackchannel: Boolean(statusLine?.includes("200") && sdpSuggests),
        notes
    };
    if (statusLine !== undefined)
        result.rtspStatusLine = statusLine;
    if (unsupported)
        result.unsupportedFeatureTags = unsupported;
    if (sdpPreview !== undefined)
        result.sdpPreview = sdpPreview;
    return result;
}
function isConnectionRefused(result: RtspBackchannelProbeResult): boolean {
    return result.notes.some((n) => /ECONNREFUSED/i.test(n));
}
function shouldRetryAlternateRtspPort(result: RtspBackchannelProbeResult, rtspUrl: string): boolean {
    if (!isConnectionRefused(result))
        return false;
    try {
        const port = new URL(rtspUrl).port;
        return port === "" || port === "554";
    }
    catch {
        return false;
    }
}
function withRtspPort(rtspUrl: string, port: number): string {
    const u = new URL(rtspUrl);
    u.port = String(port);
    return u.href;
}
function sdpHasAudioSendonlyBackchannel(sdp: string): boolean {
    const lines = sdp.split(/\r\n|\n/);
    let inAudio = false;
    let audioHasSendonly = false;
    for (const line of lines) {
        if (line.startsWith("m=audio")) {
            if (inAudio && audioHasSendonly)
                return true;
            inAudio = true;
            audioHasSendonly = false;
            continue;
        }
        if (line.startsWith("m=")) {
            if (inAudio && audioHasSendonly)
                return true;
            inAudio = false;
            continue;
        }
        if (inAudio && line.trim() === "a=sendonly") {
            audioHasSendonly = true;
        }
    }
    return inAudio && audioHasSendonly;
}
function parseRtspMessage(raw: string): {
    statusLine?: string;
    headers: Record<string, string>;
    body: string;
} {
    const sep = raw.includes("\r\n\r\n") ? "\r\n\r\n" : "\n\n";
    const idx = raw.indexOf(sep);
    if (idx < 0) {
        return { headers: {}, body: raw };
    }
    const head = raw.slice(0, idx);
    let body = raw.slice(idx + sep.length);
    const headerLines = head.split(/\r\n|\n/);
    const statusLine = headerLines[0]?.trim();
    const headers: Record<string, string> = {};
    for (let i = 1; i < headerLines.length; i++) {
        const hl = headerLines[i];
        if (hl === undefined)
            continue;
        const c = hl.indexOf(":");
        if (c < 0)
            continue;
        const k = hl.slice(0, c).trim();
        const v = hl.slice(c + 1).trim();
        headers[k.toLowerCase()] = v;
    }
    const cl = headers["content-length"];
    if (cl) {
        const n = Number(cl);
        if (Number.isFinite(n) && n >= 0) {
            body = body.slice(0, n);
        }
    }
    const out: {
        headers: Record<string, string>;
        body: string;
        statusLine?: string;
    } = { headers, body };
    if (statusLine !== undefined && statusLine.length > 0)
        out.statusLine = statusLine;
    return out;
}
function describeRequest(cseq: number, describeUri: string, authorization?: string): string {
    const lines = [
        `DESCRIBE ${describeUri} RTSP/1.0`,
        `CSeq: ${cseq}`,
        `Require: www.onvif.org/ver20/backchannel`,
        `User-Agent: onvif-node-client`
    ];
    if (authorization)
        lines.push(`Authorization: ${authorization}`);
    lines.push("", "");
    return lines.join("\r\n");
}
function basicAuthorization(user: string, pass: string): string {
    return `Basic ${Buffer.from(`${user}:${pass}`, "utf8").toString("base64")}`;
}
function parseDigestChallenge(wwwAuth: string): Record<string, string> | undefined {
    const i = wwwAuth.toLowerCase().indexOf("digest");
    if (i < 0)
        return undefined;
    const d: Record<string, string> = {};
    const re = /(\w+)=("([^"]*)"|([^,]*))/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(wwwAuth.slice(i + 6))) !== null) {
        const key = (m[1] ?? "").toLowerCase();
        const val = (m[3] ?? m[4] ?? "").trim();
        if (key)
            d[key] = val;
    }
    if (!d.nonce)
        return undefined;
    return d;
}
function digestAuthorization(method: string, digestUri: string, user: string, pass: string, ch: Record<string, string>): string {
    const realm = ch.realm ?? "";
    const nonce = ch.nonce ?? "";
    const qop = ch.qop?.split(",")[0]?.trim();
    const algorithm = (ch.algorithm ?? "MD5").toUpperCase();
    const ha1 = crypto.createHash("md5").update(`${user}:${realm}:${pass}`).digest("hex");
    const ha2 = crypto.createHash("md5").update(`${method}:${digestUri}`).digest("hex");
    const cnonce = crypto.randomBytes(8).toString("hex");
    const nc = "00000001";
    const response = qop
        ? crypto.createHash("md5").update(`${ha1}:${nonce}:${nc}:${cnonce}:${qop}:${ha2}`).digest("hex")
        : crypto.createHash("md5").update(`${ha1}:${nonce}:${ha2}`).digest("hex");
    const parts = [
        `username="${user}"`,
        `realm="${realm}"`,
        `nonce="${nonce}"`,
        `uri="${digestUri}"`,
        `response="${response}"`,
        `algorithm=${algorithm}`
    ];
    if (qop)
        parts.push(`qop=${qop}`, `nc=${nc}`, `cnonce="${cnonce}"`);
    return `Digest ${parts.join(", ")}`;
}
async function describeBackchannel(host: string, port: number, describeUri: string, timeoutMs: number, creds?: {
    user: string;
    pass: string;
}): Promise<{
    raw: string;
    digestRetried: boolean;
}> {
    const firstAuth = creds ? basicAuthorization(creds.user, creds.pass) : undefined;
    const first = await rtspExchange(host, port, timeoutMs, async (io) => {
        await io.send(describeRequest(1, describeUri, firstAuth));
        const raw = await io.read();
        const parsed = parseRtspMessage(raw);
        const challenge = creds && parsed.statusLine?.includes("401")
            ? parseDigestChallenge(parsed.headers["www-authenticate"] ?? "")
            : undefined;
        if (!creds || !challenge)
            return { raw, challenge: undefined as Record<string, string> | undefined };
        try {
            await io.send(describeRequest(2, describeUri, digestAuthorization("DESCRIBE", describeUri, creds.user, creds.pass, challenge)));
            return { raw: await io.read(), challenge };
        }
        catch {
            return { raw, challenge, dropped: true };
        }
    });
    if (!first.dropped || !first.challenge || !creds)
        return { raw: first.raw, digestRetried: Boolean(first.challenge) && !first.dropped };
    const raw = await rtspExchange(host, port, timeoutMs, async (io) => {
        await io.send(describeRequest(1, describeUri));
        const unauthRaw = await io.read();
        const unauth = parseRtspMessage(unauthRaw);
        const challenge = parseDigestChallenge(unauth.headers["www-authenticate"] ?? "") ?? first.challenge;
        if (!challenge)
            return unauthRaw;
        await io.send(describeRequest(2, describeUri, digestAuthorization("DESCRIBE", describeUri, creds.user, creds.pass, challenge)));
        return io.read();
    });
    return { raw, digestRetried: true };
}
function rtspExchange<T>(host: string, port: number, timeoutMs: number, run: (io: {
    send: (payload: string) => Promise<void>;
    read: () => Promise<string>;
}) => Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        const sock = net.createConnection({ host, port });
        let buf = Buffer.alloc(0);
        let settled = false;
        let waiter: ((err?: Error) => void) | undefined;
        const finish = (err?: Error, value?: T): void => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            sock.destroy();
            if (err)
                reject(err);
            else
                resolve(value as T);
        };
        const timer = setTimeout(() => finish(new Error(`RTSP TCP timeout after ${timeoutMs}ms`)), timeoutMs);
        const takeMessage = (): string | undefined => {
            const text = buf.toString("latin1");
            const sep = text.includes("\r\n\r\n") ? "\r\n\r\n" : text.includes("\n\n") ? "\n\n" : null;
            if (!sep)
                return undefined;
            const idx = text.indexOf(sep);
            const headersPart = text.slice(0, idx);
            const bodyStart = idx + sep.length;
            const m = /\bContent-Length:\s*(\d+)/i.exec(headersPart);
            if (m && text.length - bodyStart < Number(m[1]))
                return undefined;
            const end = bodyStart + (m ? Number(m[1]) : 0);
            buf = buf.subarray(Buffer.byteLength(text.slice(0, end), "latin1"));
            return text.slice(0, end);
        };
        sock.on("data", (d: Buffer) => {
            buf = Buffer.concat([buf, d]);
            waiter?.();
        });
        sock.on("error", (e) => finish(e));
        sock.on("close", () => waiter?.(new Error("RTSP connection closed")));
        const read = (): Promise<string> => new Promise((res, rej) => {
            const ready = takeMessage();
            if (ready !== undefined) {
                res(ready);
                return;
            }
            waiter = (err?: Error) => {
                const msg = takeMessage();
                if (msg !== undefined) {
                    waiter = undefined;
                    res(msg);
                    return;
                }
                if (err) {
                    waiter = undefined;
                    rej(err);
                }
            };
        });
        sock.once("connect", () => {
            run({
                send: (payload) => new Promise((res, rej) => {
                    sock.write(payload, (err) => err ? rej(err) : res());
                }),
                read
            }).then((value) => finish(undefined, value), (err: Error) => finish(err));
        });
    });
}
