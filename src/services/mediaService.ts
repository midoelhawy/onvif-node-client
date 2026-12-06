import { buildSoapEnvelope, throwIfSoapFault } from "../core/soap.js";
import { extractAttribute, extractBlocks, extractTagText } from "../core/xml.js";
import type { AudioOutputConfiguration, MediaProfile, MediaProfileSummary, OnvifOsd, StreamUri, VideoSourceSummary } from "../types/media.js";
import { extractElements } from "../core/xml.js";
import type { OnvifRequestOptions } from "../types/transport.js";
import type { OnvifTransport } from "../transport/transport.js";
export class MediaService {
    constructor(private readonly transport: OnvifTransport, private readonly mediaXAddr: string) { }
    async getProfiles(opts?: OnvifRequestOptions): Promise<MediaProfile[]> {
        const body = `<trt:GetProfiles xmlns:trt="http://www.onvif.org/ver10/media/wsdl"/>`;
        const xml = buildSoapEnvelope({
            body,
            extraXmlns: {
                trt: "http://www.onvif.org/ver10/media/wsdl",
                tt: "http://www.onvif.org/ver10/schema"
            }
        });
        const res = await this.transport.post(this.mediaXAddr, xml, {
            soapAction: opts?.soapAction ?? "http://www.onvif.org/ver10/media/wsdl/GetProfiles",
            ...(opts?.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs })
        });
        throwIfSoapFault(res.text, res.status);
        const blocks = extractBlocks(res.text, "Profiles");
        return blocks
            .map(({ openTag, innerXml }): MediaProfile | undefined => {
            const token = extractAttribute(openTag, "token") ?? "";
            const name = extractTagText(innerXml, "Name");
            const venc = extractBlocks(innerXml, "VideoEncoderConfiguration")[0]?.innerXml ?? "";
            const encoding = extractTagText(venc, "Encoding");
            const resolution = extractBlocks(venc, "Resolution")[0]?.innerXml ?? "";
            const width = toNumber(extractTagText(resolution, "Width"));
            const height = toNumber(extractTagText(resolution, "Height"));
            const rateControl = extractBlocks(venc, "RateControl")[0]?.innerXml ?? "";
            const frameRateLimit = toNumber(extractTagText(rateControl, "FrameRateLimit"));
            const audioSrc = extractBlocks(innerXml, "AudioSourceConfiguration")[0];
            const audioEnc = extractBlocks(innerXml, "AudioEncoderConfiguration")[0];
            let audio: MediaProfile["audio"] | undefined;
            if (audioSrc || audioEnc) {
                audio = {};
                if (audioSrc) {
                    const st = extractAttribute(audioSrc.openTag, "token");
                    if (st)
                        audio.sourceToken = st;
                }
                if (audioEnc) {
                    const et = extractAttribute(audioEnc.openTag, "token");
                    if (et)
                        audio.encoderToken = et;
                    const encXml = audioEnc.innerXml;
                    const enc = extractTagText(encXml, "Encoding");
                    const br = toNumber(extractTagText(encXml, "Bitrate"));
                    if (enc !== undefined)
                        audio.encoding = enc;
                    if (br !== undefined)
                        audio.bitrate = br;
                }
                if (Object.keys(audio).length === 0)
                    audio = undefined;
            }
            if (!token)
                return undefined;
            const video: NonNullable<MediaProfile["video"]> = {};
            if (encoding !== undefined)
                video.encoding = encoding;
            if (width !== undefined)
                video.width = width;
            if (height !== undefined)
                video.height = height;
            if (frameRateLimit !== undefined)
                video.frameRateLimit = frameRateLimit;
            const out: MediaProfile = { token };
            if (name !== undefined)
                out.name = name;
            if (Object.keys(video).length > 0)
                out.video = video;
            if (audio)
                out.audio = audio;
            return out;
        })
            .filter((p): p is MediaProfile => Boolean(p));
    }
    async getProfilesSummary(opts?: OnvifRequestOptions): Promise<MediaProfileSummary[]> {
        const profiles = await this.getProfiles(opts);
        return profiles.map((p) => {
            const out: MediaProfileSummary = { token: p.token };
            if (p.name !== undefined)
                out.name = p.name;
            return out;
        });
    }
    async getStreamUri(profileToken: string, opts?: OnvifRequestOptions): Promise<StreamUri> {
        const body = `<trt:GetStreamUri xmlns:trt="http://www.onvif.org/ver10/media/wsdl">
  <trt:StreamSetup>
    <tt:Stream xmlns:tt="http://www.onvif.org/ver10/schema">RTP-Unicast</tt:Stream>
    <tt:Transport xmlns:tt="http://www.onvif.org/ver10/schema">
      <tt:Protocol>RTSP</tt:Protocol>
    </tt:Transport>
  </trt:StreamSetup>
  <trt:ProfileToken>${escapeXml(profileToken)}</trt:ProfileToken>
</trt:GetStreamUri>`;
        const xml = buildSoapEnvelope({
            body,
            extraXmlns: {
                trt: "http://www.onvif.org/ver10/media/wsdl",
                tt: "http://www.onvif.org/ver10/schema"
            }
        });
        const res = await this.transport.post(this.mediaXAddr, xml, {
            soapAction: opts?.soapAction ?? "http://www.onvif.org/ver10/media/wsdl/GetStreamUri",
            ...(opts?.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs })
        });
        throwIfSoapFault(res.text, res.status);
        const mediaUriXml = extractBlocks(res.text, "MediaUri")[0]?.innerXml ?? "";
        const uri = extractTagText(mediaUriXml, "Uri");
        if (!uri) {
            return { profileToken, uri: "" };
        }
        const out: StreamUri = { profileToken, uri: String(uri) };
        const iac = toBool(extractTagText(mediaUriXml, "InvalidAfterConnect"));
        const iar = toBool(extractTagText(mediaUriXml, "InvalidAfterReboot"));
        const to = extractTagText(mediaUriXml, "Timeout");
        if (iac !== undefined)
            out.invalidAfterConnect = iac;
        if (iar !== undefined)
            out.invalidAfterReboot = iar;
        if (to !== undefined)
            out.timeout = to;
        return out;
    }
    async getAllStreamUris(opts?: OnvifRequestOptions): Promise<StreamUri[]> {
        const profiles = await this.getProfilesSummary(opts);
        const out: StreamUri[] = [];
        for (const p of profiles) {
            if (!p.token)
                continue;
            const uri = await this.getStreamUri(p.token, opts);
            if (uri.uri)
                out.push(uri);
        }
        return out;
    }
    async getAudioOutputConfigurations(opts?: OnvifRequestOptions): Promise<AudioOutputConfiguration[]> {
        const body = `<trt:GetAudioOutputConfigurations xmlns:trt="http://www.onvif.org/ver10/media/wsdl"/>`;
        const xml = buildSoapEnvelope({
            body,
            extraXmlns: {
                trt: "http://www.onvif.org/ver10/media/wsdl",
                tt: "http://www.onvif.org/ver10/schema"
            }
        });
        const res = await this.transport.post(this.mediaXAddr, xml, {
            soapAction: opts?.soapAction ?? "http://www.onvif.org/ver10/media/wsdl/GetAudioOutputConfigurations",
            ...(opts?.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs })
        });
        throwIfSoapFault(res.text, res.status);
        return extractBlocks(res.text, "Configurations")
            .filter(({ innerXml }) => /OutputToken|SendPrimacy|OutputLevel/i.test(innerXml))
            .map(({ openTag, innerXml }): AudioOutputConfiguration | undefined => {
            const token = extractAttribute(openTag, "token") ?? "";
            if (!token)
                return undefined;
            const name = extractTagText(innerXml, "Name");
            const useCount = toNumber(extractTagText(innerXml, "UseCount"));
            const outputToken = extractTagText(innerXml, "OutputToken");
            const sendPrimacy = extractTagText(innerXml, "SendPrimacy");
            const outputLevel = toNumber(extractTagText(innerXml, "OutputLevel"));
            const out: AudioOutputConfiguration = { token };
            if (name !== undefined)
                out.name = name;
            if (useCount !== undefined)
                out.useCount = useCount;
            if (outputToken !== undefined)
                out.outputToken = outputToken;
            if (sendPrimacy !== undefined)
                out.sendPrimacy = sendPrimacy;
            if (outputLevel !== undefined)
                out.outputLevel = outputLevel;
            return out;
        })
            .filter((c): c is AudioOutputConfiguration => Boolean(c));
    }
    async setAudioOutputConfiguration(config: AudioOutputConfiguration, opts?: OnvifRequestOptions & {
        forcePersistence?: boolean;
    }): Promise<void> {
        const force = opts?.forcePersistence !== false;
        const parts = [
            config.name !== undefined ? `<tt:Name>${escapeXml(config.name)}</tt:Name>` : "",
            config.useCount !== undefined ? `<tt:UseCount>${config.useCount}</tt:UseCount>` : "",
            config.outputToken !== undefined ? `<tt:OutputToken>${escapeXml(config.outputToken)}</tt:OutputToken>` : "",
            config.sendPrimacy !== undefined ? `<tt:SendPrimacy>${escapeXml(config.sendPrimacy)}</tt:SendPrimacy>` : "",
            config.outputLevel !== undefined ? `<tt:OutputLevel>${config.outputLevel}</tt:OutputLevel>` : ""
        ].filter(Boolean).join("");
        const body = `<trt:SetAudioOutputConfiguration xmlns:trt="http://www.onvif.org/ver10/media/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema">
  <trt:Configuration token="${escapeXml(config.token)}">${parts}</trt:Configuration>
  <trt:ForcePersistence>${force ? "true" : "false"}</trt:ForcePersistence>
</trt:SetAudioOutputConfiguration>`;
        const xml = buildSoapEnvelope({
            body,
            extraXmlns: {
                trt: "http://www.onvif.org/ver10/media/wsdl",
                tt: "http://www.onvif.org/ver10/schema"
            }
        });
        const res = await this.transport.post(this.mediaXAddr, xml, {
            soapAction: opts?.soapAction ?? "http://www.onvif.org/ver10/media/wsdl/SetAudioOutputConfiguration",
            ...(opts?.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs })
        });
        throwIfSoapFault(res.text, res.status);
    }
    async getVideoSources(opts?: OnvifRequestOptions): Promise<VideoSourceSummary[]> {
        const res = await this.mediaCall("GetVideoSources", `<trt:GetVideoSources xmlns:trt="http://www.onvif.org/ver10/media/wsdl"/>`, opts);
        const elements = [
            ...extractElements(res.text, "VideoSources"),
            ...extractElements(res.text, "VideoSource")
        ];
        const seen = new Set<string>();
        const out: VideoSourceSummary[] = [];
        for (const { openTag, innerXml } of elements) {
            const token = extractAttribute(openTag, "token") ?? extractTagText(innerXml, "token") ?? "";
            if (!token || seen.has(token) || /VideoSourceConfiguration/i.test(openTag))
                continue;
            seen.add(token);
            const resolution = extractBlocks(innerXml, "Resolution")[0]?.innerXml ?? "";
            const source: VideoSourceSummary = { token };
            const framerate = toNumber(extractTagText(innerXml, "Framerate"));
            const width = toNumber(extractTagText(resolution, "Width"));
            const height = toNumber(extractTagText(resolution, "Height"));
            if (framerate !== undefined)
                source.framerate = framerate;
            if (width !== undefined)
                source.width = width;
            if (height !== undefined)
                source.height = height;
            out.push(source);
        }
        return out;
    }
    async getSnapshotUri(profileToken: string, opts?: OnvifRequestOptions): Promise<string | undefined> {
        const body = `<trt:GetSnapshotUri xmlns:trt="http://www.onvif.org/ver10/media/wsdl">
  <trt:ProfileToken>${escapeXml(profileToken)}</trt:ProfileToken>
</trt:GetSnapshotUri>`;
        const res = await this.mediaCall("GetSnapshotUri", body, opts);
        return extractTagText(res.text, "Uri");
    }
    async getOsds(configurationToken?: string, opts?: OnvifRequestOptions): Promise<OnvifOsd[]> {
        const filter = configurationToken
            ? `<trt:ConfigurationToken>${escapeXml(configurationToken)}</trt:ConfigurationToken>`
            : "";
        const body = `<trt:GetOSDs xmlns:trt="http://www.onvif.org/ver10/media/wsdl">${filter}</trt:GetOSDs>`;
        const res = await this.mediaCall("GetOSDs", body, opts);
        return parseOsds(res.text);
    }
    async setOsd(osd: OnvifOsd, opts?: OnvifRequestOptions): Promise<void> {
        if (!osd.token)
            throw new Error("setOsd requires an OSD token");
        const body = `<trt:SetOSD xmlns:trt="http://www.onvif.org/ver10/media/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema">
  ${osdElement(osd)}
</trt:SetOSD>`;
        const res = await this.mediaCall("SetOSD", body, opts);
        throwIfSoapFault(res.text, res.status);
    }
    async createOsd(osd: OnvifOsd, opts?: OnvifRequestOptions): Promise<string> {
        const body = `<trt:CreateOSD xmlns:trt="http://www.onvif.org/ver10/media/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema">
  ${osdElement(osd)}
</trt:CreateOSD>`;
        const res = await this.mediaCall("CreateOSD", body, opts);
        const token = extractTagText(res.text, "OSDToken");
        if (!token)
            throw new Error("CreateOSD did not return an OSD token");
        return token;
    }
    async deleteOsd(token: string, opts?: OnvifRequestOptions): Promise<void> {
        const body = `<trt:DeleteOSD xmlns:trt="http://www.onvif.org/ver10/media/wsdl">
  <trt:OSDToken>${escapeXml(token)}</trt:OSDToken>
</trt:DeleteOSD>`;
        const res = await this.mediaCall("DeleteOSD", body, opts);
        throwIfSoapFault(res.text, res.status);
    }
    private async mediaCall(action: string, body: string, opts?: OnvifRequestOptions): Promise<{
        status: number;
        text: string;
    }> {
        const xml = buildSoapEnvelope({
            body,
            extraXmlns: {
                trt: "http://www.onvif.org/ver10/media/wsdl",
                tt: "http://www.onvif.org/ver10/schema"
            }
        });
        const res = await this.transport.post(this.mediaXAddr, xml, {
            soapAction: opts?.soapAction ?? `http://www.onvif.org/ver10/media/wsdl/${action}`,
            ...(opts?.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs })
        });
        throwIfSoapFault(res.text, res.status);
        return res;
    }
}
function parseOsds(xml: string): OnvifOsd[] {
    const elements = [...extractElements(xml, "OSDs"), ...extractElements(xml, "OSD")];
    const seen = new Set<string>();
    const out: OnvifOsd[] = [];
    for (const { openTag, innerXml } of elements) {
        if (/GetOSDs|CreateOSD|SetOSD|DeleteOSD|OSDToken/i.test(openTag))
            continue;
        const token = extractAttribute(openTag, "token");
        const top = stripNestedOsd(innerXml);
        const videoSourceConfigurationToken = extractTagText(top, "VideoSourceConfigurationToken");
        const type = extractTagText(top, "Type");
        if (!videoSourceConfigurationToken || !type)
            continue;
        const key = token ?? `${videoSourceConfigurationToken}:${type}:${out.length}`;
        if (seen.has(key))
            continue;
        seen.add(key);
        const osd: OnvifOsd = { videoSourceConfigurationToken, type };
        if (token)
            osd.token = token;
        const positionXml = extractBlocks(innerXml, "Position")[0]?.innerXml;
        if (positionXml) {
            const positionType = extractTagText(positionXml, "Type");
            if (positionType) {
                const posTag = positionXml.match(/<(?:[\w.-]+:)?Pos\b[^>]*>/i)?.[0];
                const x = posTag ? toNumber(extractAttribute(posTag, "x")) : undefined;
                const y = posTag ? toNumber(extractAttribute(posTag, "y")) : undefined;
                osd.position = { type: positionType };
                if (x !== undefined && y !== undefined)
                    osd.position.pos = { x, y };
            }
        }
        const textXml = extractBlocks(innerXml, "TextString")[0]?.innerXml;
        if (textXml) {
            const textType = extractTagText(textXml, "Type");
            if (textType) {
                const plainText = extractTagText(textXml, "PlainText");
                const dateFormat = extractTagText(textXml, "DateFormat");
                const timeFormat = extractTagText(textXml, "TimeFormat");
                const fontSize = toNumber(extractTagText(textXml, "FontSize"));
                osd.textString = { type: textType };
                if (plainText !== undefined)
                    osd.textString.plainText = plainText;
                if (dateFormat !== undefined)
                    osd.textString.dateFormat = dateFormat;
                if (timeFormat !== undefined)
                    osd.textString.timeFormat = timeFormat;
                if (fontSize !== undefined)
                    osd.textString.fontSize = fontSize;
            }
        }
        const imgPath = extractTagText(extractBlocks(innerXml, "Image")[0]?.innerXml ?? "", "ImgPath");
        if (imgPath)
            osd.image = { imgPath };
        out.push(osd);
    }
    return out;
}
function stripNestedOsd(innerXml: string): string {
    return innerXml.replace(/<(?:[\w.-]+:)?(?:Position|TextString|Image)\b[\s\S]*?<\/(?:[\w.-]+:)?(?:Position|TextString|Image)>/gi, "");
}
function osdElement(osd: OnvifOsd): string {
    const tokenAttr = osd.token ? ` token="${escapeXml(osd.token)}"` : "";
    const position = osd.position
        ? `<tt:Position><tt:Type>${escapeXml(osd.position.type)}</tt:Type>${osd.position.pos ? `<tt:Pos x="${osd.position.pos.x}" y="${osd.position.pos.y}"/>` : ""}</tt:Position>`
        : "";
    const text = osd.textString
        ? `<tt:TextString><tt:Type>${escapeXml(osd.textString.type)}</tt:Type>${osd.textString.plainText !== undefined ? `<tt:PlainText>${escapeXml(osd.textString.plainText)}</tt:PlainText>` : ""}${osd.textString.dateFormat !== undefined ? `<tt:DateFormat>${escapeXml(osd.textString.dateFormat)}</tt:DateFormat>` : ""}${osd.textString.timeFormat !== undefined ? `<tt:TimeFormat>${escapeXml(osd.textString.timeFormat)}</tt:TimeFormat>` : ""}${osd.textString.fontSize !== undefined ? `<tt:FontSize>${osd.textString.fontSize}</tt:FontSize>` : ""}</tt:TextString>`
        : "";
    const image = osd.image ? `<tt:Image><tt:ImgPath>${escapeXml(osd.image.imgPath)}</tt:ImgPath></tt:Image>` : "";
    return `<tt:OSD${tokenAttr}><tt:VideoSourceConfigurationToken>${escapeXml(osd.videoSourceConfigurationToken)}</tt:VideoSourceConfigurationToken><tt:Type>${escapeXml(osd.type)}</tt:Type>${position}${text}${image}</tt:OSD>`;
}
function escapeXml(s: string): string {
    return s
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&apos;");
}
function toNumber(v: string | undefined): number | undefined {
    if (v == null)
        return undefined;
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
}
function toBool(v: string | undefined): boolean | undefined {
    if (v == null)
        return undefined;
    const s = v.trim().toLowerCase();
    if (s === "true" || s === "1")
        return true;
    if (s === "false" || s === "0")
        return false;
    return undefined;
}
