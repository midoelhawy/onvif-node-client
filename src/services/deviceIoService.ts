import { buildSoapEnvelope, throwIfSoapFault } from "../core/soap.js";
import { extractAttribute, extractBlocks, extractTagText } from "../core/xml.js";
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
        const audioBlocks = extractBlocks(res.text, "AudioOutput");
        if (audioBlocks.length) {
            return audioBlocks
                .map(({ openTag, innerXml }) => extractAttribute(openTag, "token") ?? extractTagText(innerXml, "token") ?? "")
                .filter((token) => token.length > 0)
                .map((token) => ({ token }));
        }
        // Tonmind returns `<tmd:Token>AOUT_000</tmd:Token>` and no AudioOutput element.
        // Only used when the response has no AudioOutput elements, so standard devices are unchanged.
        const tokens = extractBlocks(res.text, "Token")
            .map(({ innerXml }) => innerXml.trim())
            .filter((token) => token.length > 0 && !token.includes("<"));
        return [...new Set(tokens)].map((token) => ({ token }));
    }
}
