import { buildSoapEnvelope, throwIfSoapFault } from "../core/soap.js";
import { OnvifSoapError } from "../types/soap.js";
import { extractAttribute, extractElements, extractTagText } from "../core/xml.js";
import type { DigitalInput, RelayIdleState, RelayLogicalState, RelayMode, RelayOutput, RelayOutputSettings } from "../types/media.js";
import type { OnvifRequestOptions } from "../types/transport.js";
import type { OnvifTransport } from "../transport/transport.js";
export interface AudioOutputSummary {
    token: string;
}
export class DeviceIoService {
    constructor(private readonly transport: OnvifTransport, private readonly deviceIoXAddr: string) { }
    async getAudioOutputs(opts?: OnvifRequestOptions): Promise<AudioOutputSummary[]> {
        const body = `<tdi:GetAudioOutputs xmlns:tdi="http://www.onvif.org/ver10/deviceIO/wsdl"/>`;
        const xml = buildSoapEnvelope({
            body,
            extraXmlns: { tdi: "http://www.onvif.org/ver10/deviceIO/wsdl" }
        });
        const res = await this.transport.post(this.deviceIoXAddr, xml, {
            soapAction: "http://www.onvif.org/ver10/deviceIO/wsdl/GetAudioOutputs",
            ...(opts?.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs })
        });
        throwIfSoapFault(res.text, res.status);
        const audioBlocks = extractElements(res.text, "AudioOutput");
        if (audioBlocks.length) {
            return audioBlocks
                .map(({ openTag, innerXml }) => extractAttribute(openTag, "token") ?? extractTagText(innerXml, "token") ?? "")
                .filter((token) => token.length > 0)
                .map((token) => ({ token }));
        }
        // Tonmind returns `<tmd:Token>AOUT_000</tmd:Token>` and no AudioOutput element.
        // Only used when the response has no AudioOutput elements, so standard devices are unchanged.
        const tokens = extractElements(res.text, "Token")
            .map(({ innerXml }) => innerXml.trim())
            .filter((token) => token.length > 0 && !token.includes("<"));
        return [...new Set(tokens)].map((token) => ({ token }));
    }
    async getRelayOutputs(opts?: OnvifRequestOptions): Promise<RelayOutput[]> {
        const res = await this.post("GetRelayOutputs", `<tmd:GetRelayOutputs xmlns:tmd="http://www.onvif.org/ver10/deviceIO/wsdl"/>`, opts);
        const elements = [
            ...extractElements(res.text, "RelayOutputs"),
            ...extractElements(res.text, "RelayOutput")
        ];
        const seen = new Set<string>();
        const out: RelayOutput[] = [];
        for (const { openTag, innerXml } of elements) {
            const token = extractAttribute(openTag, "token") ?? extractTagText(innerXml, "Token") ?? "";
            if (!token || seen.has(token))
                continue;
            seen.add(token);
            const props = extractElements(innerXml, "Properties")[0]?.innerXml ?? innerXml;
            const relay: RelayOutput = { token };
            const mode = asRelayMode(extractTagText(props, "Mode"));
            const delayTime = extractTagText(props, "DelayTime");
            const idleState = asIdleState(extractTagText(props, "IdleState"));
            if (mode)
                relay.mode = mode;
            if (delayTime)
                relay.delayTime = delayTime;
            if (idleState)
                relay.idleState = idleState;
            out.push(relay);
        }
        return out;
    }
    async setRelayOutputSettings(token: string, settings: RelayOutputSettings, opts?: OnvifRequestOptions): Promise<void> {
        const properties = `<tt:Mode>${escapeXml(settings.mode)}</tt:Mode><tt:DelayTime>${escapeXml(settings.delayTime)}</tt:DelayTime><tt:IdleState>${escapeXml(settings.idleState)}</tt:IdleState>`;
        const standard = `<tmd:SetRelayOutputSettings xmlns:tmd="http://www.onvif.org/ver10/deviceIO/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema">
  <tmd:RelayOutputToken>${escapeXml(token)}</tmd:RelayOutputToken>
  <tmd:Properties>${properties}</tmd:Properties>
</tmd:SetRelayOutputSettings>`;
        const alternate = `<tmd:SetRelayOutputSettings xmlns:tmd="http://www.onvif.org/ver10/deviceIO/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema">
  <tmd:RelayOutput token="${escapeXml(token)}"><tt:Properties>${properties}</tt:Properties></tmd:RelayOutput>
</tmd:SetRelayOutputSettings>`;
        await this.postRelayWrite("SetRelayOutputSettings", standard, alternate, opts);
    }
    /** `active` energizes the relay; `inactive` returns it to the idle state. */
    async setRelayOutputState(token: string, logicalState: RelayLogicalState, opts?: OnvifRequestOptions): Promise<void> {
        if (logicalState !== "active" && logicalState !== "inactive")
            throw new Error(`Relay logical state must be active or inactive, got ${logicalState}`);
        const standard = `<tmd:SetRelayOutputState xmlns:tmd="http://www.onvif.org/ver10/deviceIO/wsdl">
  <tmd:RelayOutputToken>${escapeXml(token)}</tmd:RelayOutputToken>
  <tmd:LogicalState>${logicalState}</tmd:LogicalState>
</tmd:SetRelayOutputState>`;
        const alternate = `<tmd:SetRelayOutputState xmlns:tmd="http://www.onvif.org/ver10/deviceIO/wsdl">
  <tmd:RelayOutput token="${escapeXml(token)}"/>
  <tmd:LogicalState>${logicalState}</tmd:LogicalState>
</tmd:SetRelayOutputState>`;
        await this.postRelayWrite("SetRelayOutputState", standard, alternate, opts);
    }
    async getDigitalInputs(opts?: OnvifRequestOptions): Promise<DigitalInput[]> {
        const res = await this.post("GetDigitalInputs", `<tmd:GetDigitalInputs xmlns:tmd="http://www.onvif.org/ver10/deviceIO/wsdl"/>`, opts);
        const elements = [
            ...extractElements(res.text, "DigitalInputs"),
            ...extractElements(res.text, "DigitalInput")
        ];
        const seen = new Set<string>();
        const out: DigitalInput[] = [];
        for (const { openTag, innerXml } of elements) {
            const token = extractAttribute(openTag, "token") ?? extractTagText(innerXml, "Token") ?? "";
            if (!token || seen.has(token))
                continue;
            seen.add(token);
            const idleState = asIdleState(extractAttribute(openTag, "IdleState") ?? extractTagText(innerXml, "IdleState"));
            const input: DigitalInput = { token };
            if (idleState)
                input.idleState = idleState;
            out.push(input);
        }
        return out;
    }
    private async post(action: string, body: string, opts?: OnvifRequestOptions): Promise<{
        status: number;
        text: string;
    }> {
        const xml = buildSoapEnvelope({
            body,
            extraXmlns: { tmd: "http://www.onvif.org/ver10/deviceIO/wsdl", tt: "http://www.onvif.org/ver10/schema" }
        });
        const res = await this.transport.post(this.deviceIoXAddr, xml, {
            soapAction: opts?.soapAction ?? `http://www.onvif.org/ver10/deviceIO/wsdl/${action}`,
            ...(opts?.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs })
        });
        if (action === "GetRelayOutputs" || action === "GetDigitalInputs" || action === "GetAudioOutputs") {
            throwIfSoapFault(res.text, res.status);
        }
        return res;
    }
    /**
     * Spec uses `RelayOutputToken`. Some firmwares reject that and accept
     * `RelayOutput token="..."` instead. The alternate body is sent only after `ter:RelayToken`.
     */
    private async postRelayWrite(action: string, standardBody: string, alternateBody: string, opts?: OnvifRequestOptions): Promise<void> {
        try {
            const res = await this.post(action, standardBody, opts);
            throwIfSoapFault(res.text, res.status);
        }
        catch (e) {
            const sub = e instanceof OnvifSoapError ? `${e.fault?.subcode ?? ""} ${e.fault?.reason ?? ""}` : "";
            if (!/RelayToken|Unknown relay token/i.test(sub))
                throw e;
            const res = await this.post(action, alternateBody, opts);
            throwIfSoapFault(res.text, res.status);
        }
    }
}
function asRelayMode(value: string | undefined): RelayMode | undefined {
    if (!value)
        return undefined;
    if (/^monostable$/i.test(value))
        return "Monostable";
    if (/^bistable$/i.test(value))
        return "Bistable";
    return undefined;
}
function asIdleState(value: string | undefined): RelayIdleState | undefined {
    if (!value)
        return undefined;
    if (/^open$/i.test(value))
        return "open";
    if (/^closed$/i.test(value))
        return "closed";
    return undefined;
}
function escapeXml(s: string): string {
    return s
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&apos;");
}
