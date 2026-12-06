import { OnvifClient } from "../onvifClient.js";
import type { OnvifDeviceConnectionOptions } from "../core/rtspUrl.js";
import { maskRtspCredentials, prepareRtspUrl } from "../core/rtspUrl.js";
import type { DigitalInput, MediaProfile, OnvifOsd, RelayOutput } from "../types/media.js";
import type { OnvifDeviceSupportReport, OnvifFeatureStatus } from "../types/support.js";
import { OnvifSoapError } from "../types/soap.js";
function guessG711FromSdp(sdp?: string): "PCMU" | "PCMA" | undefined {
    if (!sdp)
        return undefined;
    const blocks = sdp.split(/(?=^m=)/m);
    for (const block of blocks) {
        if (!/^m=audio\b/m.test(block))
            continue;
        if (!/a=sendonly/m.test(block))
            continue;
        if (/a=rtpmap:\d+\s+PCMU\//i.test(block))
            return "PCMU";
        if (/a=rtpmap:\d+\s+PCMA\//i.test(block))
            return "PCMA";
    }
    if (/PCMU\//i.test(sdp))
        return "PCMU";
    if (/PCMA\//i.test(sdp))
        return "PCMA";
    return undefined;
}
async function probeDeviceFeatures(client: OnvifClient, profiles: MediaProfile[], endpoints: Array<{
    scope: string;
}>, speakerSupported: boolean, g711: "PCMU" | "PCMA" | undefined, halfDuplexServer: boolean): Promise<{
    features: OnvifFeatureStatus[];
    relays: RelayOutput[];
    digitalInputs: DigitalInput[];
    osds: OnvifOsd[];
}> {
    const videoProfiles = profiles.filter((p) => p.video);
    const audioProfiles = profiles.filter((p) => p.audio);
    const [snapshots, imaging, osd, relays, inputs, ptz, analytics] = await Promise.all([
        probeSnapshots(client, profiles),
        probeImaging(client, endpoints),
        probeOsds(client),
        probeRelays(client),
        probeDigitalInputs(client),
        probePtz(client, endpoints),
        probeAnalytics(client, endpoints)
    ]);
    const events = Boolean(client.getResolvedServices()?.events);
    return {
        features: [
            {
                name: "video",
                supported: videoProfiles.length > 0,
                summary: videoProfiles.length
                    ? videoProfiles.map((p) => {
                        const v = p.video;
                        const size = v?.width && v?.height ? `${v.width}x${v.height}` : "";
                        const rate = v?.frameRateLimit ? `@${v.frameRateLimit}` : "";
                        return [p.name ?? p.token, v?.encoding, `${size}${rate}`].filter(Boolean).join(" ");
                    }).join(", ")
                    : "No video encoder profile"
            },
            {
                name: "microphone",
                supported: audioProfiles.length > 0,
                summary: audioProfiles.length
                    ? [...new Set(audioProfiles.map((p) => `${p.audio?.encoding ?? "audio"}${p.audio?.bitrate ? ` ${p.audio.bitrate} kbps` : ""}`))].join(", ")
                    : "No audio encoder profile"
            },
            {
                name: "speaker",
                supported: speakerSupported,
                summary: speakerSupported
                    ? `Backchannel ${g711 ?? "G.711"}${halfDuplexServer ? ", half-duplex Server (switched to Client during talk)" : ""}`
                    : "No sendonly audio backchannel"
            },
            snapshots,
            imaging,
            osd.feature,
            relays.feature,
            inputs.feature,
            ptz,
            {
                name: "events",
                supported: events,
                summary: events ? "Pull-point events" : "No Events service"
            },
            analytics
        ],
        relays: relays.items,
        digitalInputs: inputs.items,
        osds: osd.items
    };
}
async function probeSnapshots(client: OnvifClient, profiles: MediaProfile[]): Promise<OnvifFeatureStatus> {
    const names: string[] = [];
    let failure = "No snapshot URI";
    for (const profile of profiles) {
        try {
            const uri = await client.getSnapshotUri(profile.token);
            if (uri)
                names.push(profile.name ?? profile.token);
        }
        catch (e) {
            failure = errorSummary(e);
        }
    }
    return {
        name: "snapshot",
        supported: names.length > 0,
        summary: names.length ? names.join(", ") : failure
    };
}
async function probeImaging(client: OnvifClient, endpoints: Array<{
    scope: string;
}>): Promise<OnvifFeatureStatus> {
    if (!endpoints.some((e) => e.scope === "Imaging"))
        return { name: "imaging", supported: false, summary: "No Imaging service" };
    try {
        const sources = await client.getVideoSources();
        const token = sources[0]?.token;
        if (!token)
            return { name: "imaging", supported: false, summary: "Imaging service present, no video source" };
        const settings = await client.getImagingSettings(token);
        const bits = [
            settings.brightness !== undefined ? `brightness ${settings.brightness}` : "",
            settings.contrast !== undefined ? `contrast ${settings.contrast}` : "",
            settings.irCutFilter ? `IrCut ${settings.irCutFilter}` : "",
            settings.focusMode ? `focus ${settings.focusMode}` : ""
        ].filter(Boolean);
        return { name: "imaging", supported: true, summary: bits.join(", ") || "Imaging settings available" };
    }
    catch (e) {
        return { name: "imaging", supported: false, summary: errorSummary(e) };
    }
}
async function probeOsds(client: OnvifClient): Promise<{
    feature: OnvifFeatureStatus;
    items: OnvifOsd[];
}> {
    try {
        const items = await client.getOsds();
        const summary = items.length
            ? items.map((osd) => `${osd.token ?? "osd"} ${osd.textString?.plainText ?? osd.textString?.type ?? osd.type}`).join(", ")
            : "OSD API available, no overlays";
        return { feature: { name: "osd", supported: true, summary }, items };
    }
    catch (e) {
        return { feature: { name: "osd", supported: false, summary: errorSummary(e) }, items: [] };
    }
}
async function probeRelays(client: OnvifClient): Promise<{
    feature: OnvifFeatureStatus;
    items: RelayOutput[];
}> {
    try {
        const items = await client.getRelayOutputs();
        const summary = items.length
            ? items.map((relay) => [relay.token, relay.mode, relay.idleState ? `idle ${relay.idleState}` : ""].filter(Boolean).join(" ")).join(", ")
            : "No relay outputs";
        return { feature: { name: "relays", supported: items.length > 0, summary }, items };
    }
    catch (e) {
        return { feature: { name: "relays", supported: false, summary: errorSummary(e) }, items: [] };
    }
}
async function probeDigitalInputs(client: OnvifClient): Promise<{
    feature: OnvifFeatureStatus;
    items: DigitalInput[];
}> {
    try {
        const items = await client.getDigitalInputs();
        const summary = items.length
            ? items.map((input) => input.idleState ? `${input.token} idle ${input.idleState}` : input.token).join(", ")
            : "No digital inputs";
        return { feature: { name: "digitalInputs", supported: items.length > 0, summary }, items };
    }
    catch (e) {
        return { feature: { name: "digitalInputs", supported: false, summary: errorSummary(e) }, items: [] };
    }
}
async function probePtz(client: OnvifClient, endpoints: Array<{
    scope: string;
}>): Promise<OnvifFeatureStatus> {
    if (!endpoints.some((e) => e.scope === "PTZ"))
        return { name: "ptz", supported: false, summary: "Not advertised" };
    try {
        const configs = await client.getPtzConfigurations();
        return {
            name: "ptz",
            supported: configs.length > 0,
            summary: configs.length
                ? configs.map((c) => c.name ?? c.token).join(", ")
                : "PTZ service available, no configurations"
        };
    }
    catch (e) {
        return { name: "ptz", supported: false, summary: errorSummary(e) };
    }
}
async function probeAnalytics(client: OnvifClient, endpoints: Array<{
    scope: string;
}>): Promise<OnvifFeatureStatus> {
    const advertised = Boolean(client.getResolvedServices()?.analytics) || endpoints.some((e) => e.scope === "Analytics");
    if (!advertised)
        return { name: "analytics", supported: false, summary: "No Analytics service" };
    try {
        const modules = await client.getAnalyticsModules();
        return {
            name: "analytics",
            supported: modules.length > 0,
            summary: modules.length
                ? modules.map((m) => m.name ?? m.type ?? "module").join(", ")
                : "No analytics modules configured"
        };
    }
    catch (e) {
        return { name: "analytics", supported: false, summary: errorSummary(e) };
    }
}
function errorSummary(e: unknown): string {
    if (e instanceof OnvifSoapError) {
        const text = [e.fault?.subcode, e.fault?.reason].filter(Boolean).join(" — ");
        if (text)
            return text;
    }
    const message = e instanceof Error ? e.message : String(e);
    return message.replace(/\s+/g, " ").slice(0, 240);
}
export class OnvifSupportService {
    private readonly opts: OnvifDeviceConnectionOptions;
    constructor(opts: OnvifDeviceConnectionOptions) {
        this.opts = opts;
    }
    async discover(): Promise<OnvifDeviceSupportReport> {
        const probedAt = new Date().toISOString();
        const hints: string[] = [];
        const client = new OnvifClient(this.opts);
        try {
            await client.init();
        }
        catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            return {
                reachable: false,
                error: message,
                capabilityEndpoints: [],
                profiles: [],
                streams: [],
                audioOutputs: [],
                backchannel: { supported: false, notes: [`init failed: ${message}`] },
                features: [],
                relays: [],
                digitalInputs: [],
                osds: [],
                hints: [
                    "Check host/port, credentials, HTTP vs HTTPS, and httpHostHeader when tunneling.",
                    "RTSP backchannel needs a reachable RTSP port (often 554), separate from ONVIF HTTP."
                ],
                probedAt
            };
        }
        let device: OnvifDeviceSupportReport["device"];
        try {
            device = await client.getDeviceInformation();
        }
        catch (e) {
            hints.push(`GetDeviceInformation failed: ${e instanceof Error ? e.message : String(e)}`);
        }
        const capabilityEndpoints = await client.getAdvertisedCapabilityEndpoints().catch(() => []);
        const dir = await client.getServiceDirectory().catch(() => undefined);
        const serviceDirectory = dir?.map((s) => ({
            namespace: s.namespace,
            ...(s.version ? { version: s.version } : {}),
            xAddr: s.xAddr,
            normalizedXAddr: client.normalizeServiceUrl(s.xAddr)
        }));
        const profiles = await client.getProfilesDetailed().catch(() => []);
        const streams = await client.getStreams().catch(() => []);
        const audioOutputs = await client.getAudioOutputSummaries().catch(() => []);
        if (!profiles.length)
            hints.push("No Media profiles — streaming / backchannel may be unavailable.");
        if (audioOutputs.length) {
            hints.push("Device IO exposes audio output tokens (physical speaker lines).");
        }
        else {
            hints.push("No Device IO audio outputs — talk usually goes through Media RTSP backchannel.");
        }
        const outputConfigs = await client.getAudioOutputConfigurations().catch(() => []);
        if (outputConfigs.some((c) => /\/HalfDuplex\/Server$/i.test(c.sendPrimacy ?? ""))) {
            hints.push("Half-duplex SendPrimacy is Server, so this speaker ignores backchannel audio. Talk switches only those outputs to Client for the session and restores them afterwards.");
        }
        const backchannelNotes: string[] = [];
        let preparedRtsp: string | undefined = this.opts.rtspUrl?.trim();
        if (!preparedRtsp) {
            const want = this.opts.profileToken?.trim();
            const pick = want
                ? streams.find((s) => s.profileToken === want)
                : streams.find((s) => Boolean(s.uri)) ?? streams[0];
            if (pick?.uri)
                preparedRtsp = prepareRtspUrl(pick.uri, this.opts);
            else
                backchannelNotes.push("No GetStreamUri RTSP URL and no rtspUrl override.");
        }
        else {
            preparedRtsp = prepareRtspUrl(preparedRtsp, this.opts);
        }
        let probe: OnvifDeviceSupportReport["backchannel"]["probe"];
        let supported = false;
        let g711: "PCMU" | "PCMA" | undefined;
        if (preparedRtsp) {
            try {
                probe = await client.probeRtspAudioBackchannel({
                    rtspUrl: preparedRtsp,
                    timeoutMs: Math.min(this.opts.timeoutMs ?? 15000, 15000)
                });
                if (!probe) {
                    backchannelNotes.push("Backchannel probe returned empty.");
                }
                else {
                    supported = Boolean(probe.sdpSuggestsAudioBackchannel);
                    if (supported && probe.rtspUrl)
                        preparedRtsp = probe.rtspUrl;
                    g711 = guessG711FromSdp(probe.sdpPreview);
                    if (probe.notes?.length)
                        backchannelNotes.push(...probe.notes);
                    if (!supported) {
                        backchannelNotes.push("SDP did not show m=audio + a=sendonly after Require backchannel (or RTSP failed).");
                    }
                    else {
                        hints.push("Backchannel supported: use OnvifBackchannelAudioService to send G.711 PCM to the speaker.");
                    }
                }
            }
            catch (e) {
                backchannelNotes.push(`Backchannel probe error: ${e instanceof Error ? e.message : String(e)}`);
            }
        }
        const extras = await probeDeviceFeatures(client, profiles, capabilityEndpoints, supported, g711, outputConfigs.some((c) => /\/HalfDuplex\/Server$/i.test(c.sendPrimacy ?? "")));
        const resolved = client.getResolvedServices();
        return {
            reachable: true,
            ...(device ? { device } : {}),
            ...(resolved ? { resolvedServices: { ...resolved } } : {}),
            capabilityEndpoints,
            ...(serviceDirectory ? { serviceDirectory } : {}),
            profiles,
            streams: streams.map((s) => ({
                ...s,
                uri: s.uri ? maskRtspCredentials(prepareRtspUrl(s.uri, this.opts)) : s.uri
            })),
            audioOutputs,
            backchannel: {
                supported,
                ...(preparedRtsp ? { rtspUrl: preparedRtsp } : {}),
                ...(g711 ? { g711 } : {}),
                ...(probe ? { probe } : {}),
                notes: backchannelNotes
            },
            features: extras.features,
            relays: extras.relays,
            digitalInputs: extras.digitalInputs,
            osds: extras.osds,
            hints,
            probedAt
        };
    }
}
